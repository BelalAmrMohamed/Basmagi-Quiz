import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { paginateResult, extractSearchPieces, findSnippets, PART_SIZE } from "../public/src/components/ai-agent/ai-agent-attachment-tools.js";

test("short results are untouched, long ones are served in numbered parts", () => {
  assert.equal(paginateResult("short"), "short");
  const big = "x".repeat(PART_SIZE * 2 + 10);
  const p1 = paginateResult(big);
  assert.match(p1, /الجزء 1 من 3/);
  assert.match(p1, /part=2/);
  assert.match(paginateResult(big, 3), /الجزء الأخير/);
  assert.match(paginateResult(big, 99), /الجزء 3 من 3/); // clamped
  assert.match(paginateResult(big, "abc"), /الجزء 1 من 3/);
});

test("notebook cells and lesson sections become searchable pieces", () => {
  const nb = { content: { cells: [{ n: 1, type: "markdown", source: "Cropping an image" }, { n: 2, type: "code", source: "I2 = imcrop(I, rect);" }] } };
  const pieces = extractSearchPieces(nb);
  assert.deepEqual(pieces.map((p) => p.where), ["خلية 1 (نص)", "خلية 2 (كود)"]);
  const lesson = { content: { sections: [{ title: "Intro", blocks: [{ type: "markdown", body: "histogram basics" }, { type: "question", prompt: "What is a histogram?", options: ["a", "b"] }] }] } };
  assert.equal(extractSearchPieces(lesson).length, 3);
});

test("findSnippets matches ANY term case-insensitively and counts every matching piece", () => {
  const pieces = [{ where: "خلية 1", text: "Cropping an image" }, { where: "خلية 2", text: "nothing" }, { where: "خلية 3", text: "imcrop(I, r)" }];
  const { total, snippets } = findSnippets(pieces, ["crop", "imcrop"]);
  assert.equal(total, 2);
  assert.equal(snippets.length, 2);
  assert.match(snippets[0], /خلية 1/);
  assert.equal(findSnippets(pieces, ["zzz"]).total, 0);
});
