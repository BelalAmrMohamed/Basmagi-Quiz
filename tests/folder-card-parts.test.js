import test from "node:test";
import assert from "node:assert/strict";

// A tiny DOM, just enough for the builders (no jsdom in this repo).
class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attrs = {}; this.className = ""; this.textContent = ""; this.innerHTML = ""; }
  append(...n) { this.children.push(...n); }
  setAttribute(k, v) { this.attrs[k] = v; if (k === "class") this.className = v; }
}
globalThis.document = { createElement: (t) => new Node_(t), createElementNS: (_ns, t) => new Node_(t) };

const { createPocket, createFiles, createChips, createFront, KIND_ICON_SVG } = await import("../public/src/features/home/folder-card-parts.js");
const { FILE_KINDS, contentChips } = await import("../public/src/features/home/folder-card-model.js");

test("every kind has an icon", () => {
  for (const k of FILE_KINDS) assert.match(KIND_ICON_SVG[k], /^<svg /);
});

test("files are decorative and appended back-most first, so the front-most (depth 0) paints last", () => {
  const files = createFiles(["quiz", "lesson", "notebook"]);
  assert.equal(files.attrs["aria-hidden"], "true");
  assert.deepEqual(files.children.map((f) => f.dataset.depth), ["2", "1", "0"]);
  assert.deepEqual(files.children.map((f) => f.dataset.kind), ["notebook", "lesson", "quiz"]);
  assert.equal(files.children[2].children.at(-1).innerHTML, KIND_ICON_SVG.quiz);
});

test("an empty folder draws no files, but still a (decorative) pocket", () => {
  assert.equal(createFiles([]).children.length, 0);
  assert.equal(createPocket().attrs["aria-hidden"], "true");
});

test("chips: decorative, one per kind, number as text", () => {
  const chips = createChips(contentChips({ quizCount: 3, videoCount: 120 }));
  assert.equal(chips.attrs["aria-hidden"], "true");
  assert.deepEqual(chips.children.map((c) => c.dataset.kind), ["quiz", "youtube"]);
  assert.deepEqual(chips.children.map((c) => c.children.at(-1).textContent), ["3", "99+"]);
});

test("front: the glass holds the rim and a content slot", () => {
  const { front, content } = createFront();
  assert.equal(front.className, "fc-front");
  assert.equal(content.className, "fc-content");
  assert.equal(front.children[0].attrs["aria-hidden"], "true");
  assert.equal(front.children[1], content);
});
