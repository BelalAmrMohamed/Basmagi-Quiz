import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../public/src/styles/themes.css", import.meta.url), "utf8").replace(/\r/g, "");
const THEMES = ["light", "dark", "dark-slate"];

function blocks() {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) out.push({ sel: m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim(), body: m[2] });
  return out;
}
const BLOCKS = blocks();
const themeSel = (t) => (t === "light" ? /(^|,)\s*(:root|html\[data-theme="light"\])\s*(,|$)/ : new RegExp(`^html\\[data-theme="${t}"\\]$`));

function token(theme, name, depth = 0) {
  if (depth > 5) throw new Error(`token loop ${name}`);
  const scopes = theme === "light" ? ["light"] : [theme, "light"];
  for (const t of scopes) {
    for (const b of BLOCKS) {
      if (!themeSel(t).test(b.sel)) continue;
      const m = b.body.match(new RegExp(`${name}:\\s*([^;]+);`));
      if (!m) continue;
      const v = m[1].trim();
      const ref = v.match(/^var\((--[\w-]+)/);
      return ref ? token(theme, ref[1], depth + 1) : v;
    }
  }
  throw new Error(`${name} not defined for ${theme}`);
}
function rgb(v) {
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
const lum = ([r, g, b]) => [r, g, b].map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const theme of THEMES) {
  test(`badge token pairs reach 4.5:1 on a solid background in ${theme}`, () => {
    const bg = rgb(token(theme, "--yt-badge-bg"));
    assert.equal(bg.a, 1, "badge background must be solid");
    for (const fg of ["--yt-badge-fg", "--yt-flag-fg"]) {
      const f = rgb(token(theme, fg));
      assert.equal(f.a, 1);
      const r = contrast(f.c, bg.c);
      assert.ok(r >= 4.5, `${fg} on --yt-badge-bg in ${theme}: ${r.toFixed(2)}`);
    }
  });
}
