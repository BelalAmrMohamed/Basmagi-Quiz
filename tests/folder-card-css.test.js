import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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

test("the back panel gradient mixes the accent with both neutral stops", () => {
  assert.equal(stops.length, 2);
  assert.deepEqual(stops.map((s) => s.base).sort(), ["--fc-back-from", "--fc-back-to"]);
});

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

test("folder-card.css styles with theme tokens only (no colour literals)", () => {
  assert.deepEqual(cssNoDataUris.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|oklch|lab)\(/g) || [], []);
});

test("every --fc-* token the stylesheet uses is defined in all three themes", () => {
  const used = new Set([...cssNoComments.matchAll(/var\((--fc-[\w-]+)/g)].map((m) => m[1]));
  // locals the component defines itself
  const local = new Set([...cssNoComments.matchAll(/(--fc-[\w-]+)\s*:/g)].map((m) => m[1]));
  const missing = [];
  for (const name of used) {
    if (local.has(name)) continue;
    for (const t of THEMES) if (!rawToken(t, name)) missing.push(`${name} (${t})`);
  }
  assert.deepEqual(missing, []);
});

// ── motion ────────────────────────────────────────────────────────────────────────────────────────
test("no prefers-reduced-motion in the folder card or in cards-v2.css; High Performance Mode is the switch", () => {
  assert.ok(!folderCss.includes("prefers-reduced-motion"));
  assert.ok(!cardsCss.includes("prefers-reduced-motion"), "cards-v2.css was migrated: it must stay off the legacy list");
  assert.match(folderCss, /html\[data-motion="reduced"\][^{]*\.fc-front[^{]*\{[^}]*backdrop-filter:\s*none/);
});

test("the lean and the fan change variables only, never layout; hover is not the only way to open it", () => {
  // the :hover rule sets custom properties, nothing that moves the card itself
  const hover = folderCss.match(/:hover\s*\{([^}]*)\}/g) || [];
  for (const rule of hover.filter((r) => !r.includes("exam-more-btn"))) assert.ok(!/(^|[;{\s])(transform|translate|top|left|margin|width|height)\s*:/.test(rule), rule);
  assert.match(folderCss, /:is\(:focus-visible, :active\)\s*\{[^}]*--fc-hinge/);
  assert.match(folderCss, /@media \(hover: hover\)\s*\{\s*\.item-card\[data-card-kind="folder"\]:hover/);
});

// ── RTL ───────────────────────────────────────────────────────────────────────────────────────────
test("the layout is logical: no physical left/right offsets, and the front glass has an RTL mask", () => {
  assert.deepEqual(cssNoDataUris.match(/(?:^|[\s;{])(?:left|right|margin-left|margin-right|padding-left|padding-right)\s*:/g) || [], []);
  assert.match(folderCss, /:dir\(rtl\)\s*\{\s*--fc-front-mask:/);
  assert.match(folderCss, /\.fc-label \{[^}]*align-self: flex-start/);
  assert.match(folderCss, /data-place="top-end"\] \.fc-label \{[^}]*align-self: flex-end/);
});

// ── a11y / wiring ─────────────────────────────────────────────────────────────────────────────────
test("keyboard focus draws a ring from the focus token", () => {
  assert.match(folderCss, /:is\(:focus-visible, :has\(:focus-visible\)\)\s*\{[^}]*--stroke:\s*var\(--fc-focus\)/);
});

test("folder-card.css is bundled after cards-v2.css", () => {
  const i = buildWeb.indexOf('"src/features/home/cards-v2.css"');
  const j = buildWeb.indexOf('"src/features/home/folder-card.css"');
  assert.ok(i > 0 && j > i);
});

test("cards-v2.css no longer carries the old manila-tab folder", () => {
  assert.ok(!/data-card-kind="folder"/.test(cardsCss));
  assert.ok(!cardsCss.includes("--tab"));
});
