import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// ── csp-pdf-preview ──
{
test("CSP lets the AI agent preview PDFs from blob: iframes", () => {
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const csp = config.headers.flatMap((h) => h.headers).find((h) => h.key === "Content-Security-Policy").value;
  assert.match(csp, /frame-src[^;]*\bblob:/);
});
}

// ── vercel-function-limit ──
{
test('api/ stays within the 12 functions of the Vercel Hobby plan', () => {
  const files = readdirSync('api', { recursive: true }).map((f) => f.replaceAll('\\', '/'))
    .filter((f) => /\.(js|ts)$/.test(f) && !f.split('/').some((part) => part.startsWith('_')))
    .filter((f) => !/runtime:\s*["']edge["']/.test(readFileSync(`api/${f}`, 'utf8'))); // Edge functions are not counted
  assert.ok(files.length <= 12, `${files.length}: ${files.join(', ')}`);
});
}

// ── content-rules-sync ──
{
const source = readFileSync("public/src/shared/content-rules.js", "utf8");

for (const copy of ["supabase/functions/mcp/content-rules.js", "scripts/lib/content-rules.js"]) {
  test(`content-rules copy is in sync: ${copy}`, () => {
    assert.equal(readFileSync(copy, "utf8"), source, "run `npm run sync:mcp`");
  });
}

for (const dir of ["supabase/functions/mcp", "scripts/lib"]) {
  test(`complete-question copy is in sync: ${dir}`, () => {
    assert.equal(
      readFileSync(`${dir}/complete-question.js`, "utf8"),
      readFileSync("public/src/shared/complete-question.js", "utf8"),
      "run `npm run sync:mcp`",
    );
  });
}

test("notebook-convert copy is in sync", () => {
  assert.equal(
    readFileSync("scripts/lib/notebook-convert.js", "utf8"),
    readFileSync("public/src/shared/notebook-convert.js", "utf8"),
    "run `npm run sync:mcp`",
  );
});
}

// ── youtube-model-sync ──
{
// The browser (public/src/shared) and the server (scripts/lib) copies of the model must never drift.
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("youtube-mcp-model.js is identical in public/src/shared and scripts/lib", () => {
  assert.equal(read("../public/src/shared/youtube-mcp-model.js"), read("../scripts/lib/youtube-mcp-model.js"));
});
}

// ── loading-anim-exemption ──
{
const css = readFileSync(new URL("../public/src/styles/themes.css", import.meta.url), "utf8").replace(/\r/g, "");
const START = 'html[data-motion="reduced"] *:not(';
const lists = [];
for (let i = css.indexOf(START); i >= 0; i = css.indexOf(START, i + 1)) {
  let depth = 1, j = i + START.length;
  while (depth && j < css.length) { if (css[j] === "(") depth++; else if (css[j] === ")") depth--; j++; }
  lists.push(css.slice(i + START.length, j - 1).split(/,\s*\n?/).map((s) => s.trim()).filter(Boolean));
}

// Exemptions that existed before the shared marker; nothing else may be added.
const BASELINE = new Set([
  ".ai-agent-dictation-wave", ".ai-agent-dictation-wave *", ".ai-agent-msg-loading", ".ai-agent-msg-loading *",
  ".ai-agent-typing", ".ai-agent-typing *", ".ai-agent-typing-dots", ".ai-agent-typing-dots *",
  ".ai-agent-typing-icon", ".ai-agent-typing-icon *", ".ai-agent-msg-speak-btn", ".ai-agent-msg-speak-btn *",
  '.ai-agent-fab[aria-busy="true"]', '.ai-agent-fab[aria-busy="true"] *',
  ".aiw", ".aiw *", ".aiw-snap-preview", ".aiw-snap-preview *",
  ".aiw.is-minimized.is-busy", ".aiw.is-minimized.is-busy *",
  ".aiw-working", ".aiw-working *", '[class*="skeleton"]', '[class*="skeleton"] *', '[class*="spinner"]', '[class*="spinner"] *',
  '[class*="loader"]', '[class*="loader"] *', '[class*="loading"]', '[class*="loading"] *', '[class*="shimmer"]', '[class*="shimmer"] *',
  '[class*="skel"]', '[class*="skel"] *', '[aria-busy="true"]', '[aria-busy="true"] *', "[data-loading]", "[data-loading] *",
  ".section-icon", ".section-icon *", ".menu-icon-line", ".menu-item svg", ".menu-item svg *", ".bottom-nav-icon svg", ".bottom-nav-icon svg *",
  ".create-quiz-modal__prompt-hint-arrow", ".create-quiz-modal__prompt-hint-arrow *", ".cm-cursorLayer", ".cm-cursorLayer *",
  // The about page keeps its own motion on purpose (see about.css).
  ".ab-main", ".ab-main *", ".ab-rail", ".ab-rail *",
  // The home header's 3D models keep moving on purpose.
  ".header-bulb", ".header-bulb *", ".header-brain", ".header-brain *",
]);

test("every reduced-motion stripping rule excludes the shared .is-loading-anim marker", () => {
  assert.ok(lists.length >= 3);
  for (const l of lists) assert.ok(l.includes(".is-loading-anim") && l.includes(".is-loading-anim *"));
});

test("no other animation selector is exempted", () => {
  for (const l of lists) {
    const extra = l.filter((s) => !BASELINE.has(s) && s !== ".is-loading-anim" && s !== ".is-loading-anim *");
    assert.deepEqual(extra, []);
  }
});
}

// ── motion-switch ──
{
// The platform's own switch is <html data-motion="reduced"> (High-Performance Mode): the USER
// controls it. theme-controller.js is the only file allowed to read the OS preference — it uses
// it as that switch's default. Everything else must key off html[data-motion="reduced"].
//
// LEGACY is a ratchet: files that still use `prefers-reduced-motion` and have not been migrated
// yet. New files may never be added to it, and a file that no longer uses the media query must
// be removed from it (the test fails until it is).
const BRIDGE = "public/src/shared/theme-controller.js";
const LEGACY = [
  "public/assets/notebook-runtime-cpp/runtime.css",
  "public/assets/notebook-runtime-python/runtime.css",
  "public/assets/notebook-runtime-rust/runtime.css",
  "public/assets/notebook-runtime/runtime.css",
  // Generated from docs-src/shells/_head.html, whose inline script still reads the OS preference. Migrating that
  // one shell removes this entry together with how-to-*, privacy-policy and terms-of-service.
  "public/docs.html",
  "public/how-to-connect-mcp.html",
  "public/how-to-create-content.html",
  "public/how-to-upload-content.html",
  "public/how-to-use-ai-agent.html",
  "public/lesson.html",
  "public/notebook.html",
  "public/offline.html",
  "public/onboarding.html",
  "public/privacy-policy.html",
  "public/quiz.html",
  "public/reports.html",
  "public/settings.html",
  "public/src/components/telegram-bot-card/telegram-bot-card.css",
  "public/src/features/documents/about-stats.js",
  "public/src/features/documents/doc-steps.css",
  "public/src/features/home/hive.css",
  "public/src/features/home/user-course-card.css",
  "public/src/features/lesson/lesson-tts.js",
  "public/src/features/lesson/lesson.css",
  "public/src/features/notebook/image-tool-window.css",
  "public/src/features/notebook/notebook-editor.css",
  "public/src/features/profile/profile.js",
  "public/src/shared/flow-field.js",
  "public/src/shared/hover-spotlight.js",
  "public/src/shared/rich-input/rich-input.css",
  "public/terms-of-service.html",
];

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXT = /\.(js|mjs|css|html)$/;
const SKIP = new Set(["node_modules", ".git", "vendor", "dist"]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXT.test(name)) out.push(full);
  }
  return out;
}

const users = walk(join(ROOT, "public"))
  .filter((f) => readFileSync(f, "utf8").includes("prefers-reduced-motion"))
  .map((f) => relative(ROOT, f).split(sep).join("/"))
  .sort();

test("only theme-controller (the bridge) and the not-yet-migrated legacy files use prefers-reduced-motion", () => {
  const unexpected = users.filter((f) => f !== BRIDGE && !LEGACY.includes(f));
  assert.deepEqual(unexpected, [], "use html[data-motion=\"reduced\"] instead of prefers-reduced-motion");
});

test("legacy allowlist has no stale entries (remove a file once it is migrated)", () => {
  const stale = LEGACY.filter((f) => !users.includes(f));
  assert.deepEqual(stale, []);
});

test("floating windows, AI agent and YouTube surfaces never read the OS preference", () => {
  const owned = users.filter((f) => /src\/(components\/ai-agent|features\/home\/youtube|shared\/floating-window)/.test(f));
  assert.deepEqual(owned, []);
});

test("window stylesheets disable all motion under html[data-motion=\"reduced\"] (except AI Agent Window)", () => {
  const ytCss = readFileSync(join(ROOT, "public/src/features/home/youtube-video-modal.css"), "utf8");
  assert.ok(ytCss.includes('html[data-motion="reduced"] .ytw *'), "youtube-video-modal.css lacks the data-motion block");
  assert.match(ytCss, /transition:\s*none\s*!important/);

  const aiCss = readFileSync(join(ROOT, "public/src/components/ai-agent/ai-agent-window.css"), "utf8");
  assert.ok(!aiCss.includes('html[data-motion="reduced"]'), "ai-agent-window.css must keep animations and transitions in High-Performance Mode");
});
}

