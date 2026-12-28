// =============================================================================
// runtimes/build.mjs
// Builds every notebook runtime from its readable source in this folder into
// public/assets/. The files in public/assets/notebook-runtime*/ are GENERATED:
// never edit them by hand, edit the sources here and run `npm run build:runtimes`.
//
//   node build.mjs          build all targets
//   node build.mjs cpp      build one target
//
// After a build it writes runtimes/build-info.json (a hash of all runtime sources)
// so a test can detect "sources changed but the bundle was not rebuilt".
// =============================================================================
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = import.meta.dirname;
const assets = path.resolve(here, '../public/assets');

/** One entry per runtime. `skip` = not migrated yet; its committed bundle is left untouched. */
const TARGETS = {
  cpp: {
    entry: 'cpp/src/index.ts',
    outDir: 'notebook-runtime-cpp',
    globalName: 'BasmagiCppRuntime',
    extra: [{ entry: 'cpp/src/worker.ts', outfile: 'worker.js' }],
  },
  rust: { entry: 'rust/src/index.ts', outDir: 'notebook-runtime-rust', globalName: 'BasmagiRustNotebook' },
  python: {
    entry: 'python/src/index.ts',
    outDir: 'notebook-runtime-python',
    globalName: 'BasmagiPythonNotebook',
    extra: [{ entry: 'python/src/worker.ts', outfile: 'worker.js' }],
  },
  matlab: {
    entry: 'matlab/src/index.ts',
    outDir: 'notebook-runtime',
    globalName: 'MLWebRuntime',
    // The interpreter Web Worker, loaded by the engine as <baseUrl>worker.js.
    extra: [{ entry: 'matlab/src/agent.ts', outfile: 'agent.js', format: 'esm' }, { entry: 'matlab/src/worker.ts', outfile: 'worker.js' }],
  },
  // Third-party editor core for the AI Agent's rich input (ES module, lazy-loaded).
  'tiptap-vendor': {
    entry: 'tiptap-vendor/index.js',
    outDir: 'vendor/tiptap',
    outfile: 'tiptap.js',
    format: 'esm',
  },
  // Extra highlight.js grammars for the rich input's language menu (ES module,
  // lazy-loaded next to tiptap.js; see tiptap-vendor/hljs-extra.js).
  'hljs-extra': {
    entry: 'tiptap-vendor/hljs-extra.js',
    outDir: 'vendor/tiptap',
    outfile: 'hljs-extra.js',
    format: 'esm',
  },
};

// Everything that can change a bundle's content. Add new source roots here.
const SOURCE_ROOTS = ['shared', 'cpp/src', 'python/src', 'rust/src', 'matlab/src', 'matlab/interp/src', 'tiptap-vendor'];
const SOURCE_FILES = ['package.json', 'package-lock.json', 'build.mjs', 'tsconfig.json'];

/** KaTeX ships woff2 + woff + ttf per font; every browser we support has woff2, so keep only that. */
const katexWoff2Only = {
  name: 'katex-woff2-only',
  setup(b) {
    b.onLoad({ filter: /katex\.min\.css$/ }, async (a) => ({
      contents: (await readFile(a.path, 'utf8')).replace(/,url\([^)]*\.woff\) format\("woff"\),url\([^)]*\.ttf\) format\("truetype"\)/g, ''),
      loader: 'css',
      resolveDir: path.dirname(a.path),
    }));
  },
};

async function runTarget(name, t) {
  if (t.skip) { console.log(`- ${name}: skipped (${t.skip})`); return; }
  const outDir = path.join(assets, t.outDir);
  await mkdir(outDir, { recursive: true });
  await build({
    absWorkingDir: here,
    entryPoints: [t.entry],
    bundle: true,
    minify: true,
    format: t.format ?? 'iife',
    ...(t.globalName ? { globalName: t.globalName } : {}),
    outfile: path.join(outDir, t.outfile ?? 'runtime.js'),
    loader: { '.css': 'css', '.woff2': 'file' },
    assetNames: 'fonts/[name]',
    plugins: [katexWoff2Only],
    alias: {
      '@codemirror/state': path.resolve(here, 'node_modules/@codemirror/state'),
      '@codemirror/view': path.resolve(here, 'node_modules/@codemirror/view'),
      '@codemirror/language': path.resolve(here, 'node_modules/@codemirror/language'),
      '@codemirror/commands': path.resolve(here, 'node_modules/@codemirror/commands'),
      '@codemirror/autocomplete': path.resolve(here, 'node_modules/@codemirror/autocomplete'),
      '@codemirror/lint': path.resolve(here, 'node_modules/@codemirror/lint'),
    },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  for (const x of t.extra ?? []) {
    await build({
      absWorkingDir: here, entryPoints: [x.entry], bundle: true, minify: true, format: x.format || 'iife', target: 'es2022',
      outfile: path.join(outDir, x.outfile),
    });
  }
  console.log(`- ${name}: built -> public/assets/${t.outDir}/`);
}

async function listFiles(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  const files = [];
  for (const e of entries) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files.push(...await listFiles(p));
    else files.push(p);
  }
  return files;
}

/** SHA-256 over all sources. Line endings are normalised so Windows (CRLF) and Linux give the same hash. */
export async function hashSources() {
  const files = [...SOURCE_FILES.map((f) => path.join(here, f))];
  for (const r of SOURCE_ROOTS) files.push(...await listFiles(path.join(here, r)));
  const hash = createHash('sha256');
  for (const f of files.sort()) {
    let text;
    try { text = await readFile(f, 'utf8'); } catch { continue; }
    hash.update(path.relative(here, f).split(path.sep).join('/') + '\n');
    hash.update(text.replace(/\r\n/g, '\n') + '\n');
  }
  return hash.digest('hex');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const only = process.argv[2];
  if (only && !TARGETS[only]) { console.error(`Unknown target "${only}". Targets: ${Object.keys(TARGETS).join(', ')}`); process.exit(1); }
  for (const [name, t] of Object.entries(TARGETS)) if (!only || only === name) await runTarget(name, t);
  const info = { sourcesSha256: await hashSources(), builtTargets: Object.entries(TARGETS).filter(([, t]) => !t.skip).map(([n]) => n) };
  await writeFile(path.join(here, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');
  console.log('build-info.json written');
}
