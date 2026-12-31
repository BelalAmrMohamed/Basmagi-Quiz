// =============================================================================
// scripts/build-web.mjs
// Bundles the home page's ES modules + CSS into public/dist/ so a first visit
// needs a handful of requests instead of ~200 (see PERFORMANCE_PLAN.md, phase B).
//
//   node scripts/build-web.mjs          production build (minified)
//   node scripts/build-web.mjs --watch  rebuild on change (dev)
//
// Per page: dist/pages/<page>.js + .css (same stable-name/no-cache rule as home.*).
// Output (public/dist, git-ignored, produced by Vercel's buildCommand):
//   home.js           single stable-named entry (theme-controller, flow-field,
//                     index-entrypoint, side-menu, PWA init). Served with no-cache
//                     (cheap 304) so a deploy is picked up immediately.
//   chunks/*-<hash>.js  shared / lazily imported code. Content-hashed => immutable.
//   home.css          every local stylesheet linked from index.html, in the same order.
// The original files in public/src stay deployed: pages that are not bundled yet
// (quiz, lesson, create-*, ...) and runtime fetches of CSS files still use them.
// =============================================================================
import { build, context, transform } from "esbuild";
import { readFile, readdir, rmdir, unlink, mkdir, writeFile, mkdtemp } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const pub = path.join(root, "public");
const out = path.join(pub, "dist");
const watch = process.argv.includes("--watch");

// One entry => everything the home page needs on first paint is a single file;
// only genuinely lazy code (dynamic import()) becomes separate chunks.
// Order mirrors the <script type="module"> order that index.html used to have.
const ENTRY_ORDER = [
  "src/shared/theme-controller.js",
  "src/shared/flow-field.js",
  "src/features/home/index-entrypoint.js",
  "src/components/side-menu/side-menu.js",
];

// import.meta.url would point at dist/chunks/... after bundling, which breaks
// `new URL("./x.css", import.meta.url)`. Pin it to the file's original URL.
const pinImportMeta = {
  name: "pin-import-meta-url",
  setup(b) {
    b.onLoad({ filter: /public[\\/]src[\\/].*\.js$/ }, async (args) => {
      let src = await readFile(args.path, "utf8");
      if (!src.includes("import.meta.url")) return null;
      const rel = "/" + path.relative(pub, args.path).split(path.sep).join("/");
      src = src.replaceAll("import.meta.url", `(location.origin + ${JSON.stringify(rel)})`);
      return { contents: src, loader: "js" };
    });
  },
};

// Minify embedded CSS template literals in JS (quiz-info-modal-css.js) at build time
// so source stays readable while emitted chunks drop comments and whitespace.
const minifyEmbeddedCss = {
  name: "minify-embedded-css",
  setup(b) {
    b.onLoad({ filter: /public[\\/]src[\\/]components[\\/]quiz-info-modal[\\/]quiz-info-modal-css\.js$/ }, async (args) => {
      const src = await readFile(args.path, "utf8");
      const m = src.match(/export\s+const\s+QuizInfoModalCSS\s*=\s*`([\s\S]*)`;\s*$/);
      if (!m) return null;
      const { code } = await transform(m[1], { loader: "css", minify: true });
      return { contents: `export const QuizInfoModalCSS = ${JSON.stringify(code)};\n`, loader: "js" };
    });
  },
};

// Local stylesheets, in the exact order index.html used to link them (order matters for the cascade).
// ai-agent.css (~175 KB) and lesson.css (~125 KB) are emitted separately under dist/styles/ and
// loaded on demand so the initial home page stays light; only the tiny FAB slice stays eager.
const HOME_CSS = [
  "src/styles/themes.css",
  "src/features/home/index.css",
  "src/components/quiz-info-modal/quiz-info-modal.css",
  "src/features/home/user-content-trash-panel.css",
  "src/components/download-quiz-modal/download-quiz-modal.css",
  "src/styles/advanced-liquid-metal-animations.css",
  "src/components/side-menu/side-menu.css",
  "src/features/home/item-dropdown-menu.css",
  "src/features/home/youtube-video-modal.css",
  "src/features/home/youtube-window.css",
  "src/components/tooltip/tooltip.css",
  "src/components/ai-agent/ai-agent-fab.css",
  "src/styles/markdown.css",
  "src/shared/doc-toc.css",
  "src/components/notifications/notifications.css",
  "src/features/home/search.css",
  "src/components/offline-banner/offline-banner.css",
  "src/components/log-in/sign-in.css",
  "src/features/home/hive-tokens.css",
  "src/features/home/hive.css",
  "src/features/home/cards-v2.css",
  "src/features/home/folder-card.css",
  "src/features/home/user-course-card.css",
];