// ── folder-card-css ──
{
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r/g, "");
const themes = read("public/src/styles/themes.css");
const folderCss = read("public/src/features/home/folder-card.css");
const cardsCss = read("public/src/features/home/cards-v2.css");
const buildWeb = read("scripts/build-web.mjs");
const THEMES = ["light", "dark", "dark-slate"];
const KINDS = ["quiz", "lesson", "notebook", "youtube", "folder", "empty"];

// ── token lookup (same approach as youtube-badge-contrast.test.js) ───────────────────────────────
const BLOCKS = [...themes.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim(), body: m[2] }));
const themeSel = (t) => (t === "light" ? /(^|,)\s*(:root|html\[data-theme="light"\])\s*(,|$)/ : new RegExp(`^html\\[data-theme="${t}"\\]$`));
function rawToken(theme, name) {
  for (const t of theme === "light" ? ["light"] : [theme, "light"]) {
    for (const b of BLOCKS) {
      if (!themeSel(t).test(b.sel)) continue;
      const m = b.body.match(new RegExp(`${name}:\\s*([^;]+);`));
      if (m) return m[1].trim();
    }
  }
  return null;
}
function token(theme, name, depth = 0) {
  assert.ok(depth < 6, `token loop ${name}`);
  const v = rawToken(theme, name);
  assert.ok(v, `${name} is not defined for ${theme}`);
  const ref = v.match(/^var\((--[\w-]+)/);
  return ref ? token(theme, ref[1], depth + 1) : v;
}
function rgba(v) {
  let m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    return { c: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)), a: 1 };
  }
  m = v.match(/^rgba?\(([^)]+)\)$/);
  assert.ok(m, `unsupported colour ${v}`);
  const p = m[1].split(",").map((x) => parseFloat(x));
  return { c: p.slice(0, 3), a: p[3] ?? 1 };
}
const col = (theme, name) => rgba(token(theme, name));
const over = (top, bottom) => ({ c: top.c.map((x, i) => x * top.a + bottom.c[i] * (1 - top.a)), a: 1 }); // top over an opaque bottom
const mix = (a, pct, b) => ({ c: a.c.map((x, i) => (x * pct) / 100 + (b.c[i] * (100 - pct)) / 100), a: 1 }); // color-mix(in srgb, a pct%, b)
const lum = ([r, g, b]) => [r, g, b].map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a.c), lum(b.c)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// The gradient stops of the back panel, read from the stylesheet so the test follows edits to the percentages.
const stops = [...folderCss.matchAll(/color-mix\(in srgb, var\(--fc-k\) (\d+)%, var\((--fc-back-(?:from|to))\)\)/g)].map((m) => ({ pct: +m[1], base: m[2] }));

