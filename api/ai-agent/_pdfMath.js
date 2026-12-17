// =============================================================================
// api/ai-agent/_pdfMath.js
// LaTeX -> SVG (MathJax) -> vector paths on a PDFKit document.
// =============================================================================

import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const mathDocument = mathjax.document("", {
  InputJax: new TeX({
    packages: AllPackages.filter((name) => name !== "bussproofs"),
    formatError: (_, error) => { throw error; },
  }),
  OutputJax: new SVG({ fontCache: "none" }),
});

const attr = (node, name) => adaptor.getAttribute(node, name);

/** @returns {{root: object, minX: number, width: number, ascent: number, descent: number} | null} */
export function texToSvg(tex, display = false) {
  try {
    const container = mathDocument.convert(String(tex), { display });
    const root = adaptor.firstChild(container);
    const [minX, minY, width, height] = String(attr(root, "viewBox")).split(/\s+/).map(Number);
    if (![minX, minY, width, height].every(Number.isFinite)) return null;
    return { root, minX, width, ascent: -minY, descent: height + minY };
  } catch {
    return null; // invalid TeX: the caller prints the source instead
  }
}

/**
 * PDFKit reflects the wrong control point for the smooth quadratic "T" command,
 * which MathJax glyphs use a lot, so expand every T into an explicit Q.
 */
export function expandSmoothQuads(d) {
  let x = 0;
  let y = 0;
  let control = null;
  let start = [0, 0];
  let out = "";
  for (const [, command, rest] of String(d).matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    const n = (rest.match(/-?(?:\d*\.\d+|\d+)(?:e-?\d+)?/g) || []).map(Number);
    if (command === "T") {
      for (let i = 0; i + 1 < n.length; i += 2) {
        const [cx, cy] = control ? [2 * x - control[0], 2 * y - control[1]] : [x, y];
        out += `Q${cx} ${cy} ${n[i]} ${n[i + 1]}`;
        control = [cx, cy];
        [x, y] = [n[i], n[i + 1]];
      }
      continue;
    }
    out += command + rest;
    // MathJax writes absolute commands only.
    if (command === "Z") [x, y] = start;
    else if (command === "H") x = n[n.length - 1];
    else if (command === "V") y = n[n.length - 1];
    else if (n.length) [x, y] = n.slice(-2);
    if (command === "M") start = n.slice(0, 2);
    control = command === "Q" ? n.slice(-4, -2) : null;
  }
  return out;
}

function applyTransform(doc, value) {
  for (const [, name, args] of String(value || "").matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [a, b, c, d, e, f] = args.split(/[\s,]+/).map(Number);
    if (name === "translate") doc.transform(1, 0, 0, 1, a, b || 0);
    else if (name === "scale") doc.transform(a, 0, 0, b ?? a, 0, 0);
    else if (name === "matrix") doc.transform(a, b, c, d, e, f);
  }
}

function drawNode(doc, node, color) {
  const kind = adaptor.kind(node);
  if (kind === "#text" || kind === "#comment") return;
  doc.save();
  applyTransform(doc, attr(node, "transform"));
  const num = (name) => Number(attr(node, name)) || 0;

  if (kind === "path" && attr(node, "d")) {
    doc.path(expandSmoothQuads(attr(node, "d"))).fill(color);
  } else if (kind === "rect") {
    doc.rect(num("x"), num("y"), num("width"), num("height")).fill(color);
  } else if (kind === "line") {
    doc.moveTo(num("x1"), num("y1")).lineTo(num("x2"), num("y2")).lineWidth(num("stroke-width") || 60).stroke(color);
  } else if (kind === "text") {
    doc.transform(1, 0, 0, 1, num("x"), num("y"));
    doc.font("Arabic").fontSize(parseFloat(attr(node, "font-size")) || 884).fillColor(color)
      .text(adaptor.textContent(node), 0, 0, { lineBreak: false, baseline: "alphabetic" });
  } else {
    if (kind === "svg") {
      // Nested <svg> (stretchy delimiters and arrows): clip and map its viewBox.
      const [vx, vy, vw, vh] = String(attr(node, "viewBox")).split(/\s+/).map(Number);
      doc.rect(num("x"), num("y"), num("width"), num("height")).clip();
      doc.transform(num("width") / vw, 0, 0, num("height") / vh,
        num("x") - (vx * num("width")) / vw, num("y") - (vy * num("height")) / vh);
    }
    for (const child of adaptor.childNodes(node)) drawNode(doc, child, color);
  }
  doc.restore();
}

export function drawMath(doc, svg, x, baseline, size, color) {
  doc.save();
  doc.transform(size / 1000, 0, 0, size / 1000, x - (svg.minX * size) / 1000, baseline);
  for (const child of adaptor.childNodes(svg.root)) drawNode(doc, child, color);
  doc.restore();
}
