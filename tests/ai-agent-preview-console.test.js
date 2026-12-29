import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createPreviewConsole } from "../public/src/components/ai-agent/core/preview-console.js";

const dom = () => new JSDOM("<!doctype html><body></body>").window.document;

test("preview errors are listed as text, repeats are counted, and a reload clears them", () => {
  const panel = createPreviewConsole(dom(), null);
  assert.equal(panel.element.hidden, true);
  panel.add({ kind: "error", message: "<img src=x>", line: 3 });
  panel.add({ kind: "error", message: "<img src=x>", line: 3 });
  assert.equal(panel.element.hidden, false);
  assert.equal(panel.element.querySelector("img"), null);
  assert.equal(panel.element.querySelectorAll("li").length, 1);
  assert.match(panel.element.querySelector("li").textContent, /×2/);
  panel.clear();
  assert.equal(panel.element.hidden, true);
});
