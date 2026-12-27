import test from "node:test";
import assert from "node:assert/strict";
import { buildLocalNotebookEntry, applyCellsToLocalNotebook, undoLocalApply, diffCells } from "../public/src/features/home/local-notebook.js";
import { prepareNotebook } from "../public/src/features/notebook/notebook-data.js";

const rec = { runtime: "matlab", language: "en", content: { cells: [{ type: "code", source: "x = 1" }] } };
const open = (e) => prepareNotebook({ id: e.id, title: e.meta.title, runtime: e.notebook.runtime, content: e.notebook.content });

test("an entry built from raw agent cells opens", () => {
  assert.equal(open(buildLocalNotebookEntry({ rec, title: "T" })).ok, true);
});

test("apply edits saves cells and keeps language and assets", () => {
  const entry = buildLocalNotebookEntry({ rec, title: "T" });
  entry.notebook.content.assets = [{ path: "a.png", mime: "image/png", size: 1, sha256: "a".repeat(64), url: "https://x.supabase.co/storage/v1/object/public/notebook-assets/a.png" }];
  const item = applyCellsToLocalNotebook([entry], entry.id, [{ type: "code", source: "x = 2" }]);
  assert.equal(item.notebook.content.cells[0].source, "x = 2");
  assert.equal(item.notebook.content.language, "en");
  assert.equal(item.notebook.content.assets.length, 1);
  assert.throws(() => applyCellsToLocalNotebook([], entry.id, []), /not-found/);
});

test("the last apply can be undone once", () => {
  const entry = buildLocalNotebookEntry({ rec, title: "T" });
  applyCellsToLocalNotebook([entry], entry.id, [{ type: "code", source: "x = 2" }]);
  assert.equal(undoLocalApply([entry], entry.id).notebook.content.cells[0].source, "x = 1");
  assert.throws(() => undoLocalApply([entry], entry.id), /not-found/);
});

test("diffCells counts edited and removed cells", () => {
  const c = (source) => ({ type: "code", source });
  assert.deepEqual(diffCells([c("a"), c("b"), c("c")], [c("a"), c("x")]), { changed: [2], removed: 1 });
});