/** Everything the frosted front can sit on top of: the back panel (every accent), the sheets, plus pure white and black. */
function backdrops(theme) {
  const out = [{ name: "white", c: { c: [255, 255, 255], a: 1 } }, { name: "black", c: { c: [0, 0, 0], a: 1 } }];
  const push = (name, c) => out.push({ name, c });
  for (const base of ["--fc-back-from", "--fc-back-to", "--fc-pocket", "--fc-sheet"]) push(base, col(theme, base));
  for (const k of KINDS) {
    const accent = col(theme, `--fc-${k}`);
    push(`accent ${k}`, accent); // a whole backdrop of pure accent is beyond the worst real case, keep it as margin
    for (const s of stops) push(`${k} ${s.pct}% ${s.base}`, mix(accent, s.pct, col(theme, s.base)));
  }
  return out;
}


for (const theme of THEMES) {
  test(`title and second line reach 4.5:1 over the glass in ${theme}`, () => {
    for (const tint of ["--fc-tint-top", "--fc-tint-bottom"]) {
      for (const ink of ["--fc-ink", "--fc-ink-soft"]) {
        for (const bd of backdrops(theme)) {
          const bg = over(col(theme, tint), bd.c);
          const r = contrast(col(theme, ink), bg);
          assert.ok(r >= 4.5, `${ink} on ${tint} over ${bd.name} in ${theme}: ${r.toFixed(2)}`);
        }
      }
    }
  });

  test(`chips and the ⋮ button reach 4.5:1 (text) and 3:1 (icons) in ${theme}`, () => {
    const bg = col(theme, "--fc-chip-bg");
    assert.equal(bg.a, 1, "chip background must be solid");
    const r = contrast(col(theme, "--fc-chip-ink"), bg);
    assert.ok(r >= 4.5, `--fc-chip-ink on --fc-chip-bg in ${theme}: ${r.toFixed(2)}`);
    for (const k of KINDS.filter((x) => x !== "empty")) {
      const ri = contrast(col(theme, `--fc-${k}`), bg);
      assert.ok(ri >= 3, `--fc-${k} icon on chip in ${theme}: ${ri.toFixed(2)}`);
      const rs = contrast(col(theme, `--fc-${k}`), col(theme, "--fc-sheet"));
      assert.ok(rs >= 3, `--fc-${k} icon on sheet in ${theme}: ${rs.toFixed(2)}`);
    }
  });

  test(`the focus ring reaches 3:1 on the page in ${theme}`, () => {
    for (const page of ["--color-background", "--color-surface"]) {
      const r = contrast(col(theme, "--fc-focus"), col(theme, page));
      assert.ok(r >= 3, `--fc-focus on ${page} in ${theme}: ${r.toFixed(2)}`);
    }
  });
}

