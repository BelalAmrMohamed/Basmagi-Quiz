import test from "node:test";
import assert from "node:assert/strict";
import {
  pruneToolResults, truncateStoredResult, STORED_RESULT_NOTE, STORED_RESULT_LIMIT, STORED_RESULT_KEEP, PRUNABLE_TOOL_RESULTS,
} from "../public/src/components/ai-agent/core/stored-results.js";
import { isQuizDataResult } from "../public/src/components/ai-agent/core/model-context.js";
import { toPersistedMessages } from "../public/src/components/ai-agent/core/chat-messages.js";

const bigQuiz = () => `Quiz data — "Midterm" (id: EX1):\n${JSON.stringify({ questions: Array.from({ length: 200 }, (_, i) => ({ q: `سؤال رقم ${i}`, options: ["أ", "ب", "ج", "د"], correct: 1 })) })}`;

test("a big result keeps its header, the first characters and a note", () => {
  const text = bigQuiz();
  const out = truncateStoredResult(text);
  assert.ok(out.startsWith('Quiz data — "Midterm" (id: EX1):\n{"questions"'));
  assert.ok(out.endsWith(STORED_RESULT_NOTE));
  assert.ok(out.length < STORED_RESULT_KEEP + 400);
  assert.ok(out.length < text.length / 5);
  assert.ok(isQuizDataResult(out)); // the reload UI still recognises it
});

test("short results, non-strings and already-shortened results are returned as they are", () => {
  assert.equal(truncateStoredResult("short"), "short");
  assert.equal(truncateStoredResult(undefined), undefined);
  const once = truncateStoredResult(bigQuiz());
  assert.equal(truncateStoredResult(once, { limit: 10 }), once);
  const edge = "x".repeat(STORED_RESULT_LIMIT);
  assert.equal(truncateStoredResult(edge), edge);
});

test("a result without a header line is cut from the start", () => {
  const out = truncateStoredResult("y".repeat(5000));
  assert.equal(out, "y".repeat(STORED_RESULT_KEEP) + "\n" + STORED_RESULT_NOTE);
});

test("only the listed tools are shortened; the input is not mutated", () => {
  const big = bigQuiz();
  const msgs = [
    { role: "tool", toolName: "fetch_attached_quiz", toolCallId: "1", content: big },
    { role: "tool", toolName: "search_attached_content", toolCallId: "2", content: "Search results for \"x\" in 3 items:\n" + "l\n".repeat(3000) },
    { role: "tool", toolName: "parse_item_info", toolCallId: "3", content: "z".repeat(4000) },
    { type: "tool-result", toolName: "fetch_attached_lesson", content: "w".repeat(4000) },
    { role: "tool", toolName: "create_quiz", toolCallId: "4", content: "q".repeat(9000) },
    { role: "user", content: "u".repeat(9000) },
  ];
  const before = JSON.stringify(msgs);
  const out = pruneToolResults(msgs);
  assert.equal(JSON.stringify(msgs), before);
  for (const i of [0, 1, 2, 3]) assert.ok(out[i].content.endsWith(STORED_RESULT_NOTE), `message ${i}`);
  assert.equal(out[4], msgs[4]);
  assert.equal(out[5], msgs[5]);
  assert.deepEqual(PRUNABLE_TOOL_RESULTS.slice().sort(), ["fetch_attached_lesson", "fetch_attached_quiz", "parse_item_info", "search_attached_content"]);
  assert.deepEqual(pruneToolResults(undefined), []);
});

test("saving prunes the persisted copy only: the live history keeps the full result, other fields survive", () => {
  const big = bigQuiz();
  const history = [
    { role: "user", content: "اقرأ الامتحان" },
    { role: "assistant", content: "", toolCalls: [{ id: "1", name: "fetch_attached_quiz", input: {} }] },
    { role: "tool", toolName: "fetch_attached_quiz", toolCallId: "1", content: big },
  ];
  const saved = pruneToolResults(toPersistedMessages(history));
  assert.equal(history[2].content, big);
  assert.equal(saved[2].toolCallId, "1");
  assert.equal(saved[2].toolName, "fetch_attached_quiz");
  assert.ok(saved[2].content.length < 1500);
  const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
  const full = bytes(toPersistedMessages(history));
  const pruned = bytes(saved);
  console.log(`# saved-chat size sample: ${full} B -> ${pruned} B (${Math.round((1 - pruned / full) * 100)}% smaller)`);
  assert.ok(pruned < full / 4);
});
