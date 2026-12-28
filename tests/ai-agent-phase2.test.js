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

test("memory groups facts by topic, caps topics and can be disabled", () => {
  memory.clearMemories();
  const first = memory.rememberFact({ topic: "Math", fact: "wants to pass" }, 1);
  assert.equal(memory.rememberFact({ topic: "math", fact: "wants to pass" }, 2).id, first.id);
  assert.deepEqual(memory.rememberFact({ topic: "Math", fact: "wants an A", replaces: "wants to pass" }, 3).details, ["wants an A"]);
  for (let i = 0; i < 30; i++) memory.rememberFact({ topic: `t${i}`, fact: "x" }, 10 + i);
  assert.equal(memory.listTopics().length, memory.MEMORY_MAX_TOPICS);
  memory.setMemoryEnabled(false);
  assert.equal(memory.formatLearnerProfile(), "");
  memory.setMemoryEnabled(true);
});

test("old flat entries are migrated into topics, and the profile reaches session context", () => {
  localStorage.removeItem(memory.MEMORY_KEY);
  localStorage.setItem("ai_agent_memory_v1", JSON.stringify({ entries: [{ id: "a", kind: "exam", text: "physics", date: "2030-01-10", updatedAt: 5 }] }));
  assert.equal(memory.listTopics().length, 1);
  assert.match(formatSessionContext({ learnerProfile: memory.formatLearnerProfile() }), /physics \(2030-01-10\)/);
  memory.clearMemories();
  assert.equal(localStorage.getItem("ai_agent_memory_v1"), null);
});

test("the memory tool saves, forgets one line and can be undone", () => {
  memory.clearMemories();
  let undo;
  const call = (name, input) => memory.handleMemoryToolCall({ name, input }, { registerUndo: (u) => { undo = u; } });
  call("save_memory", { topic: "Bio", fact: "weak in cells" });
  call("save_memory", { topic: "Bio", fact: "likes diagrams" });
  call("delete_memory", { id: memory.listTopics()[0].id, fact: "likes diagrams" });
  assert.deepEqual(memory.listTopics()[0].details, ["weak in cells"]);
  assert.equal(memory.listTopics()[0].summary, "weak in cells");
  undo.run();
  assert.equal(memory.listTopics()[0].details.length, 2);
});

test("a free-text instruction edits only the open topic", async () => {
  memory.clearMemories();
  const a = memory.rememberFact({ topic: "A", fact: "one" });
  const b = memory.rememberFact({ topic: "B", fact: "two" });
  const ask = async () => `\`\`\`json\n${JSON.stringify({ save: [{ id: a.id, title: "A", summary: "s", details: ["new"] }], delete: [b.id] })}\n\`\`\``;
  assert.equal(await memory.editMemoryWithInstruction("change it", ask, { topicId: a.id }), true);
  assert.deepEqual(memory.getTopic(a.id).details, ["new"]);
  assert.ok(memory.getTopic(b.id), "another topic is out of reach");
  assert.equal(await memory.editMemoryWithInstruction("x", async () => null), false);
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
