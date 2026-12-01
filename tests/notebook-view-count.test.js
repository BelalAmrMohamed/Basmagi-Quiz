import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetchNotebookViewCount, recordNotebookView } from "../public/src/features/home/info-details.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("fetchNotebookViewCount returns null for non-UUID ids", async () => {
  assert.equal(await fetchNotebookViewCount(""), null);
  assert.equal(await fetchNotebookViewCount("local-nb-1"), null);
  assert.equal(await fetchNotebookViewCount(null), null);
});

test("recordNotebookView is a safe no-op for non-UUID ids", () => {
  assert.doesNotThrow(() => recordNotebookView(""));
  assert.doesNotThrow(() => recordNotebookView("local-nb-1"));
  assert.doesNotThrow(() => recordNotebookView(null));
});

test("notebook-actions.js includes المشاهدات row for platform notebooks", () => {
  const src = fs.readFileSync(path.join(ROOT, "public/src/features/home/notebook-actions.js"), "utf8");
  assert.match(src, /label:\s*"المشاهدات"[\s\S]*?fetchNotebookViewCount\(info\.id\)/);
  assert.match(src, /platform\s*\?\s*\[\{\s*label:\s*"المشاهدات"/);
});
