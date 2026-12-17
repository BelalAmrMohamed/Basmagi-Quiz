// =============================================================================
// api/ai-agent/_pdfLayout.js
// Bidirectional line layout for the PDF generator. PDFKit (through fontkit)
// already shapes and orders the glyphs inside one Arabic word, but it cannot
// order mixed Arabic/Latin/math lines, so words are placed here one by one.
// =============================================================================

import { texToSvg, drawMath } from "./_pdfMath.js";

const TOKEN_RE = /(\s+)|([\u0621-\u065F\u066E-\u06D3\u06D5-\u06ED\u0750-\u077F\u08A0-\u08FF]+)|([\u0660-\u0669\u06F0-\u06F9]+|[A-Za-z0-9\u00C0-\u024F]+(?:[.,_:'’\-/][A-Za-z0-9\u00C0-\u024F]+)*%?)|([\s\S])/gu;
const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<", "«": "»", "»": "«" };
const OPENERS = { "(": ")", "[": "]", "{": "}", "«": "»" };

function setFont(doc, atom) {
  doc.font(atom.font).fontSize(atom.size);
}

function textAtom(doc, text, dir, style) {
  let font = style.bold ? "Arabic-Bold" : "Arabic";
  if (style.code && /^[\x20-\x7e]*$/.test(text)) font = style.bold ? "Courier-Bold" : "Courier";
  const atom = { type: "text", text, dir, font, size: style.size, color: style.color, link: style.link };
  setFont(doc, atom);
  atom.width = doc.widthOfString(text);
  return atom;
}

function mathAtom(doc, tex, style, display = false) {
  const svg = texToSvg(tex, display);
  if (!svg) return null;
  const scale = style.size / 1000;
  return {
    type: "math", dir: "ltr", svg, size: style.size, color: style.color,
    width: svg.width * scale, ascent: svg.ascent * scale, descent: svg.descent * scale,
  };
}

/** Characters the text font cannot draw (Greek, arrows, operators) go through MathJax. */
function hasGlyph(doc, char) {
  doc.font("Arabic");
  return doc._font?.font?.hasGlyphForCodePoint?.(char.codePointAt(0)) ?? true;
}

/** Turns styled runs into measured atoms. */
export function buildAtoms(doc, runs, base) {
  const atoms = [];
  for (const run of runs) {
    const style = { ...base, ...run, color: run.link ? base.linkColor : base.color, size: base.size };
    if (run.math) {
      const atom = mathAtom(doc, run.text, style);
      atoms.push(atom || textAtom(doc, run.text, "ltr", { ...style, code: true }));
      continue;
    }
    for (const [token, space, rtl, ltr] of String(run.text || "").matchAll(TOKEN_RE)) {
      if (space) {
        const atom = textAtom(doc, style.code ? token.replace(/\t/g, "    ") : " ", "n", style);
        atoms.push({ ...atom, space: true });
      } else if (rtl) atoms.push(textAtom(doc, token, "rtl", style));
      else if (ltr) atoms.push(textAtom(doc, token, "ltr", style));
      else if (!hasGlyph(doc, token)) atoms.push(mathAtom(doc, token, style) || textAtom(doc, token, "n", style));
      else atoms.push(textAtom(doc, token, "n", style));
    }
  }
  return atoms;
}

/** Resolves the direction of spaces, punctuation and brackets (simplified UAX #9). */
function resolveDirections(atoms, baseDir) {
  const dirs = atoms.map((a) => a.dir);
  const strongBefore = (i) => {
    for (let j = i - 1; j >= 0; j -= 1) if (dirs[j] !== "n") return dirs[j];
    return baseDir;
  };
  // Bracket pairs take one direction together, so "f(x)" and "(English)" stay intact.
  const stack = [];
  atoms.forEach((atom, i) => {
    if (OPENERS[atom.text]) stack.push(i);
    else if (stack.length && atom.text === OPENERS[atoms[stack[stack.length - 1]].text]) {
      const open = stack.pop();
      const inside = dirs.slice(open + 1, i).filter((d) => d !== "n");
      let dir = baseDir;
      if (inside.length && !inside.includes(baseDir) && strongBefore(open) === inside[0]) dir = inside[0];
      dirs[open] = dir;
      dirs[i] = dir;
    }
  });
  for (let i = 0; i < dirs.length; i += 1) {
    if (dirs[i] !== "n") continue;
    let end = i;
    while (end < dirs.length && dirs[end] === "n") end += 1;
    const after = end < dirs.length ? dirs[end] : baseDir;
    const dir = strongBefore(i) === after ? after : baseDir;
    for (let j = i; j < end; j += 1) dirs[j] = dir;
    i = end - 1;
  }
  return atoms.map((atom, i) => ({ ...atom, resolved: dirs[i] }));
}

export function visualOrder(line, baseDir) {
  const levelOf = (a) => (baseDir === "rtl" ? (a.resolved === "rtl" ? 1 : 2) : (a.resolved === "rtl" ? 1 : 0));
  const items = line.map((atom) => ({ atom, level: levelOf(atom) }));
  for (let level = 2; level >= 1; level -= 1) {
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].level < level) continue;
      let end = i;
      while (end < items.length && items[end].level >= level) end += 1;
      items.splice(i, end - i, ...items.slice(i, end).reverse());
      i = end - 1;
    }
  }
  return items.map((item) => item.atom);
}

