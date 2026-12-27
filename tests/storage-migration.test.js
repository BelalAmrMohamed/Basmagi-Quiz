import test from "node:test";
import assert from "node:assert/strict";
import { migrateKey } from "../public/src/shared/library-key.js";

const fake = (init) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};

test("moves the old key", () => {
  const s = fake({ old: "[1]" });
  migrateKey(s, "old", "new");
  assert.equal(s.getItem("new"), "[1]");
  assert.equal(s.getItem("old"), null);
});

test("adds rows an old tab saved after the move", () => {
  const s = fake({ old: '[{"id":"b"}]', new: '[{"id":"a"}]' });
  migrateKey(s, "old", "new");
  assert.deepEqual(JSON.parse(s.getItem("new")).map((r) => r.id), ["a", "b"]);
});

test("keeps the old value when the write fails", () => {
  const s = fake({ old: "[1]" });
  const set = s.setItem;
  s.setItem = (k, v) => { if (k === "new") throw new Error("full"); set(k, v); };
  migrateKey(s, "old", "new");
  assert.equal(s.getItem("old"), "[1]");
});