// Standalone lazy CSS bundles emitted to public/dist/styles/<name>.css
const LAZY_CSS = {
  "styles/ai-agent": "src/components/ai-agent/ai-agent.css",
  "styles/lesson": "src/features/lesson/lesson.css",
};
const shared = { bundle: true, minify: !watch, sourcemap: watch ? "inline" : false, logLevel: "info", legalComments: "none" };
let buildTempDir = null;

// ---- Windows-safe cleanup -----------------------------------------------------
// Deleting public/dist BEFORE the build fails on Windows with EPERM/EBUSY whenever anything
// holds a file or folder open (a terminal or Explorer/VS Code inside it, Live Server or
// browser-sync, antivirus, the search indexer), and waiting for the lock to clear is slow.
// So the build never waits on a lock: esbuild overwrites its outputs in place, and AFTER a
// successful build we prune files that are no longer produced, one attempt each, skipping
// anything Windows refuses to release (a leftover file is harmless; the next build retries).
async function tryRemove(fn) { try { await fn(); return true; } catch { return false; } }

/** Deletes every file under `dir` that is not in `keep` (absolute paths); then empty folders. Returns how many were left behind. */
async function pruneDir(dir, keep) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  let left = 0;
  for (const ent of entries) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      left += await pruneDir(p, keep);
      await tryRemove(() => rmdir(p)); // only succeeds when empty
    } else if (!keep.has(p) && !(await tryRemove(() => unlink(p)))) left++;
  }
  return left;
}
/** Best-effort removal of a temp folder, no waiting. */
async function removeDirQuietly(dir) {
  await pruneDir(dir, new Set());
  await tryRemove(() => rmdir(dir));
}
/** Temp folders left behind by an earlier crashed or interrupted build. */
async function cleanStaleTempDirs() {
  for (const ent of await readdir(root, { withFileTypes: true })) {
    if (ent.isDirectory() && ent.name.startsWith(".basmagi-web-")) await removeDirQuietly(path.join(root, ent.name));
  }
}


// ---- Offline manifest -----------------------------------------------------------
// The service worker (public/service-worker.js) cannot know the hashed chunk names, so the build
// lists, per page, every file the page needs: its entry JS/CSS, the chunks it imports (static AND
// dynamic, transitively) and the files its CSS references (KaTeX fonts ...). Only pages the offline
// feature needs are listed (OFFLINE_PAGES). Paths are URLs relative to the site root.
const OFFLINE_PAGES = { home: "home", quiz: "pages/quiz", lesson: "pages/lesson", notebook: "pages/notebook" };
function offlineManifest(jsMeta, cssMeta) {
  const outputs = { ...jsMeta.outputs, ...cssMeta.outputs };
  const key = (f) => path.relative(root, path.resolve(process.cwd(), f)).split(path.sep).join("/");
  const byKey = new Map(Object.entries(outputs).map(([f, o]) => [key(f), o]));
  const url = (k) => "/" + path.relative(pub, path.join(root, k)).split(path.sep).join("/");
  const pages = {};
  for (const [page, entry] of Object.entries(OFFLINE_PAGES)) {
    const seen = new Set();
    const visit = (k) => {
      if (seen.has(k) || !byKey.has(k)) return;
      seen.add(k);
      for (const imp of byKey.get(k).imports || []) {
        if (imp.external) continue;
        if (["import-statement", "dynamic-import", "url-token", "import-rule"].includes(imp.kind)) visit(key(imp.path));
      }
    };
    for (const ext of ["js", "css"]) visit(key(path.join(out, `${entry}.${ext}`)));
    if (page === "home") {
      for (const lazy of Object.keys(LAZY_CSS)) visit(key(path.join(out, `${lazy}.css`)));
    }
    pages[page] = [...seen].map(url).sort();
  }
  // `all` = every file this build produced, so the service worker can drop chunks of earlier deploys.
  return { pages, all: [...byKey.keys()].map(url).sort() };
}

