// ============================================================================
// public/src/shared/tts/speech-highlight.js
// Word + sentence highlighting with the CSS Custom Highlight API. When the
// API is missing the whole paragraph gets a class instead (the old behavior).
// ============================================================================

export const WORD_HIGHLIGHT = "tts-word";
export const SENTENCE_HIGHLIGHT = "tts-sentence";
export const BLOCK_FALLBACK_CLASS = "lesson-tts-block--active";

export function supportsCustomHighlight() {
  return typeof CSS !== "undefined" && !!CSS.highlights && typeof Highlight !== "undefined";
}

export function createHighlighter({ supported = supportsCustomHighlight() } = {}) {
  let block = null;
  const clearRanges = () => {
    if (!supported) return;
    CSS.highlights.delete(WORD_HIGHLIGHT);
    CSS.highlights.delete(SENTENCE_HIGHLIGHT);
  };
  const clearBlock = () => {
    block?.classList?.remove(BLOCK_FALLBACK_CLASS);
    block = null;
  };
  return {
    supported,
    /** Marks the paragraph being read (class only in fallback mode). */
    setBlock(el) {
      clearBlock();
      if (!supported && el) { block = el; el.classList.add(BLOCK_FALLBACK_CLASS); }
    },
    setSentence(range) {
      if (!supported) return;
      if (range) CSS.highlights.set(SENTENCE_HIGHLIGHT, new Highlight(range));
      else CSS.highlights.delete(SENTENCE_HIGHLIGHT);
    },
    setWord(range) {
      if (!supported) return;
      if (range) CSS.highlights.set(WORD_HIGHLIGHT, new Highlight(range));
      else CSS.highlights.delete(WORD_HIGHLIGHT);
    },
    clear() { clearRanges(); clearBlock(); },
  };
}
