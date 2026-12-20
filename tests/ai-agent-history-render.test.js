import test from "node:test";
import assert from "node:assert/strict";
import { buildHistoryRenderPlan, findToolInput } from "../public/src/components/ai-agent/core/history-render.js";

const call = (id, name, input) => ({ id, name, input });
const turn = () => [
  { role: "user", content: "اشرح" },
  { role: "assistant", content: "", thinking: "step one", thinkingMs: 1000, toolCalls: [call("c1", "fetch_attached_quiz", { id: "EX1" })] },
  { role: "tool", toolName: "fetch_attached_quiz", toolCallId: "c1", content: "Quiz data — x" },
  { role: "assistant", content: "", thinking: "step two", thinkingMs: 2500, toolCalls: [call("c2", "search_library", { query: "q" })] },
  { role: "tool", toolName: "search_library", toolCallId: "c2", content: "results" },
  { role: "assistant", content: "هذا هو الشرح", thinking: "step three", thinkingMs: 500 },
];

test("one thinking block per turn, on the first thinking step, with all parts and the summed duration", () => {
  const plan = buildHistoryRenderPlan(turn());
  const withThinking = plan.filter((e) => e.thinking);
  assert.equal(withThinking.length, 1);
  assert.equal(withThinking[0].index, 1);
  assert.equal(withThinking[0].kind, "tool-call");
  assert.deepEqual(withThinking[0].thinking.parts, ["step one", "step two", "step three"]);
  assert.equal(withThinking[0].thinking.durationMs, 4000);
  assert.equal(withThinking[0].thinking.directionText, "هذا هو الشرح"); // follows the answer
});

test("entry kinds: tool results, tool-call steps, bubbles; only a user bubble flushes result cards", () => {
  const plan = buildHistoryRenderPlan(turn());
  assert.deepEqual(plan.map((e) => e.kind), ["message", "tool-call", "tool", "tool-call", "tool", "message"]);
  assert.equal(plan[0].flushCardsFirst, true);
  assert.equal(plan[5].flushCardsFirst, false);
  assert.equal(plan[0].thinking, null);
});

test("a tool result finds its input in the assistant message that made the call", () => {
  const plan = buildHistoryRenderPlan(turn());
  assert.deepEqual(plan[2].toolInput, { id: "EX1" });
  assert.deepEqual(plan[4].toolInput, { query: "q" });
  const own = [{ role: "tool", toolName: "x", toolCallId: "1", content: "r", input: { a: 1 } }];
  assert.deepEqual(findToolInput(own, 0), { a: 1 });
  const byName = [{ role: "assistant", toolCalls: [call("zz", "x", { b: 2 })], content: "" }, { role: "tool", toolName: "x", content: "r", input: {} }];
  assert.deepEqual(findToolInput(byName, 1), { b: 2 });
  assert.deepEqual(findToolInput([{ role: "tool", toolName: "x", content: "r" }], 0), {});
});

test("two turns get two blocks; a turn without thinking gets none; hidden prompts do not split a turn", () => {
  const history = [
    ...turn(),
    { role: "user", content: "again" },
    { role: "assistant", content: "plain" },
    { role: "user", content: "third" },
    { role: "assistant", content: "…", thinking: "t3" },
    { role: "user", content: "Continue.", hidden: true },
    { role: "assistant", content: "more", thinking: "t4" },
  ];
  const blocks = buildHistoryRenderPlan(history).filter((e) => e.thinking);
  assert.deepEqual(blocks.map((e) => e.index), [1, 9]); // turn 1, and turn 3 (its hidden continuation joins it)
  assert.deepEqual(blocks[1].thinking.parts, ["t3", "t4"]);
});

test("legacy tool-result messages are tool entries; empty or missing history is an empty plan", () => {
  const plan = buildHistoryRenderPlan([{ role: "user", content: "x" }, { type: "tool-result", toolName: "t", content: "r" }]);
  assert.equal(plan[1].kind, "tool");
  assert.deepEqual(buildHistoryRenderPlan([]), []);
  assert.deepEqual(buildHistoryRenderPlan(undefined), []);
});

test("a branch history (assistant tool-call steps, role:tool results) plans the same way as a stored chat", () => {
  const stored = buildHistoryRenderPlan(turn());
  const branch = buildHistoryRenderPlan(turn().map((m) => ({ ...m })));
  assert.deepEqual(branch, stored);
});