async function run() {
  await cleanStaleTempDirs();
  await mkdir(out, { recursive: true });

  // Generated entry (kept out of public/ so it is never deployed).
  // Keep generated entry files inside the project so esbuild can read them
  // in restricted environments where the system temp directory is inaccessible.
  const tmp = await mkdtemp(path.join(root, ".basmagi-web-"));
  buildTempDir = tmp;
  const entryFile = path.join(tmp, "home-entry.js");
  await writeFile(entryFile, [
    ...ENTRY_ORDER.map((f) => `import ${JSON.stringify(path.join(pub, f))};`),
    `import { initPWAWithBanner } from ${JSON.stringify(path.join(pub, "src/shared/pwa-manager.js"))};`,
    `document.addEventListener("DOMContentLoaded", () =>`,
    `  initPWAWithBanner(window.SUPABASE_URL ? \`${"$"}{window.SUPABASE_URL}/rest/v1/\` : ""));`,
  ].join("\n"));

  // One entry (+ one CSS file) per HTML page, from scripts/page-bundles.json
  // (generated once from each page's old <script>/<link> tags, in document order).
  const pages = JSON.parse(await readFile(path.join(import.meta.dirname, "page-bundles.json"), "utf8"));
  const jsEntries = { home: entryFile };
  const cssEntries = {};
  const homeCss = path.join(tmp, "home-css.css");
  await writeFile(homeCss, HOME_CSS.map((h) => `@import ${JSON.stringify(path.join(pub, h))};`).join("\n"));
  cssEntries.home = homeCss;
  for (const [outKey, srcRel] of Object.entries(LAZY_CSS)) {
    cssEntries[outKey] = path.join(pub, srcRel);
  }
  for (const [name, { js, css }] of Object.entries(pages)) {
    if (js.length) {
      const f = path.join(tmp, `page-${name}.js`);
      await writeFile(f, js.map((m) => `import ${JSON.stringify(path.join(pub, m))};`).join("\n"));
      jsEntries[`pages/${name}`] = f;
    }
    if (css.length) {
      const f = path.join(tmp, `page-${name}.css`);
      await writeFile(f, css.map((m) => `@import ${JSON.stringify(path.join(pub, m))};`).join("\n"));
      cssEntries[`pages/${name}`] = f;
    }
  }

  const jsOpts = {
    ...shared,
    entryPoints: jsEntries,
    outdir: out,
    entryNames: "[dir]/[name]",
    chunkNames: "chunks/[name]-[hash]",
    format: "esm",
    splitting: true,
    target: "es2022",
    plugins: [pinImportMeta, minifyEmbeddedCss],
    external: ["/assets/*", "/src/*", "http://*", "https://*"],
    metafile: true,
  };
  const cssOpts = {
    ...shared,
    entryPoints: cssEntries,
    outdir: out,
    entryNames: "[dir]/[name]",
    // Relative url(...) in bundled CSS (e.g. KaTeX fonts) are copied to dist/assets/ with hashed names.
    loader: { ".woff2": "file", ".woff": "file", ".ttf": "file", ".png": "file", ".jpg": "file", ".jpeg": "file", ".svg": "file", ".gif": "file", ".webp": "file" },
    assetNames: "assets/[name]-[hash]",
    publicPath: "/dist",
    metafile: true,
    external: ["/assets/*", "/src/*", "http://*", "https://*", "data:*"],
  };

  if (watch) {
    await (await context(jsOpts)).watch();
    await (await context(cssOpts)).watch();
    return;
  }
  const res = await build(jsOpts);
  const cssRes = await build(cssOpts);
  await writeFile(path.join(out, "meta.json"), JSON.stringify(Object.keys(res.metafile.outputs), null, 1));
  await writeFile(path.join(out, "offline-manifest.json"), JSON.stringify(offlineManifest(res.metafile, cssRes.metafile), null, 1));
  // Drop files from earlier builds (old hashed chunks etc.) that this build did not produce.
  const keep = new Set([...Object.keys(res.metafile.outputs), ...Object.keys(cssRes.metafile.outputs)].map((f) => path.resolve(process.cwd(), f)));
  keep.add(path.join(out, "meta.json"));
  keep.add(path.join(out, "offline-manifest.json"));
  const left = await pruneDir(out, keep);
  if (left) console.warn(`Note: ${left} old file(s) in public/dist are open in another program and were left in place; they are harmless and will be cleaned on a later build.`);
  await removeDirQuietly(tmp);
  buildTempDir = null;
}

run().catch(async (e) => {
  if (buildTempDir) {
    await removeDirQuietly(buildTempDir).catch(() => {});
  }
  console.error(e);
  process.exit(1);
});
