// public/src/shared/markdown-css.js
//
// Shared CSS for markdown / KaTeX rendering, mirrored from create-quiz.
// Imported by export-to-html.js and export-to-quiz.js and interpolated
// directly into the <style> tag of each generated standalone HTML file.
//
// ── What is NOT in this module ───────────────────────────────────────────────
// The :root variable mappings that wire --color-primary, --color-border, etc.
// to the host document's design tokens differ between the two consumers:
//
//   export-to-html  → hardcoded dark-theme hex values  (e.g. --color-primary: #3b82f6)
//   export-to-quiz  → references to quiz design tokens (e.g. --color-primary: var(--info))
//
// Those per-context :root blocks (and the [data-theme="dark"] override in
// export-to-quiz that re-sets --color-code) therefore remain in each file.
//
// ── font-family note ─────────────────────────────────────────────────────────
// Four rules below reference --font-mono with a CSS fallback stack.
// • export-to-quiz defines --font-mono in its design-token :root block, so
//   the var() resolves to that value — no behavioural change.
// • export-to-html does not define --font-mono, so the CSS fallback stack
//   kicks in — identical to what those rules contained before this refactor.

export const MARKDOWN_CSS = `
/* ══════════════════════════════════════════════════════════════════════════════
   src/styles/markdown.css
   Shared Markdown + KaTeX visual styles.
   CSS variables at themes.css
   ══════════════════════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════════════════════
   DIRECTION + OVERFLOW UTILITIES
   ══════════════════════════════════════════════════════════════════════════════ */

.ltr {
  direction: ltr;
}

/* Every element that receives renderMarkdown() output should opt in to
   overflow-wrap so long tokens, URLs, and KaTeX never escape their card. */
.md-content,
.question-text,
.option-label,
.feedback,
.explanation-body,
.formal-answer,
.formal-answer-text {
  overflow-wrap: break-word;
  word-break: break-word;
  min-width: 0;
}

/* ══════════════════════════════════════════════════════════════════════════════
   READER-CONTROLLED FONT + HIGHLIGHT HOOKS
   ══════════════════════════════════════════════════════════════════════════════
   Two CSS-variable hooks only — no picker UI lives here. The lesson viewer
   sets --md-font-family / --md-highlight-color as inline styles on its own
   container (see features/lessons/lesson-reader-prefs.js), so the choice is
   scoped to that subtree and every other renderMarkdown() call site on the
   platform keeps its existing appearance via the fallbacks below.

   inherit  -> unset means "whatever the host page already used", which is
   exactly the previous hardcoded behaviour for these containers.           */

.md-content,
.question-text,
.option-label,
.feedback,
.explanation-body,
.formal-answer,
.formal-answer-text {
  font-family: var(--md-font-family, inherit);
}

/* ==highlighted text== -> applyInline() in markdown.js. Deliberately a
   <span>, not <mark>, so the color is fully ours (see that function's
   comment). The default is a yellow-equivalent that stays legible on both
   light and dark themes. A per-span \`== text == (color)\` suffix sets this
   variable inline on that one span, so several highlighted runs in the
   same document can each carry a different color independent of the
   container-wide default set here. */
.md-highlight {
  background-color: var(--md-highlight-color, rgba(250, 204, 21, 0.38));
  color: inherit;
  border-radius: 3px;
  padding: 0.05em 0.18em;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}


/* ══════════════════════════════════════════════════════════════════════════════
   HEADINGS
   ══════════════════════════════════════════════════════════════════════════════ */

.md-h1,
.md-h2,
.md-h3,
.md-h4,
.md-h5,
.md-h6 {
  margin: 0.6em 0 0.3em;
  color: var(--color-text-primary);
  line-height: 1.3;
}
.md-h1 {
  font-size: 1.6em;
  border-bottom: 2px solid var(--color-border);
  padding-bottom: 4px;
}
.md-h2 {
  font-size: 1.35em;
  border-bottom: 1px solid var(--color-border);
  padding-bottom: 3px;
}
.md-h3 {
  font-size: 1.15em;
}
.md-h4 {
  font-size: 1.05em;
}
.md-h5 {
  font-size: 0.95em;
}
.md-h6 {
  font-size: 0.9em;
  opacity: 0.85;
}

/* ══════════════════════════════════════════════════════════════════════════════
   HORIZONTAL RULE
   ══════════════════════════════════════════════════════════════════════════════ */

.md-hr {
  border: none;
  border-top: 2px solid var(--color-border);
  margin: 0.8em 0;
}

/* ══════════════════════════════════════════════════════════════════════════════
   BLOCKQUOTE
   ══════════════════════════════════════════════════════════════════════════════ */

/* Telegram-style quote: translucent green fill, accent bar on the START side
   of the quote's own direction, and a quote glyph in the trailing corner
   (padding-inline-end keeps the text clear of it). */
.md-blockquote {
  position: relative;
  margin: 0.5em 0;
  padding-block: 0.55rem;
  padding-inline: 1rem 2rem;
  background: rgba(75, 160, 45, 0.14);
  border-inline-start: 3.5px solid #4ba02d;
  border-radius: 7px;
  text-align: start;
  color: var(--color-text-primary);
}

.md-blockquote::after {
  content: "”";
  position: absolute;
  top: 0.25rem;
  inset-inline-end: 0.55rem;
  color: rgba(75, 160, 45, 0.75);
  font-size: 1.1rem;
  font-style: normal;
  line-height: 1;
  pointer-events: none;
  user-select: none;
}

/* ══════════════════════════════════════════════════════════════════════════════
   PARAGRAPHS  (Fix 4 — replaces the old bare-line + <br> approach)
   ══════════════════════════════════════════════════════════════════════════════ */

/* Every block of consecutive text lines is now wrapped in a <p class="md-p">.
   Vertical rhythm comes from margin rather than injected <br> tags. */
.md-p {
  margin: 0.35em 0;
  line-height: 1.6;
  color: var(--color-text-primary);
}
.md-p:first-child {
  margin-top: 0;
}
.md-p:last-child {
  margin-bottom: 0;
}

/* ══════════════════════════════════════════════════════════════════════════════
   LISTS
   ══════════════════════════════════════════════════════════════════════════════ */

.md-list {
  /* Fix 1 (RTL): use logical properties so indentation tracks the
     inline-start edge in both LTR and RTL contexts.
     Physical margin-left was the culprit: in RTL layouts it pushed list
     markers off the wrong (right) side of the container. */
  margin-block: 0.4em;
  margin-inline-start: 1.4em;
  margin-inline-end: 0;
  padding: 0;
  color: var(--color-text-primary);
}
.md-list li {
  margin-bottom: 4px;
  line-height: 1.6;
}

/* A list takes its direction from its FIRST item, but each item resolves its
   own. When an item runs the other way (an Arabic item in an English list, or
   the reverse) its outside marker lands on the side the list has no margin on
   and spills out of the container. Give that item the same indent on its own
   start side. :where() keeps this at zero specificity, so hosts that lay lists
   out differently (e.g. the AI agent's inside markers) can simply override it. */
:where(.md-list[dir="ltr"] > li[dir="rtl"], .md-list[dir="rtl"] > li[dir="ltr"]) {
  margin-inline-start: 1.4em;
}

/* ── Nested list indentation & bullet-style progression (Fix 2) ─────────────
   Each level of nesting gets its own list-style-type so readers can
   distinguish depth at a glance: disc → circle → square for <ul>.
   Nested <ol> inherits decimal numbering by default.                        */

/* Extra breathing room around any nested list */
.md-list .md-list {
  margin-block-start: 4px;
  margin-block-end: 2px;
}

/* Level 2 unordered: open circle */
ul.md-list > li > ul.md-list {
  list-style-type: circle;
}

/* Level 3+ unordered: filled square */
ul.md-list > li > ul.md-list > li > ul.md-list {
  list-style-type: square;
}

/* ══════════════════════════════════════════════════════════════════════════════
   INLINE LINK & IMAGE
   ══════════════════════════════════════════════════════════════════════════════ */

.md-link {
  color: var(--color-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.md-img {
  max-width: 100%;
  height: auto;
  border-radius: 6px;
  margin: 4px 0;
  display: block;
}

/* ══════════════════════════════════════════════════════════════════════════════
   MEDIA EMBEDS (video / audio / YouTube) — GitHub-style inline media
   ══════════════════════════════════════════════════════════════════════════════ */

.md-embed {
  margin: 8px 0;
  display: flex;
  justify-content: center;
}
.md-video,
.md-video-embed {
  max-width: 100%;
  border-radius: 8px;
  display: block;
}
.md-video {
  background: #000;
}
.md-audio {
  max-width: 100%;
  min-width: 240px;
  display: block;
}

/* ══════════════════════════════════════════════════════════════════════════════
   INLINE MEDIA CONTAINERS + USER-RESIZABLE MEDIA
   Mirrored from src/styles/markdown.css (see that file for the full doc
   comment). Static exports (export-to-html/pdf/pptx) never run the
   companion resize JS from markdown.js — since those outputs bake
   renderMarkdown()'s string result into non-interactive/print HTML — so
   these rules are inert there and only take effect in export-to-quiz.js's
   fully-interactive standalone quiz export, which DOES inline the resize
   JS below alongside this stylesheet.
   ══════════════════════════════════════════════════════════════════════════════ */

.media-container {
  position: relative;
  border-radius: 12px;
  overflow: hidden;
  min-height: 52px;
  width: 100%;
  max-width: 100%;
  margin: 8px auto;
}

.media-container.md-media-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 80px;
  padding: 16px;
  border: 2px dashed var(--color-border);
  background: var(--color-background-secondary);
}

.question-image-container {
  text-align: center;
  min-height: 160px;
}

.question-image,
.md-img.md-inline-media,
.media-container img.md-img {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0 auto;
  border-radius: 12px;
  border: 2px solid var(--color-border);
  box-shadow: var(--shadow-sm);
}

.question-audio-container .question-audio {
  display: block;
  width: 100%;
  height: 52px;
  min-width: 300px;
  border-radius: 12px;
  border: 2px solid var(--color-border);
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
}

@media (max-width: 480px) {
  .question-audio-container .question-audio {
    min-width: 250px;
  }
}

.question-video-container .question-video {
  display: block;
  width: 100%;
  max-height: min(420px, 55vh);
  border-radius: 12px;
  border: 2px solid var(--color-border);
  background: var(--color-background);
  box-shadow: var(--shadow-sm);
}

.question-video-container .youtube-embed {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  height: auto;
  min-height: 200px;
  max-height: min(420px, 55vh);
  border-radius: 12px;
  border: 2px solid var(--color-border);
  background: var(--color-background);
  box-shadow: var(--shadow-sm);
}

/* Media Shimmer Skeletons */
.media-skeleton {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 120px;
  padding: 24px;
  border-radius: 12px;
  border: 2px dashed var(--color-border);
  background: var(--color-background-secondary);
}

.media-skeleton--hidden {
  display: none;
}

.media-skeleton--error {
  border-style: solid;
  border-color: var(--color-error);
  background: var(--color-error-light);
}

.skeleton-media {
  width: 100%;
  max-width: 320px;
  height: 48px;
  border-radius: 10px;
  background: linear-gradient(90deg,
      var(--color-border) 0%,
      var(--color-border-light) 40%,
      var(--color-border) 80%);
  background-size: 1200px 100%;
  animation: media-shimmer 1.6s ease-in-out infinite;
}

@keyframes media-shimmer {
  0% {
    background-position: -1200px 0;
  }

  100% {
    background-position: 1200px 0;
  }
}

.media-skeleton-label {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--color-text-secondary);
}

.media-error {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--color-error);
  text-align: center;
}

/* ── User-Resizable Media ──────────────────────────────────────────────── */
.media-container.resizable-media {
  max-width: 100%;
  width: fit-content;
  touch-action: none;
  /* Corner handles sit half outside the box (-10px); overflow:hidden on the
     base .media-container would clip them. Media elements round themselves. */
  overflow: visible;
}

.media-container.resizable-media > img,
.media-container.resizable-media > video,
.media-container.resizable-media > iframe {
  width: 100%;
  height: 100%;
}

.media-container.resizable-media > audio {
  width: 100%;
  height: 52px;
}

.question-image-container.resizable-media .question-image,
.media-container.resizable-media img.md-img {
  height: 100%;
  object-fit: contain;
}

.question-video-container.resizable-media .question-video,
.question-video-container.resizable-media .youtube-embed {
  height: 100%;
  max-height: none;
  aspect-ratio: auto;
}

.question-audio-container.resizable-media {
  min-height: 52px;
  max-height: 200px;
}

.question-image-container.resizable-media,
.question-video-container.resizable-media {
  min-height: 120px;
}

.resize-handle {
  position: absolute;
  z-index: 4;
  opacity: 0;
  transition: opacity 0.15s ease;
  display: flex;
  align-items: center;
  justify-content: center;
}

.resize-handle::before {
  content: "";
  display: block;
  background: var(--color-primary);
  border: 2px solid var(--color-background);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
}

.media-container.resizable-media:hover .resize-handle,
.media-container.resizable-media:focus-within .resize-handle,
.resize-handle.is-active {
  opacity: 1;
}

.resize-handle--nw,
.resize-handle--ne,
.resize-handle--sw,
.resize-handle--se {
  width: 20px;
  height: 20px;
}

.resize-handle--nw::before,
.resize-handle--ne::before,
.resize-handle--sw::before,
.resize-handle--se::before {
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.resize-handle--nw {
  top: -10px;
  left: -10px;
  cursor: nwse-resize;
}

.resize-handle--ne {
  top: -10px;
  right: -10px;
  cursor: nesw-resize;
}

.resize-handle--sw {
  bottom: -10px;
  left: -10px;
  cursor: nesw-resize;
}

.resize-handle--se {
  bottom: -10px;
  right: -10px;
  cursor: nwse-resize;
}

.resize-handle--w,
.resize-handle--e {
  width: 12px;
  height: 44px;
  top: 50%;
  transform: translateY(-50%);
  cursor: ew-resize;
}

.resize-handle--w {
  left: -6px;
}

.resize-handle--e {
  right: -6px;
}

.resize-handle--w::before,
.resize-handle--e::before {
  width: 4px;
  height: 32px;
  border-radius: 100px;
}

@media (pointer: coarse) {
  .question-audio-container .resize-handle--w,
  .question-audio-container .resize-handle--e {
    width: 28px;
    opacity: 1;
  }

  .question-audio-container .resize-handle--w::before,
  .question-audio-container .resize-handle--e::before {
    width: 6px;
    height: 40px;
  }

  .resize-handle--nw,
  .resize-handle--ne,
  .resize-handle--sw,
  .resize-handle--se {
    opacity: 1;
    width: 30px;
    height: 30px;
  }

  .resize-handle--nw::before,
  .resize-handle--ne::before,
  .resize-handle--sw::before,
  .resize-handle--se::before {
    width: 14px;
    height: 14px;
  }

  .resize-handle--nw {
    top: -15px;
    left: -15px;
  }

  .resize-handle--ne {
    top: -15px;
    right: -15px;
  }

  .resize-handle--sw {
    bottom: -15px;
    left: -15px;
  }

  .resize-handle--se {
    bottom: -15px;
    right: -15px;
  }
}

body.is-resizing-media {
  user-select: none;
  cursor: nwse-resize;
}

body.is-resizing-media .media-container.resizable-media {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}


/* ══════════════════════════════════════════════════════════════════════════════
   KATEX / MATH
   ══════════════════════════════════════════════════════════════════════════════ */

.math-block,
.katex-display {
  display: block;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  padding: 10px 0;
  text-align: center;
  font-size: 1.05em;
  max-width: 100%;
}
.math-inline {
  display: inline;
}
.math-raw {
  font-family: "Courier New", Courier, monospace;
  font-size: 0.92em;
  background: var(--color-background);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  padding: 1px 5px;
  color: var(--color-text-primary);
}

/* ══════════════════════════════════════════════════════════════════════════════
   INLINE CODE
   ══════════════════════════════════════════════════════════════════════════════ */

.inline-code {
  font-family: "SF Mono", "Fira Code", "Cascadia Code", Consolas, monospace;
  font-size: 0.88em;

  background: color(srgb 0.7634 0.7595 0.7166 / 0.05);
  border: 0.727273px solid color(srgb 0.8856 0.88196 0.8544 / 0.25);
  color: rgb(244, 169, 169);

  border-radius: 5px;
  padding: 1px 6px;

  white-space: normal;
  word-break: break-all;
}

[data-theme="light"] .inline-code {
  background: black;
  border-color: gray;
  color: white;
}

/* ══════════════════════════════════════════════════════════════════════════════
   CODE BLOCKS — same look as the AI Agent rich input (rich-input.css)
   Mirrored from src/styles/markdown.css. Exports are dark by default (each
   consumer's :root block defines the --color-* tokens); [data-theme="light"]
   switches the syntax palette. Syntax colours mirror the rich input's hljs
   palette (GitHub light / dark).
   ══════════════════════════════════════════════════════════════════════════════ */

.code-block-wrapper {
  --mdcb-fg: var(--color-text-primary, #e6e6e6);
  --mdcb-muted: var(--color-text-secondary, #aaa);
  --mdcb-border: var(--color-border, #333);
  --mdcb-card: var(--color-surface, var(--color-background-secondary, #1e1e1e));
  --mdcb-bg: color-mix(in srgb, var(--color-background-secondary, #1e1e1e) 70%, var(--mdcb-card));
  --mdcb-hover: color-mix(in srgb, var(--mdcb-fg) 10%, transparent);

  --mdcb-comment: #7d8590;
  --mdcb-kw: #ff7b72;
  --mdcb-str: #a5d6ff;
  --mdcb-num: #79c0ff;
  --mdcb-fn: #d2a8ff;
  --mdcb-type: #ffa657;
  --mdcb-attr: #7ee787;

  display: grid;
  grid-template-columns: auto 1fr auto auto;
  grid-template-rows: auto 1fr;
  margin: 16px 0;
  direction: ltr !important;
  text-align: left;
  border-radius: 14px;
  background: var(--mdcb-bg);
  border: 1px solid var(--mdcb-border);
  color: var(--mdcb-fg);
  position: relative;
  max-height: 500px;
  overflow: hidden;
}

[data-theme="light"] .code-block-wrapper {
  --mdcb-comment: #6e7781;
  --mdcb-kw: #cf222e;
  --mdcb-str: #0a3069;
  --mdcb-num: #0550ae;
  --mdcb-fn: #8250df;
  --mdcb-type: #953800;
  --mdcb-attr: #116329;
}

/* Header bar */
.code-block-wrapper::before {
  content: "";
  grid-column: 1 / -1;
  grid-row: 1;
  height: 34px;
  background: color-mix(in srgb, var(--mdcb-fg) 3%, transparent);
  border-bottom: 1px solid var(--mdcb-border);
  z-index: 1;
}

/* Language label — sits inside the collapse button, next to the chevron
   (the same way the rich input shows "Collapse"). It inherits the button's
   colour so the hover state recolours both together. */
.code-lang-label {
  padding-inline-end: 2px;
  text-align: left !important;
  direction: ltr !important;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: inherit;
  user-select: none;
}

/* Header buttons — ghost style, always visible (like the rich input).
   Scoped to .code-block-wrapper > button.… on purpose: host pages (the
   notebook runtime, for one) ship a blanket button { min-height; padding;
   border; background } reset that has the same weight as a bare class
   selector and was inflating these buttons. The extra parent + element
   qualifier (and :not(:disabled) on :hover) outweighs such resets. */
.code-block-wrapper > button.copy-code-btn,
.code-block-wrapper > button.code-download-btn,
.code-block-wrapper > button.code-collapse-btn {
  z-index: 2;
  align-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  box-sizing: border-box;
  height: 24px;
  min-height: 0;
  padding: 0 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--mdcb-muted);
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.code-block-wrapper > button.copy-code-btn .copy-label {
  font-family: "Inter", "Tajawal", sans-serif;
}

.code-block-wrapper > button.copy-code-btn:hover:not(:disabled),
.code-block-wrapper > button.code-download-btn:hover:not(:disabled),
.code-block-wrapper > button.code-collapse-btn:hover:not(:disabled) {
  background: var(--mdcb-hover);
  color: var(--mdcb-fg);
}

.code-block-wrapper > button.copy-code-btn:active:not(:disabled),
.code-block-wrapper > button.code-download-btn:active:not(:disabled),
.code-block-wrapper > button.code-collapse-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.code-block-wrapper > button.copy-code-btn:focus-visible,
.code-block-wrapper > button.code-download-btn:focus-visible,
.code-block-wrapper > button.code-collapse-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-primary, #b94a16) 55%, transparent);
  outline-offset: 1px;
}

.code-block-wrapper > button.copy-code-btn.copied,
.code-block-wrapper > button.code-download-btn.copied {
  color: #34d399;
}

.code-block-wrapper > button.copy-code-btn {
  grid-column: 4;
  grid-row: 1;
  justify-self: end;
  margin-right: 8px;
}

/* Icon-only (the tooltip names the file that will be saved). */
.code-block-wrapper > button.code-download-btn {
  grid-column: 3;
  grid-row: 1;
  justify-self: end;
  margin-right: 4px;
  width: 24px;
  padding: 0;
}

.code-block-wrapper > button.code-collapse-btn {
  grid-column: 1;
  grid-row: 1;
  justify-self: start;
  margin-left: 8px;
  min-width: 24px;
  padding: 0 6px;
}

/* Collapse / expand glyphs (same pair the rich input uses). The button holds
   both; the wrapper's state decides which one shows. */
.code-collapse-btn .cb-ic-expand {
  display: none;
}

.code-block-wrapper.is-collapsed .code-collapse-btn .cb-ic-collapse {
  display: none;
}

.code-block-wrapper.is-collapsed .code-collapse-btn .cb-ic-expand {
  display: inline-block;
}

/* Collapsed state — header + a short peek that fades out at the bottom. */
.code-block-wrapper.is-collapsed {
  max-height: none;
}

.code-block-wrapper.is-collapsed .code-block {
  box-sizing: border-box;
  max-height: 3.25rem;
  overflow: hidden;
}

.code-block-wrapper.is-collapsed::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 24px;
  background: linear-gradient(to top, var(--mdcb-bg), transparent);
  pointer-events: none;
  z-index: 2;
}

/* Scrollable code body (<pre>) */
.code-block {
  grid-column: 1 / -1;
  grid-row: 2;
  display: flex;
  align-items: flex-start;
  margin: 0;
  padding: 12px 14px;
  background: transparent;
  overflow: auto;
  -webkit-overflow-scrolling: touch;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
  line-height: 1.6;
  white-space: pre;
  text-align: left;
  tab-size: 2;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--mdcb-muted) 45%, transparent) transparent;
}

.code-block::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.code-block::-webkit-scrollbar-track {
  background: transparent;
}

.code-block::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--mdcb-muted) 45%, transparent);
  border-radius: 4px;
}

.code-block::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--mdcb-muted) 65%, transparent);
}

.code-block code {
  flex: 1 0 auto;
  min-width: 0;
  background: none;
  border: 0;
  padding: 0;
  border-radius: 0;
  font-size: inherit;
  color: var(--mdcb-fg);
}

/* Line-number gutter (sticky while scrolling sideways) */
.code-line-numbers {
  flex: none;
  position: sticky;
  left: 0;
  z-index: 1;
  margin: -12px 0;
  padding: 12px 10px 12px 14px;
  text-align: right;
  white-space: pre;
  user-select: none;
  pointer-events: none;
  font: inherit;
  line-height: inherit;
  color: var(--mdcb-muted);
  opacity: 0.7;
  background: var(--mdcb-bg);
  border-right: 1px solid var(--mdcb-border);
}

/* Chrome measures sticky left from the <pre>'s content edge, which cancels a
   negative left margin and leaves the gutter on top of the code. So when a
   gutter exists, drop the <pre>'s left padding and give it to the code. */
.code-block:has(> .code-line-numbers) {
  padding-left: 0;
}

.code-block .code-line-numbers + code {
  padding-left: 14px;
}

/* ══════════════════════════════════════════════════════════════════════════════
   GFM TABLES
   ══════════════════════════════════════════════════════════════════════════════ */

/* Outer scroll container — owns the glass aesthetic */
.md-table-wrapper {
  width: 100%;
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  margin: 16px 0;
  border-radius: 14px;

  /* Glassmorphism */
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.1),
    var(--shadow-md, 0 4px 6px rgba(0, 0, 0, 0.07));

  /*
   * Scroll-shadow technique: CSS-only affordance that appears at the edges
   * only when there is content to scroll.
   * background-attachment: local  — the gradient moves with scroll,
   * disappearing when the edge is reached.
   * background-attachment: scroll — fixed to the viewport, always visible.
   */
  background-image:
    linear-gradient(to left, rgba(255, 255, 255, 0.06) 20%, transparent),
    linear-gradient(to right, rgba(255, 255, 255, 0.06) 20%, transparent),
    radial-gradient(
      farthest-side at 100% 50%,
      rgba(0, 0, 0, 0.12),
      transparent
    ),
    radial-gradient(farthest-side at 0% 50%, rgba(0, 0, 0, 0.12), transparent);
  background-size:
    40px 100%,
    40px 100%,
    12px 100%,
    12px 100%;
  background-position: right, left, right, left;
  background-repeat: no-repeat;
  background-attachment: local, local, scroll, scroll;
  background-color: rgba(255, 255, 255, 0.06);
}

.md-table {
  min-width: max-content; /* lets the table grow naturally; wrapper scrolls */
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9rem;
  line-height: 1.55;
  direction: ltr;
  text-align: left;
}

/* Header row — frosted accent layer */
.md-table thead tr {
  background: rgba(99, 102, 241, 0.1); /* primary tint */
  border-bottom: 2px solid rgba(99, 102, 241, 0.22);
}

.md-table th {
  padding: 11px 16px;
  font-weight: 700;
  color: var(--color-text-primary);
  white-space: nowrap; /* keep headers on one line */
  letter-spacing: 0.01em;
  /* Subtle inset highlight on each header cell top edge */
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1);
}

/* Body cells */
.md-table td {
  padding: 10px 16px;
  vertical-align: top;
  white-space: normal;
  min-width: 90px;
  overflow-wrap: break-word;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

/* Alternating rows — very subtle frosted stripe */
.md-table tbody tr:nth-child(even) {
  background: var(--color-background-secondary, rgba(0, 0, 0, 0.025));
}

/* Row hover — lift the glass slightly */
.md-table tbody tr {
  transition:
    background 0.14s ease,
    box-shadow 0.14s ease;
}
.md-table tbody tr:hover {
  background: rgba(99, 102, 241, 0.07);
  box-shadow: inset 0 0 0 1px rgba(99, 102, 241, 0.12);
}

/* Last row — no bottom border so it doesn't double-up with wrapper border */
.md-table tbody tr:last-child td {
  border-bottom: none;
}

/* ── Light-theme table overrides ───────────────────────────────────────────── */
[data-theme="light"] .md-table-wrapper {
  background: rgba(0, 0, 0, 0.02);
  border-color: rgba(0, 0, 0, 0.08);
  background-image:
    linear-gradient(to left, rgba(0, 0, 0, 0.02) 20%, transparent),
    linear-gradient(to right, rgba(0, 0, 0, 0.02) 20%, transparent),
    radial-gradient(
      farthest-side at 100% 50%,
      rgba(0, 0, 0, 0.08),
      transparent
    ),
    radial-gradient(farthest-side at 0% 50%, rgba(0, 0, 0, 0.08), transparent);
  background-size:
    40px 100%,
    40px 100%,
    12px 100%,
    12px 100%;
  background-position: right, left, right, left;
  background-repeat: no-repeat;
  background-attachment: local, local, scroll, scroll;
  background-color: rgba(0, 0, 0, 0.02);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.8),
    var(--shadow-sm, 0 1px 3px rgba(0, 0, 0, 0.06));
}

[data-theme="light"] .md-table thead tr {
  background: rgba(99, 102, 241, 0.07);
  border-bottom-color: rgba(99, 102, 241, 0.18);
}

[data-theme="light"] .md-table td {
  border-bottom-color: rgba(0, 0, 0, 0.05);
}

[data-theme="light"] .md-table tbody tr:nth-child(even) {
  background: rgba(0, 0, 0, 0.025);
}

[data-theme="light"] .md-table tbody tr:hover {
  background: rgba(99, 102, 241, 0.05);
  box-shadow: inset 0 0 0 1px rgba(99, 102, 241, 0.1);
}

/* ── Dark-slate table overrides ────────────────────────────────────────────── */
[data-theme="dark-slate"] .md-table thead tr {
  background: rgba(99, 102, 241, 0.14);
  border-bottom-color: rgba(99, 102, 241, 0.28);
}

[data-theme="dark"] .md-table th,
[data-theme="dark-slate"] .md-table th {
  background: rgba(99, 102, 241, 0.14);
}

[data-theme="dark"] .md-table tbody tr:nth-child(even),
[data-theme="dark-slate"] .md-table tbody tr:nth-child(even) {
  background: rgba(255, 255, 255, 0.04);
}

[data-theme="dark"] .md-table tbody tr:hover,
[data-theme="dark-slate"] .md-table tbody tr:hover {
  background: rgba(99, 102, 241, 0.09);
}

/* ── Dark-theme table overrides ────────────────────────────────────────────── */
[data-theme="dark"] .md-table-wrapper,
[data-theme="dark-slate"] .md-table-wrapper {
  background:
    linear-gradient(to left, var(--color-background) 20%, transparent) right,
    linear-gradient(to right, var(--color-background) 20%, transparent) left,
    radial-gradient(
        farthest-side at 100% 50%,
        rgba(255, 255, 255, 0.07),
        transparent
      )
      right,
    radial-gradient(
        farthest-side at 0% 50%,
        rgba(255, 255, 255, 0.07),
        transparent
      )
      left;
  background-color: var(--color-background);
  background-repeat: no-repeat;
  background-size:
    40px 100%,
    40px 100%,
    10px 100%,
    10px 100%;
  background-attachment: local, local, scroll, scroll;
}

/* ══════════════════════════════════════════════════════════════════════════════
   MOBILE OVERRIDES
   ══════════════════════════════════════════════════════════════════════════════ */

@media (max-width: 480px) {
  .code-block {
    font-size: 12px;
    padding: 12px;
  }

  .code-block:has(> .code-line-numbers) {
    padding-left: 0;
  }

  .code-block .code-line-numbers + code {
    padding-left: 12px;
  }

  .code-line-numbers {
    padding: 12px 10px 12px 12px;
  }

  .md-table th,
  .md-table td {
    padding: 8px 12px;
    font-size: 0.85rem;
  }
}

/* ─── Reading Passage ─────────────────────────────────────────────────────── */
.reading-passage {
  max-height: min(420px, 55vh);
  overflow-y: auto;
  padding: 20px 24px;
  border-radius: 12px;
  border: 1px solid var(--color-border);
  background: var(--color-background-secondary);
  font-size: 1.05rem;
  font-weight: 500;
  line-height: 1.75;
  scrollbar-width: thin;
  scrollbar-color: var(--color-border) transparent;
  margin-bottom: 20px;
}

.passage-content {
  color: var(--color-text-primary);
  font-size: 15px;
}

@media (max-width: 768px) {
  .reading-passage {
    max-height: min(360px, 50vh);
    padding: 16px 18px;
    font-size: 1rem;
  }
}

/* ══════════════════════════════════════════════════════════════════════════════
   SYNTAX HIGHLIGHTING TOKENS  (used by highlightCode() in markdown.js)
   ══════════════════════════════════════════════════════════════════════════════
   Colours come from the --mdcb-* variables on .code-block-wrapper (dark by
   default, [data-theme="light"] override above).
   ══════════════════════════════════════════════════════════════════════════════ */

.code-block .sh-comment  { color: var(--mdcb-comment); font-style: italic; }
.code-block .sh-keyword  { color: var(--mdcb-kw); }
.code-block .sh-string   { color: var(--mdcb-str); }
.code-block .sh-number   { color: var(--mdcb-num); }
.code-block .sh-function { color: var(--mdcb-fn); }
.code-block .sh-type,
.code-block .sh-builtin  { color: var(--mdcb-type); }
.code-block .sh-operator { color: var(--mdcb-fg); }
.code-block .sh-attr,
.code-block .sh-property,
.code-block .sh-tag,
.code-block .sh-variable { color: var(--mdcb-attr); }
.code-block .sh-interp   { color: var(--mdcb-num); font-weight: 700; }
.code-block .sh-interp-body { color: var(--mdcb-fg); }

/* Dynamic Direction Utilities (native dir="auto"; start follows resolved direction) */
/* :where() keeps specificity at 0 so component rules still win */
:where([dir="auto"]) {
  text-align: start;
}

.text-ltr {
  direction: ltr;
  text-align: left;
}

.text-rtl {
  direction: rtl;
  text-align: right;
}`;