// ── tokens only ───────────────────────────────────────────────────────────────────────────────────
const cssNoComments = folderCss.replace(/\/\*[\s\S]*?\*\//g, "");
const cssNoDataUris = cssNoComments.replace(/url\("data:[^"]*"\)/g, "url()");



// ── motion ────────────────────────────────────────────────────────────────────────────────────────


// ── RTL ───────────────────────────────────────────────────────────────────────────────────────────

// ── a11y / wiring ─────────────────────────────────────────────────────────────────────────────────
}

// ── no-hover-lift ──
{
// Regression guard for the "buggy hover" issue: a :hover rule must never translate the
// hovered element itself. Moving the element out from under the cursor flips :hover off,
// which moves it back, which flips it on again → flicker (worst when the cursor is near
// a border). Use box-shadow / border / background / filter / top-strip / spotlight instead.
// Scale-up and translating a CHILD of the hovered element are fine and not flagged.

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "assets") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(css|js|html)$/.test(entry.name)) out.push(p);
  }
  return out;
}

function splitTopLevel(sel) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < sel.length; i++) {
    if (sel[i] === "(") depth++;
    else if (sel[i] === ")") depth--;
    else if (sel[i] === "," && depth === 0) { parts.push(sel.slice(start, i)); start = i + 1; }
  }
  parts.push(sel.slice(start));
  return parts.map((s) => s.trim()).filter(Boolean);
}

/** The hovered element is the rule's subject (last compound), not an ancestor of it. */
function subjectIsHovered(selector) {
  return splitTopLevel(selector).some((part) => {
    let depth = 0, last = 0;
    for (let i = 0; i < part.length; i++) {
      if (part[i] === "(") depth++;
      else if (part[i] === ")") depth--;
      else if (" >+~".includes(part[i]) && depth === 0) last = i + 1;
    }
    const subject = part.slice(last);
    return subject.includes(":hover") || subject.includes(".is-revealed");
  });
}

const MOVING = /translate[XYZ]?\((?!\s*-?50%)/i; // centring translates (-50%) don't move on hover

test("no :hover rule translates the hovered element itself", () => {
  const offenders = [];
  for (const file of walk(PUBLIC)) {
    const text = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const chunk of text.split("}")) {
      const open = chunk.lastIndexOf("{");
      if (open < 0) continue;
      const before = chunk.slice(0, open);
      const m = [null, before.slice(before.lastIndexOf("{") + 1), chunk.slice(open + 1)];
      const selector = m[1].trim().replace(/\s+/g, " ");
      if (!selector.includes(":hover") && !selector.includes(".is-revealed")) continue;
      if (!subjectIsHovered(selector)) continue;
      const transform = /transform\s*:\s*([^;}]+)/i.exec(m[2]);
      if (!transform || !MOVING.test(transform[1])) continue;
      // Allow rules whose translate is part of a centring pair (e.g. translate(-50%, -50%))
      if (/translate[XY]?\(\s*-?50%/.test(transform[1])) continue;
      // doc-toc peeks OUT toward the cursor on hover (it grows the hit-box, never leaves it)
      if (file.endsWith("doc-toc.css")) continue;
      offenders.push(`${path.relative(PUBLIC, file)} :: ${selector.slice(0, 80)} → ${transform[1].trim()}`);
    }
  }
  assert.deepEqual(offenders, []);
});
}
