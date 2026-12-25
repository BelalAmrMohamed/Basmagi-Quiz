import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import * as memory from "../public/src/components/ai-agent/core/learner-memory.js";
import { formatSessionContext } from "../public/src/components/ai-agent/core/model-context.js";
import { buildQuizHistory } from "../public/src/components/ai-agent/core/quiz-history.js";
import { recordMistakes, listMistakes, MAX_MISTAKES } from "../public/src/shared/quiz-mistakes.js";
import { TOOLS_BY_NAME } from "../api/ai-agent/chat.js";

const fakeStorage = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};
globalThis.localStorage = fakeStorage();

test("memory dedupes, caps (notes go first) and can be disabled", () => {
  memory.clearMemories();
  const goal = memory.saveMemory({ kind: "goal", text: "pass math" }, 1);
  assert.equal(memory.saveMemory({ kind: "goal", text: "pass math" }, 2).id, goal.id);
  for (let i = 0; i < 45; i++) memory.saveMemory({ kind: "note", text: `n${i}` }, 10 + i);
  assert.equal(memory.listMemories().length, memory.MEMORY_MAX_ENTRIES);
  assert.ok(memory.listMemories().some((e) => e.id === goal.id));
  memory.setMemoryEnabled(false);
  assert.equal(memory.formatLearnerProfile(), "");
  memory.setMemoryEnabled(true);
});

test("profile reaches session context and old exams are skipped", () => {
  memory.clearMemories();
  memory.saveMemory({ kind: "exam", text: "physics", date: "2030-01-10" });
  memory.saveMemory({ kind: "exam", text: "old one", date: "2000-01-01" });
  const text = formatSessionContext({ learnerProfile: memory.formatLearnerProfile() });
  assert.match(text, /physics \(2030-01-10\)/);
  assert.doesNotMatch(text, /old one/);
});

test("the memory tool can be undone", () => {
  memory.clearMemories();
  let undo;
  memory.handleMemoryToolCall({ name: "save_memory", input: { kind: "note", text: "x" } }, { registerUndo: (u) => { undo = u; } });
  undo.run();
  assert.equal(memory.listMemories().length, 0);
});

test("history aggregates, finds weak quizzes and filters mistakes", () => {
  const attempts = [
    { examId: "a", title: "Algebra", date: "2026-01-02", score: 5, total: 10, percentage: 50 },
    { examId: "a", title: "Algebra", date: "2026-01-01", score: 3, total: 10, percentage: 30 },
  ];
  const text = buildQuizHistory({ attempts, mistakes: [{ title: "Algebra", q: "solve x" }, { title: "Bio", q: "cell" }] }, { query: "alg" });
  assert.match(text, /average 40%/);
  assert.match(text, /solve x/);
  assert.doesNotMatch(text, /cell/);
  assert.match(buildQuizHistory({}), /No quiz attempts/);
});

test("mistake log is capped, newest first", () => {
  const storage = fakeStorage();
  recordMistakes({ examId: "a", questions: Array.from({ length: 250 }, (_, i) => `q${i}`) }, { storage });
  recordMistakes({ examId: "b", questions: ["new"] }, { storage });
  assert.equal(listMistakes(storage).length, MAX_MISTAKES);
  assert.equal(listMistakes(storage)[0].q, "new");
});

test("new tools are known to the server", () => {
  for (const name of ["save_memory", "delete_memory", "get_quiz_history"]) assert.ok(TOOLS_BY_NAME[name], name);
});
