import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSortPreference,
  defaultDirectionForField,
  sortCategoryEntries,
} from "../public/src/features/home/category-sort.js";

const entries = [
  { kind: "folder", item: { name: "محاضرة 10", created_at: "2026-01-01T10:00:00Z", updated_at: "2026-01-05T10:00:00Z" } },
  { kind: "folder", item: { name: "محاضرة 2", created_at: "2026-01-03T10:00:00Z", updated_at: "2026-01-02T10:00:00Z" } },
  { kind: "quiz", item: { title: "Quiz B", createdAt: "2026-02-01T10:00:00Z", syncedAt: "2026-02-10T10:00:00Z" } },
  { kind: "lesson", item: { title: "Lesson A", createdAt: "2026-02-05T10:00:00Z", updatedAt: "2026-02-06T10:00:00Z" } },
  { kind: "notebook", item: { title: "Notebook C", createdAt: "2026-02-03T10:00:00Z", updatedAt: "2026-02-20T10:00:00Z" } },
  { kind: "youtube", item: { title: "Video D", createdAt: "2026-02-02T10:00:00Z" } },
];

const names = (list) => list.map((e) => e.item.name || e.item.title);

test("normalizeSortPreference handles valid and invalid inputs", () => {
  assert.deepEqual(normalizeSortPreference(null, null), { sortBy: null, sortDir: null });
  assert.deepEqual(normalizeSortPreference("bogus", "asc"), { sortBy: null, sortDir: null });
  assert.deepEqual(normalizeSortPreference("name", "invalid"), { sortBy: "name", sortDir: "asc" });
  assert.deepEqual(normalizeSortPreference("created_at", undefined), { sortBy: "created_at", sortDir: "desc" });
  assert.deepEqual(normalizeSortPreference("updated_at", "asc"), { sortBy: "updated_at", sortDir: "asc" });
});

test("defaultDirectionForField uses desc for dates and asc for name/type", () => {
  assert.equal(defaultDirectionForField("name"), "asc");
  assert.equal(defaultDirectionForField("type"), "asc");
  assert.equal(defaultDirectionForField("created_at"), "desc");
  assert.equal(defaultDirectionForField("updated_at"), "desc");
});

test("unset sortBy preserves original order without mutating input", () => {
  const result = sortCategoryEntries(entries, null, null);
  assert.notEqual(result, entries);
  assert.deepEqual(names(result), names(entries));
});

test("sort by name asc pins folders at top and uses numeric collation", () => {
  const result = sortCategoryEntries(entries, "name", "asc");
  assert.deepEqual(names(result), [
    "محاضرة 2",
    "محاضرة 10",
    "Lesson A",
    "Notebook C",
    "Quiz B",
    "Video D",
  ]);
});

test("sort by name desc pins folders at top and reverses both groups", () => {
  const result = sortCategoryEntries(entries, "name", "desc");
  assert.deepEqual(names(result), [
    "محاضرة 10",
    "محاضرة 2",
    "Video D",
    "Quiz B",
    "Notebook C",
    "Lesson A",
  ]);
});

test("sort by created_at desc puts newest folders first and newest items first", () => {
  const result = sortCategoryEntries(entries, "created_at", "desc");
  assert.deepEqual(names(result), [
    "محاضرة 2",
    "محاضرة 10",
    "Lesson A",
    "Notebook C",
    "Video D",
    "Quiz B",
  ]);
});

test("sort by created_at asc puts oldest folders first and oldest items first", () => {
  const result = sortCategoryEntries(entries, "created_at", "asc");
  assert.deepEqual(names(result), [
    "محاضرة 10",
    "محاضرة 2",
    "Quiz B",
    "Video D",
    "Notebook C",
    "Lesson A",
  ]);
});

test("sort by updated_at desc falls back to syncedAt then createdAt", () => {
  const result = sortCategoryEntries(entries, "updated_at", "desc");
  assert.deepEqual(names(result), [
    "محاضرة 10",
    "محاضرة 2",
    "Notebook C",
    "Quiz B",
    "Lesson A",
    "Video D",
  ]);
});

test("sort by type asc orders folder -> quiz -> lesson -> notebook -> youtube", () => {
  const result = sortCategoryEntries(entries, "type", "asc");
  assert.deepEqual(names(result), [
    "محاضرة 2",
    "محاضرة 10",
    "Quiz B",
    "Lesson A",
    "Notebook C",
    "Video D",
  ]);
});

test("sort by type desc reverses type order including folders", () => {
  const result = sortCategoryEntries(entries, "type", "desc");
  assert.deepEqual(names(result), [
    "Video D",
    "Notebook C",
    "Lesson A",
    "Quiz B",
    "محاضرة 2",
    "محاضرة 10",
  ]);
});

test("missing timestamps sink to the end in both asc and desc", () => {
  const withMissing = [
    { kind: "quiz", item: { title: "NoDate" } },
    { kind: "quiz", item: { title: "Older", createdAt: "2026-01-01T00:00:00Z" } },
    { kind: "quiz", item: { title: "Newer", createdAt: "2026-06-01T00:00:00Z" } },
  ];
  assert.deepEqual(names(sortCategoryEntries(withMissing, "created_at", "desc")), ["Newer", "Older", "NoDate"]);
  assert.deepEqual(names(sortCategoryEntries(withMissing, "created_at", "asc")), ["Older", "Newer", "NoDate"]);
});

test("supports /my-content local item shape (item.meta.*)", () => {
  const local = [
    { kind: "folder", item: { meta: { title: "B Folder", createdAt: "2026-01-01T00:00:00Z" } } },
    { kind: "folder", item: { meta: { title: "A Folder", createdAt: "2026-01-05T00:00:00Z" } } },
    { kind: "quiz", item: { meta: { title: "Quiz 10", createdAt: "2026-02-01T00:00:00Z", updatedAt: "2026-02-02T00:00:00Z" } } },
    { kind: "lesson", item: { meta: { title: "Lesson 2", createdAt: "2026-02-03T00:00:00Z", updatedAt: "2026-02-09T00:00:00Z" } } },
  ];
  const localNames = (list) => list.map((e) => e.item.meta.title);
  assert.deepEqual(localNames(sortCategoryEntries(local, "name", "asc")), ["A Folder", "B Folder", "Lesson 2", "Quiz 10"]);
  assert.deepEqual(localNames(sortCategoryEntries(local, "updated_at", "desc")), ["A Folder", "B Folder", "Lesson 2", "Quiz 10"]);
  assert.deepEqual(localNames(sortCategoryEntries(local, "created_at", "asc")), ["B Folder", "A Folder", "Quiz 10", "Lesson 2"]);
});
