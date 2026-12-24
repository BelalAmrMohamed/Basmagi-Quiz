import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { lintQuizQuestions } from "../public/src/components/ai-agent/core/quiz-lint.js";
import { formatItemOutline, formatItemText } from "../public/src/components/ai-agent/ai-agent-readonly-tools.js";
import { trimContext } from "../public/src/components/ai-agent/core/context-trim.js";
import { applyDraftPatch } from "../public/src/components/ai-agent/core/item-patch-engine.js";
import { TOOLS_BY_NAME } from "../api/ai-agent/chat.js";
import { QUESTION_ITEM_SCHEMA, LESSON_BLOCK_SCHEMA, LESSON_SECTION_SCHEMA } from "../api/ai-agent/_schemas.js";

test("lintQuizQuestions detects duplicate questions, duplicate options, missing media, and option-length skew", () => {
  const questions = [
    { q: "What is the time complexity of binary search?", options: ["O(1)", "O(log n)", "O(n)", "O(n^2)"], correct: [1], explanation: "Halves search space." },
    { q: "What is the time complexity of binary search?", options: ["O(1)", "O(log n)", "O(n)", "O(n^2)"], correct: [1] },
    { q: "Based on the histogram shown in the exam, find the mode.", options: ["10", "10", "20", "30"], correct: [2] },
    { q: "Why does caching improve read throughput?", options: ["Short A", "Short B", "Short C", "It keeps frequently accessed data in fast memory closer to the consumer, avoiding repeated slow trips."], correct: [3] },
  ];
  const { issues, summary } = lintQuizQuestions(questions);
  assert.ok(issues.some((i) => i.type === "duplicate_question" && i.questions[0] === 1 && i.questions[1] === 2));
  assert.ok(issues.some((i) => i.type === "missing_media" && i.questions[0] === 3));
  assert.ok(issues.some((i) => i.type === "duplicate_option" && i.questions[0] === 3));
  assert.ok(issues.some((i) => i.type === "option_length_skew" && i.questions[0] === 4));
  assert.match(summary, /Lint \(4 issues\)/);
});

test("lintQuizQuestions ignores embedded media and clean quizzes", () => {
  const questions = [
    { q: "Look at the diagram below:\n![diag](https://example.com/d.png)", options: ["Yes", "No"], correct: [0] },
    { q: "Capital of Egypt is {{Cairo|القاهرة}}.", questionKind: "complete" },
  ];
  const { issues, summary } = lintQuizQuestions(questions);
  assert.equal(issues.length, 0);
  assert.equal(summary, "");
});

test("formatItemOutline produces compact 1-line entries and supports range slicing", () => {
  const item = {
    kind: "quiz",
    title: "Big Exam",
    payload: {
      questions: Array.from({ length: 50 }, (_, i) => ({
        q: `Question number ${i + 1} about algorithms and data structures?`,
        options: ["A", "B", "C", "D"],
        correct: [i % 4],
        explanation: i % 2 === 0 ? "Because..." : "",
      })),
    },
  };
  const outline = formatItemOutline(item);
  assert.match(outline, /^Total: 50 questions\./);
  assert.match(outline, /1\. \[MCQ\] Question number 1/);
  assert.match(outline, /ans: \[0\] \| exp: yes/);
  assert.match(outline, /50\. \[MCQ\] Question number 50/);
  assert.ok(outline.length < 6000, `outline too long: ${outline.length}`);

  const sliced = formatItemOutline(item, { start: 10, end: 12 });
  assert.match(sliced, /Showing questions 10-12 of 50:/);
  assert.match(sliced, /10\. \[MCQ\]/);
  assert.match(sliced, /12\. \[MCQ\]/);
  assert.doesNotMatch(sliced, /\n9\. \[MCQ\]/);

  const text = formatItemText(item, { start: 1, end: 2 });
  assert.match(text, /Questions 1-2 of 50:/);
  assert.match(text, /\[0\] A/);
});

test("trimContext never trims get_authoring_guide results", () => {
  const guideText = "RULE: ".repeat(300); // > 600 chars
  const msgs = [
    { role: "user", content: "ctx" },
    { role: "assistant", content: "", toolCalls: [{ id: "g1", name: "get_authoring_guide", input: { topic: "quiz" } }] },
    { role: "tool", toolCallId: "g1", toolName: "get_authoring_guide", content: guideText },
    { role: "user", content: "current turn" },
  ];
  const out = trimContext(msgs);
  assert.equal(out[2].content, guideText);
});

test("applyDraftPatch supports batched set_questions updates", () => {
  const quiz = {
    meta: { title: "Test" },
    questions: [
      { q: "Q1", options: ["a", "b"], correct: [0] },
      { q: "Q2", options: ["a", "b"], correct: [1] },
      { q: "Q3", options: ["a", "b"], correct: [0] },
    ],
  };
  const res = applyDraftPatch("quiz", quiz, {
    ops: [{
      op: "set_questions",
      updates: [
        { at: 1, question: { q: "Q1 updated", options: ["x", "y"], correct: [1] } },
        { at: 3, question: { q: "Q3 updated", options: ["m", "n"], correct: [0] } },
      ],
    }],
  });
  assert.equal(res.error, undefined);
  assert.equal(res.data.questions[0].q, "Q1 updated");
  assert.equal(res.data.questions[1].q, "Q2");
  assert.equal(res.data.questions[2].q, "Q3 updated");
  assert.deepEqual(res.applied, ["set_questions ×2 (1,3)"]);

  const bad = applyDraftPatch("quiz", quiz, {
    ops: [{ op: "set_questions", updates: [{ at: 99, question: { q: "nope" } }] }],
  });
  assert.ok(bad.error);
});

test("edit_item patch op schemas are strictly typed", () => {
  const opProps = TOOLS_BY_NAME.edit_item.input_schema.properties.patch.properties.ops.items.properties;
  assert.equal(opProps.question, QUESTION_ITEM_SCHEMA);
  assert.equal(opProps.block, LESSON_BLOCK_SCHEMA);
  assert.equal(opProps.sectionItem, LESSON_SECTION_SCHEMA);
  assert.ok(opProps.cell.properties?.source);
  assert.equal(opProps.updates.items.properties.question, QUESTION_ITEM_SCHEMA);
});
