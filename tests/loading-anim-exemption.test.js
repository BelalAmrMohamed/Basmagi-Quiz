import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
