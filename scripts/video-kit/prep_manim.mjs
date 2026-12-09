// Manim backend, step 1 (Node, needs no browser): storyboard.json -> manim_in.json + msvg/*.svg (MathJax SVG for every formula).
// Items keep their storyboard index, so timeline.json / layout.json line up with the Chromium path.
import fs from "fs";
import crypto from "crypto";
import { createRequire } from "module";
import { STYLES } from "./board.mjs";
const require = createRequire(import.meta.url);
const { mathjax } = require("mathjax-full/js/mathjax.js");
const { TeX } = require("mathjax-full/js/input/tex.js");
const { SVG } = require("mathjax-full/js/output/svg.js");
const { liteAdaptor } = require("mathjax-full/js/adaptors/liteAdaptor.js");
const { RegisterHTMLHandler } = require("mathjax-full/js/handlers/html.js");
const { AllPackages } = require("mathjax-full/js/input/tex/AllPackages.js");
const ad = liteAdaptor(); RegisterHTMLHandler(ad);
const doc = mathjax.document("", { InputJax: new TeX({ packages: AllPackages }), OutputJax: new SVG({ fontCache: "none" }) });
// Manim keeps the style's colours only (plain look): board background + ink colours
const BG = { chalk: "#2f5f4b", whiteboard: "#f4f7fa", notebook: "#fbf5e0", blueprint: "#0f3d7a", blackboard: "#1c1e20" };
const SB = JSON.parse(fs.readFileSync("storyboard.json", "utf8"));
fs.mkdirSync("msvg", { recursive: true });
const svgFor = (tex, color) => {
  const f = "msvg/" + crypto.createHash("sha1").update(tex + color).digest("hex").slice(0, 14) + ".svg";
  if (!fs.existsSync(f)) {
    const n = doc.convert(tex, { display: true, em: 16, ex: 8, containerWidth: 80 * 16 });
    fs.writeFileSync(f, ad.innerHTML(n).replace(/<mjx-container[^>]*>/, "").replace("</mjx-container>", "").replace(/currentColor/g, color));
  }
  return f;
};
const norm = (md) => String(md).replace(/\$\$([\s\S]+?)\$\$/g, "$$$1$$").replace(/\\\(([\s\S]+?)\\\)/g, "$$$1$$").replace(/\\\[([\s\S]+?)\\\]/g, "$$$1$$");
const clean = (x) => norm(x).replace(/[*_`#>]+/g, (m) => (m.includes("_") ? m : "")).replace(/\s+/g, " ").trim();
const plainTex = (t) => t.replace(/\\(?:text|mathrm|mathbf)\{([^}]*)\}/g, "$1").replace(/\\[a-zA-Z]+/g, " ").replace(/[{}$]/g, "").replace(/\s+/g, " ").trim();
let bad = 0;
const parts = (md, col) => clean(md).split(/(\$[^$]+\$)/).filter((x) => x.trim()).map((x) => {
  if (/^\$[^$]+\$$/.test(x)) { try { return { t: "m", svg: svgFor(x.slice(1, -1), col) }; } catch { bad++; return { t: "s", v: plainTex(x) }; } }
  return { t: "s", v: x.trim() };
});
const out = { w: SB.video.w, h: SB.video.h, fps: SB.video.fps, lang: SB.lesson.lang, scenes: [] };
for (const s of SB.scenes) {
  const S = STYLES[s.style] || STYLES.chalk;
  const colors = { bg: BG[s.style] || BG.chalk, ink: S.ink, accent: S.accent, title: S.title, math: S.math };
  const items = s.items.map((it) => {
    if (it.k === "title") return { k: "title", v: clean(it.md).replace(/\$/g, "") };
    if (it.k === "text") return { k: "text", parts: parts(it.md, colors.math) };
    if (it.k === "math") { try { return { k: "math", svg: svgFor(it.tex || "", colors.math) }; } catch { bad++; return { k: "line", v: plainTex(it.tex || "") }; } }
    if (it.k === "line" || it.k === "code") return { k: it.k, v: String(it.md || "") };
    if (it.k === "list") return { k: "list", items: it.items.map((l) => parts(l, colors.math)) };
    if (it.k === "table") return { k: "table", rows: it.rows.map((r) => r.map((c) => plainTex(clean(c)))) };
    return { k: "line", v: "" };
  });
  out.scenes.push({ id: s.id, colors, items });
}
fs.writeFileSync("manim_in.json", JSON.stringify(out));
console.log(`prep_manim: ${out.scenes.length} scenes, ${fs.readdirSync("msvg").length} formulas${bad ? `, ${bad} not convertible (shown as text)` : ""}`);
