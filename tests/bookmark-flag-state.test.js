import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStorage } from "./helpers/fake-student-server.js";

globalThis.localStorage = createMemoryStorage();
globalThis.sessionStorage = createMemoryStorage();
const { installDomStub } = await import("./helpers/dom-stub.js").catch(() => ({}));
if (installDomStub) installDomStub();

const mod = await import("../public/src/shared/gameEngine.js").catch((e) => ({ error: e }));
const skip = mod.error ? `gameEngine not importable here: ${mod.error.message}` : false;
const KEY = "quiz_user_profile";

test("isBookmarked / isFlagged are real booleans even when the saved profile has no bookmarks / flags objects", { skip }, () => {
  const { gameEngine } = mod;
  // An older saved profile: neither `bookmarks` nor `flags` exists.
  localStorage.setItem(KEY, JSON.stringify({ totalPoints: 2163, history: [] }));
  assert.strictEqual(gameEngine.isBookmarked("ex1", 0), false);
  assert.strictEqual(gameEngine.isFlagged("ex1", 0), false);
  // classList.toggle(name, undefined) would flip; a boolean never does.
  for (const v of [gameEngine.isBookmarked("ex1", 0), gameEngine.isFlagged("ex1", 0)]) assert.equal(typeof v, "boolean");
});

test("a saved bookmark / flag reads back true only for its own exam and question", { skip }, () => {
  const { gameEngine } = mod;
  localStorage.setItem(KEY, JSON.stringify({
    totalPoints: 0, history: [],
    flags: { ex1_2: { timestamp: 1 } },
    bookmarks: { ex1_2: { note: "", timestamp: 1 } },
  }));
  assert.strictEqual(gameEngine.isFlagged("ex1", 2), true);
  assert.strictEqual(gameEngine.isBookmarked("ex1", 2), true);
  assert.strictEqual(gameEngine.isFlagged("ex1", 3), false, "other questions stay off");
  assert.strictEqual(gameEngine.isBookmarked("ex2", 2), false, "other exams stay off");
  // only one of the two objects present (a half-migrated profile)
  localStorage.setItem(KEY, JSON.stringify({ totalPoints: 0, history: [], flags: { ex1_2: { timestamp: 1 } } }));
  assert.strictEqual(gameEngine.isFlagged("ex1", 2), true);
  assert.strictEqual(gameEngine.isBookmarked("ex1", 2), false);
});

test("the quiz patch path passes booleans to classList.toggle (no bare isBookmarked/isFlagged)", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = (await readFile(new URL("../public/src/features/quiz/quiz.js", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
  assert.match(src, /const isBookmarked = !!gameEngine\.isBookmarked\(examId, idx\);\n\s+const isFlagged = !!gameEngine\.isFlagged\(examId, idx\);\n\s+const bookmarkBtn/);
});
