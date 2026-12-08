// ============================================================================
// public/src/shared/tts/speech-dom.js
// DOM <-> speech bridge: turns a rendered element (or a selection Range) into
// ordered "pieces" for speech-text.js, and maps spoken offsets back to a DOM
// Range for highlighting. Math is read from KaTeX's TeX annotation (never from
// the MathML + HTML text, which used to be read twice), code blocks become a
// short announcement.
// ============================================================================

import { mathToSpeech } from "./math-speech.js";
import { codeAnnouncement } from "./speech-text.js";

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "BUTTON", "SVG", "NOSCRIPT", "TEMPLATE", "IMG"]);
const FORMULA_FALLBACK = { ar: "معادلة", en: "formula" };

function isHidden(el) {
  return el.hasAttribute?.("hidden") || el.getAttribute?.("aria-hidden") === "true";
}

function texOf(el) {
  return el.querySelector?.('annotation[encoding="application/x-tex"]')?.textContent || "";
}

/**
 * @param {Node} root element to walk (or a text node)
 * @param {{lessonLang?:'ar'|'en', parse?:Function, range?:Range|null}} [opts]
 * @returns {Array<object>} pieces: {kind:'text',text,node,base} | {kind:'math'|'code',text,lang,el}
 */
export function collectPieces(root, { lessonLang = "ar", parse, range = null } = {}) {
  const pieces = [];
  const inRange = (n) => !range || range.intersectsNode(n);

  const visit = (node) => {
    if (node.nodeType === 3) {
      if (!inRange(node)) return;
      let from = 0, to = node.data.length;
      if (range) {
        if (node === range.startContainer) from = range.startOffset;
        if (node === range.endContainer) to = range.endOffset;
      }
      if (to > from) pieces.push({ kind: "text", text: node.data.slice(from, to), node, base: from });
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node;
    if (SKIP_TAGS.has(el.tagName?.toUpperCase()) || isHidden(el) || !inRange(el)) return;

    if (el.classList.contains("katex")) {
      const spoken = mathToSpeech(texOf(el), parse);
      pieces.push(spoken
        ? { kind: "math", text: spoken, lang: "en", el }
        : { kind: "math", text: FORMULA_FALLBACK[lessonLang] || FORMULA_FALLBACK.en, lang: lessonLang, el });
      return;
    }
    if (el.classList.contains("code-block-wrapper") || (el.tagName === "PRE" && !el.closest(".code-block-wrapper"))) {
      const label = el.querySelector?.(".code-lang-label")?.textContent || "";
      pieces.push({ kind: "code", text: codeAnnouncement(lessonLang, label), el }); // no forced lang: "python" goes to the English voice
      return;
    }
    if (el.tagName === "BR") { pieces.push({ kind: "text", text: " ", node: null, base: 0 }); return; }
    for (const child of el.childNodes) visit(child);
  };

  const start = range && root === range.commonAncestorContainer && root.nodeType === 3 ? root : root;
  visit(start);
  return pieces;
}

/** Pieces for the current selection range (clipped to the selected characters). */
export function collectRangePieces(range, opts = {}) {
  const container = range.commonAncestorContainer;
  return collectPieces(container, { ...opts, range });
}

/**
 * DOM Range covering stream chars [from, to). Text pieces map char-exactly;
 * a spoken math/code phrase maps to its whole element.
 */
export function rangeForOffsets(stream, from, to, doc = document) {
  if (to <= from || from < 0 || to > stream.text.length) return null;
  const first = stream.pieces[stream.pieceOf[from]];
  const last = stream.pieces[stream.pieceOf[to - 1]];
  if (!first || !last) return null;
  const range = doc.createRange();
  try {
    if (first.node) range.setStart(first.node, first.base + stream.offsetOf[from]);
    else if (first.el) range.setStartBefore(first.el);
    else return null;
    if (last.node) range.setEnd(last.node, last.base + stream.offsetOf[to - 1] + 1);
    else if (last.el) range.setEndAfter(last.el);
    else return null;
  } catch {
    return null;
  }
  return range;
}