/** Greedy wrapping; atoms without a space between them stay together. */
export function wrapAtoms(doc, atoms, maxWidth, baseDir, { keepSpaces = false } = {}) {
  const resolved = resolveDirections(atoms, baseDir);
  const groups = [];
  for (const atom of resolved) {
    const last = groups[groups.length - 1];
    if (atom.space) groups.push({ atoms: [atom], space: true });
    else if (last && !last.space) last.atoms.push(atom);
    else groups.push({ atoms: [atom] });
  }

  const lines = [];
  let line = [];
  let width = 0;
  const flush = () => {
    while (!keepSpaces && line.length && line[line.length - 1].space) line.pop();
    lines.push(line);
    line = [];
    width = 0;
  };
  const push = (atom) => {
    line.push(atom);
    width += atom.width;
  };

  for (const group of groups) {
    const groupWidth = group.atoms.reduce((sum, a) => sum + a.width, 0);
    if (line.length && !group.space && width + groupWidth > maxWidth) flush();
    if (group.space && !line.length && lines.length && !keepSpaces) continue;
    for (const atom of group.atoms) {
      if (atom.type !== "text" || atom.width <= maxWidth) {
        if (line.length && width + atom.width > maxWidth && !atom.space) flush();
        push(atom);
        continue;
      }
      // A single word wider than the line (URL, long identifier) is split.
      setFont(doc, atom);
      for (const char of atom.text) {
        const charWidth = doc.widthOfString(char);
        if (line.length && width + charWidth > maxWidth) flush();
        push({ ...atom, text: char, width: charWidth });
      }
    }
  }
  if (line.length || !lines.length) flush();
  return lines;
}

export function lineMetrics(line, size) {
  let ascent = size * 0.95;
  let descent = size * 0.5;
  for (const atom of line) {
    if (atom.type !== "math") continue;
    ascent = Math.max(ascent, atom.ascent + 1);
    descent = Math.max(descent, atom.descent + 1);
  }
  return { ascent, descent, height: ascent + descent };
}

/** Draws one wrapped line inside [x, x + width] with its baseline at `baseline`. */
export function drawLine(doc, line, { x, width, baseline, align, baseDir }) {
  const ordered = visualOrder(line, baseDir);
  const used = ordered.reduce((sum, a) => sum + a.width, 0);
  let cursor = x;
  if (align === "right") cursor = x + width - used;
  else if (align === "center") cursor = x + (width - used) / 2;

  for (const atom of ordered) {
    if (atom.type === "math") drawMath(doc, atom.svg, cursor, baseline, atom.size, atom.color);
    else if (!atom.space) {
      setFont(doc, atom);
      const text = atom.resolved === "rtl" ? (MIRROR[atom.text] || atom.text) : atom.text;
      doc.fillColor(atom.color).text(text, cursor, baseline, { lineBreak: false, baseline: "alphabetic" });
    }
    cursor += atom.width;
  }
}
