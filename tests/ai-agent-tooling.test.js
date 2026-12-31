import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { CREATE_NOTEBOOK_TOOL, EDIT_ITEM_TOOL, GET_AUTHORING_GUIDE_TOOL, CREATE_QUIZ_TOOL, CREATE_LESSON_TOOL } from "../api/ai-agent/_tools.js";
import { TOOLS_BY_NAME } from "../api/ai-agent/chat.js";
import { buildGeminiContents } from "../api/ai-agent/_providerClients.js";
import { validateNotebookRecord } from "../public/src/features/home/notebook-input.js";
import { readFileSync } from "node:fs";
import { TOOL_CATALOG } from "../public/src/components/ai-agent/core/tool-catalog.js";
import { buildPracticeQuiz } from "../public/src/features/result/practice-quiz.js";
import * as pages from "../public/src/components/ai-agent/ai-agent-page-tools.js";
import { HOME_TOOL_NAMES, FILE_TOOL_NAMES, SKILL_TOOL_NAMES } from "../public/src/components/ai-agent/ai-agent-page-tools.js";
import { NOTEBOOK_AGENT_TOOLS } from "../public/src/features/notebook/notebook-agent-tools.js";
import { normalizePlanSteps } from "../public/src/components/ai-agent/core/plan.js";
import { BOT_TOOLS } from "../api/ai-agent/_botTools.js";
import { QUESTION_ITEM_SCHEMA, LESSON_BLOCK_SCHEMA, LESSON_SECTION_SCHEMA } from "../api/ai-agent/_schemas.js";
import { AUTHORING_RULES, authoringRulesText } from "../public/src/shared/ai-agent-authoring.js";
import { handleGetAuthoringGuideToolCall } from "../public/src/components/ai-agent/core/tool-registry.js";
import { ATTACHMENT_TOOLS } from "../public/src/components/ai-agent/core/turn-runner.js";
import { createItemCardResult, platformItemCardModelSummary, createGeneratedFileCardResult, toolResultForModel } from "../public/src/components/ai-agent/ai-agent-result-cards.js";
import { lintQuizQuestions } from "../public/src/components/ai-agent/core/quiz-lint.js";
import { formatItemOutline, formatItemText } from "../public/src/components/ai-agent/ai-agent-readonly-tools.js";
import { trimContext } from "../public/src/components/ai-agent/core/context-trim.js";
import { applyDraftPatch } from "../public/src/components/ai-agent/core/item-patch-engine.js";
import { resolveActiveTools, describeActivation } from "../public/src/components/ai-agent/core/tool-groups.js";
import { lintMarkdown, lintLesson } from "../public/src/components/ai-agent/core/lesson-lint.js";
import { verifyNotebook } from "../public/src/components/ai-agent/core/notebook-verify.js";
import { runAgentLoop } from "../public/src/components/ai-agent/core/agent-loop.js";
import { maybeCompact, selectCompacted, validCompaction, KEEP_USER_TURNS } from "../public/src/components/ai-agent/core/compaction.js";
import { digestSource } from "../public/src/components/ai-agent/core/digest.js";
import { paginateResult } from "../public/src/components/ai-agent/ai-agent-attachment-tools.js";
import { repairInterrupted } from "../public/src/components/ai-agent/core/resume.js";
import { recordToolStat, readToolStats } from "../public/src/components/ai-agent/core/tool-stats.js";
import { findResumable } from "../public/src/components/ai-agent/components/resume-banner.js";
import { resolvePanelOptions, createUnsupportedToolError } from "../public/src/components/ai-agent/ai-agent-panel-options.js";
import { normalizeSuggestions, HOME_PAGE_SUGGESTED_PROMPTS } from "../public/src/components/ai-agent/ai-agent-suggested-prompts.js";
import { installFakeChat, apiUrl } from "./helpers/fake-chat.js";
import { MAX_TOOL_LOOPS, TOOL_LOOP_TIME_BUDGET_MS, toolLoopPhase } from "../api/ai-agent/_botLoop.js";
import { blendPose, brainPose, calmAmount, calmRate, CALM_AFTER, ROUTINES } from "../public/src/features/home/brain-moves.js";
import { buildHistoryRenderPlan, findToolInput } from "../public/src/components/ai-agent/core/history-render.js";
import { storage } from "./helpers/dom-stub.js";
import { fingerprint, isUnchangedSince, createToolContext, prependUndoNotes } from "../public/src/components/ai-agent/core/undo.js";
import { createToolCallCard } from "../public/src/components/ai-agent/components/tool-call-card.js";
import { moveToTrash, restoreTrashBatch, hasTrashBatch } from "../public/src/features/home/user-content-trash.js";

// ── ai-agent-tools ──
{
test("ai-agent tools: CREATE_NOTEBOOK_TOOL schema is properly defined and registered", () => {
  assert.equal(CREATE_NOTEBOOK_TOOL.name, "create_notebook");
  assert.equal(CREATE_NOTEBOOK_TOOL.input_schema.type, "object");
  assert.ok(CREATE_NOTEBOOK_TOOL.input_schema.properties.title);
  assert.ok(CREATE_NOTEBOOK_TOOL.input_schema.properties.cells);
  assert.ok(CREATE_NOTEBOOK_TOOL.input_schema.required.includes("title"));
  assert.ok(CREATE_NOTEBOOK_TOOL.input_schema.required.includes("cells"));

  assert.ok(TOOLS_BY_NAME.create_notebook, "create_notebook must be present in TOOLS_BY_NAME");
});

test("ai-agent tools: EDIT_ITEM_TOOL schema supports atomic in-place edits", () => {
  assert.equal(EDIT_ITEM_TOOL.name, "edit_item");
  assert.ok(EDIT_ITEM_TOOL.input_schema.properties.targetTitle);
  assert.ok(EDIT_ITEM_TOOL.input_schema.properties.patch);
  assert.ok(EDIT_ITEM_TOOL.input_schema.required.includes("targetTitle"));

  assert.ok(TOOLS_BY_NAME.edit_item, "edit_item must be present in TOOLS_BY_NAME");
});

test("ai-agent tools: GET_AUTHORING_GUIDE_TOOL provides schema instructions", () => {
  assert.equal(GET_AUTHORING_GUIDE_TOOL.name, "get_authoring_guide");
  assert.ok(TOOLS_BY_NAME.get_authoring_guide, "get_authoring_guide must be present in TOOLS_BY_NAME");
});

test("ai-agent tools: Creation tools do not demand unnecessary user confirmation in descriptions", () => {
  const toolsToCheck = [CREATE_QUIZ_TOOL, CREATE_LESSON_TOOL, CREATE_NOTEBOOK_TOOL];
  for (const tool of toolsToCheck) {
    const desc = tool.description || "";
    assert.doesNotMatch(
      desc,
      /Only call this when the user has explicitly confirmed|answer Yes\/No/i,
      `Tool ${tool.name} description should not enforce confirmation gate`
    );
  }
});

test("ai-agent tools: Notebook validation handles valid MATLAB and C++ notebooks cleanly", () => {
  const cppNotebook = {
    title: "C++ Functions and Loops",
    runtime: "cpp",
    cells: [
      { type: "markdown", source: "# C++ Functions\nExplanation of pass-by-reference." },
      { type: "code", source: "#include <iostream>\nusing namespace std;\nint main() { cout << \"Hi\"; return 0; }" },
      {
        type: "code",
        source: "// Challenge: Add two numbers from stdin\n#include <iostream>\nusing namespace std;\nint main() { int a, b; if (cin >> a >> b) cout << a + b; return 0; }",
        challenge: {
          testStdin: "5 7",
          expectedOutput: "12",
          hint: "Use cin to read inputs",
        },
      },
    ],
  };

  const validation = validateNotebookRecord(cppNotebook);
  assert.equal(validation.errors.length, 0, `Validation errors: ${validation.errors.join("; ")}`);
});

test("ai-agent tools: buildGeminiContents normalizes tool results to role: user with functionResponse and NO role: function", () => {
  const messages = [
    { role: "user", content: "inspect this item" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "call_1", name: "parse_item_info", input: { id: "item_123" } },
        { id: "call_2", name: "get_authoring_guide", input: { kind: "quiz" } },
      ],
    },
    {
      role: "tool",
      toolCallId: "call_1",
      toolName: "parse_item_info",
      content: '{"title":"Math"}',
    },
    {
      role: "tool",
      toolCallId: "call_2",
      toolName: "get_authoring_guide",
      content: "guide details",
    },
  ];

  const contents = buildGeminiContents(messages);

  // Gemini strictly allows only role: "user" or "model"
  for (const c of contents) {
    assert.ok(
      c.role === "user" || c.role === "model",
      `Role "${c.role}" is invalid for Gemini API; must be "user" or "model"`
    );
  }

  // Turn 0: user message
  assert.equal(contents[0].role, "user");
  assert.equal(contents[0].parts[0].text, "inspect this item");

  // Turn 1: model toolCalls must contain thought_signature to prevent 400 errors
  assert.equal(contents[1].role, "model");
  assert.equal(contents[1].parts.length, 2);
  assert.equal(contents[1].parts[0].functionCall.name, "parse_item_info");
  assert.equal(contents[1].parts[0].thought_signature, "skip_thought_signature_validator");
  assert.equal(contents[1].parts[1].functionCall.name, "get_authoring_guide");
  assert.equal(contents[1].parts[1].thought_signature, "skip_thought_signature_validator");

  // Turn 2: tool responses must be grouped into role: user
  assert.equal(contents[2].role, "user");
  assert.equal(contents[2].parts.length, 2);
  assert.equal(contents[2].parts[0].functionResponse.name, "parse_item_info");
  assert.equal(contents[2].parts[0].functionResponse.response.output, '{"title":"Math"}');
  assert.equal(contents[2].parts[1].functionResponse.name, "get_authoring_guide");
  assert.equal(contents[2].parts[1].functionResponse.response.output, "guide details");
});

test("ai-agent tools: buildGeminiContents preserves explicit thoughtSignature on functionCall", () => {
  const messages = [
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "call_1", name: "parse_item_info", input: {}, thoughtSignature: "enc_sig_12345" },
      ],
    },
  ];
  const contents = buildGeminiContents(messages);
  assert.equal(contents[0].parts[0].thought_signature, "enc_sig_12345");
  assert.equal(contents[0].parts[0].thoughtSignature, "enc_sig_12345");
});
}

// ── ai-agent-core-tools ──
{
test("every page offers all core agent tools, once each", () => {
  const lists = [pages.HOME_TOOL_NAMES, pages.CREATE_QUIZ_PAGE_TOOL_NAMES, pages.CREATE_LESSON_PAGE_TOOL_NAMES, pages.LESSON_VIEW_TOOL_NAMES, NOTEBOOK_AGENT_TOOLS];
  for (const list of lists) {
    for (const name of pages.CORE_TOOL_NAMES) assert.ok(list.includes(name), name);
    assert.equal(new Set(list).size, list.length);
  }
});

test("plan steps survive loose model input", () => {
  assert.deepEqual(normalizePlanSteps({ steps: ["a", { step: "b", status: "completed" }] }), [
    { title: "a", status: "pending" },
    { title: "b", status: "done" },
  ]);
});

test("every catalog tool exists on the server and page tools have a handler", async () => {
  const { TOOLS_BY_NAME } = await import("../api/ai-agent/chat.js");
  const server = Object.keys(TOOLS_BY_NAME);
  const files = {
    home: "features/home/user-content-view.js", createQuiz: "features/create-quiz/create-quiz.js",
    createLesson: "features/create-lesson/create-lesson.js", lesson: "features/lesson/lesson-view.js",
    notebook: "features/notebook/notebook-agent-tools.js",
  };
  for (const [name, { handler, pages: on }] of Object.entries(TOOL_CATALOG)) {
    assert.ok(server.includes(name), `${name} has no schema`);
    if (handler !== "page") continue;
    for (const page of on) {
      const source = readFileSync(new URL(`../public/src/${files[page]}`, import.meta.url), "utf8");
      // the model calls the schema's own name (edit_current_quiz is offered as "edit_quiz")
      assert.ok(source.includes(`"${TOOLS_BY_NAME[name].name}"`), `${page} does not handle ${name}`);
    }
  }
});

test("practice quiz keeps only what it is given and does not stack its prefix", () => {
  const once = buildPracticeQuiz({ examId: "a", title: "T", questions: [{ q: "1" }] });
  assert.deepEqual(buildPracticeQuiz({ examId: once.id, title: once.title, questions: once.questions }), once);
  assert.equal(buildPracticeQuiz({ examId: "a", title: "T", questions: [] }), null);
});
}

// ── ai-agent-schema-parity ──
{
const questionItems = (tool) => (tool.input_schema || tool.parameters).properties.questions.items;
const blockItems = (tool) => (tool.input_schema || tool.parameters).properties.sections.items.properties.blocks.items;
const botTool = (name) => BOT_TOOLS.find((t) => t.name === name);

test("every web quiz tool and the bot quiz tool use the same question schema object", () => {
  for (const name of ["create_quiz", "edit_quiz", "edit_current_quiz"]) {
    assert.equal(questionItems(TOOLS_BY_NAME[name]), QUESTION_ITEM_SCHEMA, name);
  }
  assert.equal(questionItems(botTool("generate_quiz_file")), QUESTION_ITEM_SCHEMA);
});

test("the bot can now ask for fill-in-the-blank questions", () => {
  const props = questionItems(botTool("generate_quiz_file")).properties;
  assert.deepEqual(props.questionKind.enum, ["complete"]);
  assert.ok(props.strictMatch);
});

test("web create_lesson and the bot lesson tool share the lesson block schema (incl. strictMatch)", () => {
  assert.equal(blockItems(TOOLS_BY_NAME.create_lesson), LESSON_BLOCK_SCHEMA);
  assert.equal(blockItems(botTool("generate_lesson_file")), LESSON_BLOCK_SCHEMA);
  assert.ok(LESSON_BLOCK_SCHEMA.properties.strictMatch);
});

test("the Gemini note holds: `correct` is an array of integers, never a union type", () => {
  assert.deepEqual(QUESTION_ITEM_SCHEMA.properties.correct, { type: "array", items: { type: "integer" } });
  assert.ok(!Array.isArray(QUESTION_ITEM_SCHEMA.properties.correct.type));
});

test("the authoring guide and the bot tool carry the shared key rules", async () => {
  const guide = await handleGetAuthoringGuideToolCall({ input: { topic: "quiz" } });
  const botDesc = botTool("generate_quiz_file").description;
  for (const rule of Object.values(AUTHORING_RULES)) {
    assert.ok(guide.includes(rule), `guide misses: ${rule.slice(0, 40)}`);
    assert.ok(botDesc.includes(rule), `bot misses: ${rule.slice(0, 40)}`);
  }
  assert.ok(authoringRulesText().includes("ZERO-based"));
  assert.ok(authoringRulesText().includes("{{answer|alt1|alt2}}"));
});

function findSchemaProblems(node, path, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node.type)) out.push(`${path}: union type`);
  if (node.type === "array" && (!node.items || typeof node.items !== "object" || !node.items.type)) {
    out.push(`${path}: array without typed items`);
  }
  for (const [key, value] of Object.entries(node.properties || {})) findSchemaProblems(value, `${path}.${key}`, out);
  if (node.items) findSchemaProblems(node.items, `${path}[]`, out);
}

test("no web or bot tool schema has an array without items or a union type", () => {
  const problems = [];
  for (const [name, tool] of Object.entries(TOOLS_BY_NAME)) findSchemaProblems(tool.input_schema, name, problems);
  for (const tool of BOT_TOOLS) findSchemaProblems(tool.parameters || tool.input_schema, `bot:${tool.name}`, problems);
  assert.deepEqual(problems, []);
});

test("edit_item declares item schemas for its replacement arrays", () => {
  const props = TOOLS_BY_NAME.edit_item.input_schema.properties;
  assert.equal(props.questions.items, QUESTION_ITEM_SCHEMA);
  assert.equal(props.sections.items.properties.blocks.items, LESSON_BLOCK_SCHEMA);
  assert.ok(props.cells.items.properties.source);
});
}

// ── ai-agent-handler-coverage ──
{
// A tool the page offers (and the server therefore sends to the model) must have a client
// handler, or the model calls it and the user sees a failure (the B1 class of bug).
const src = readFileSync(new URL("../public/src/features/home/user-content-view.js", import.meta.url), "utf8");

test("every home tool is handled by user-content-view.js, attachment path, builtin file tools, or skill tools", () => {
  const missing = HOME_TOOL_NAMES.filter(
    (name) =>
      !ATTACHMENT_TOOLS.includes(name) &&
      !FILE_TOOL_NAMES.includes(name) &&
      !SKILL_TOOL_NAMES.includes(name) &&
      !["get_quiz_history", "digest_source", "run_subagent", "view_image", "ocr_image", "suggest_plugin", "run_python", "run_matlab", "run_cpp", "run_rust", "run_sql"].includes(name) && // handled centrally in ai-agent-chat.js
      !src.includes(`case "${name}":`),
  );
  assert.deepEqual(missing, []);
});

test("an already-saved YouTube item gets a card the model is told about", () => {
  const card = createItemCardResult({ kind: "youtube_video", id: "x", title: "V", existing: true });
  assert.match(platformItemCardModelSummary(card), /موجود بالفعل/);
});
}

// ── ai-agent-improvements ──
{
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
}

// ── ai-agent-phase1 ──
{
const user = (content, extra = {}) => ({ role: "user", content, ...extra });
const resolve = (history, extra = {}) => resolveActiveTools({ toolNames: HOME_TOOL_NAMES, history, ...extra });

test("rare tools are deferred on a plain turn", () => {
  const { toolNames } = resolve([user("make a quiz")]);
  for (const name of ["search_youtube", "list_trash", "create_pdf", "create_skill"]) assert.ok(!toolNames.includes(name), name);
  for (const name of ["create_quiz", "update_plan", "activate_tools"]) assert.ok(toolNames.includes(name), name);
});

test("groups activate from activate_tools, earlier calls, YouTube links and slash commands", () => {
  const call = (name, input = {}) => ({ role: "assistant", content: "", toolCalls: [{ name, input }] });
  assert.ok(resolve([user("x"), call("activate_tools", { groups: ["trash"] })]).toolNames.includes("list_trash"));
  assert.ok(resolve([user("x"), call("create_pdf")]).toolNames.includes("edit_pdf"));
  assert.ok(resolve([user("see https://youtu.be/abc")]).toolNames.includes("add_youtube"));
  assert.ok(resolve([user("/pdf", { isSlashCommand: true })]).toolNames.includes("create_pdf"));
});

test("MCP servers are deferred only in lazy mode", () => {
  const customTools = [{ name: "mcp__a__read" }];
  const opts = { customTools, serverOf: () => "a" };
  assert.equal(resolve([user("x")], opts).customTools.length, 1);
  assert.equal(resolve([user("x")], { ...opts, lazyMcp: true }).customTools.length, 0);
  assert.match(describeActivation({ groups: ["mcp:a"] }, { ...opts, toolNames: [], lazyMcp: true }), /mcp__a__read/);
  assert.match(describeActivation({ groups: ["nope"] }, { toolNames: HOME_TOOL_NAMES }), /youtube/);
});

test("new tools are known to the server", () => {
  assert.ok(TOOLS_BY_NAME.activate_tools && TOOLS_BY_NAME.update_plan);
});

test("tool names are re-read on every loop step", async () => {
  const sent = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body).toolNames);
    const body = sent.length === 1 ? { toolCalls: [{ name: "activate_tools", input: { groups: ["trash"] } }] } : { text: "done" };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  const history = [user("restore")];
  try {
    await runAgentLoop({
      history, provider: "google", apiUrl: (u) => u,
      toolNames: () => resolve(history).toolNames,
      executeToolCall: async () => "ok",
    });
  } finally { globalThis.fetch = original; }
  assert.ok(!sent[0].includes("list_trash"));
  assert.ok(sent[1].includes("list_trash"));
});

test("only the latest plan survives trimming", () => {
  const plan = (content) => ({ role: "tool", toolName: "update_plan", content });
  const out = trimContext([user("a"), plan("old"), plan("new".repeat(400)), user("b")]);
  assert.equal(out[1].content, "[superseded plan]");
  assert.equal(out[2].content.length, 1200);
});

test("lint warnings and verification reach the model", () => {
  const item = toolResultForModel(createItemCardResult({ kind: "quiz", title: "Q", outline: { lintWarnings: ["dup"], verification: "cell 2 failed" } }));
  assert.match(item, /dup/);
  assert.match(item, /cell 2 failed/);
  assert.match(toolResultForModel(createGeneratedFileCardResult({ filename: "a.pdf", lintWarnings: ["unclosed code fence"] })), /unclosed/);
});

test("markdown and lesson linting", () => {
  assert.deepEqual(lintMarkdown("# A\ntext `$x` \\$5 $y$\n```\n$\n```"), []);
  assert.ok(lintMarkdown("$x").length);
  assert.ok(lintMarkdown("```js\ncode").length);
  assert.ok(lintMarkdown("## A\n## B\nx").length);
  const warnings = lintLesson({ sections: [{ title: "S", blocks: [{ type: "question", questionKind: "mcq", prompt: "p", options: ["a", "a"], correctIndex: 0 }] }] });
  assert.ok(warnings.some((w) => /explanation/.test(w)) && warnings.some((w) => /duplicate option/.test(w)));
});

test("notebook verification reports a failing cell and cleans up", async () => {
  let destroyed = false;
  const doc = { body: { appendChild() {} }, createElement: () => ({ style: {}, setAttribute() {}, remove() {} }) };
  const loadRuntime = async () => ({ mount: () => ({ runCellAt: async () => ({ failed: true, output: "Undefined x" }), destroy: () => { destroyed = true; } }) });
  const text = await verifyNotebook({ title: "t", runtime: "matlab", cells: [{ type: "code", source: "x" }] }, { loadRuntime, doc, win: {}, storage: null });
  assert.match(text, /cell 1 failed: Undefined x/);
  assert.ok(destroyed);
});
}

// ── ai-agent-phase3 ──
{
const chat = (turns) => Array.from({ length: turns }, (_, i) => [{ role: "user", content: `u${i}` }, { role: "assistant", content: `a${i}` }]).flat();
const serialize = (m) => m;

test("a 15-turn chat is cut to a summary plus the last 4 turns, and survives a reload", async () => {
  const history = chat(15);
  const compaction = await maybeCompact({ history, serialize, ask: async () => "summary" });
  assert.equal(compaction.uptoUserTurn, 15 - KEEP_USER_TURNS);
  const kept = selectCompacted(history, JSON.parse(JSON.stringify(compaction)));
  assert.equal(kept[0].content, "u11");
  assert.equal(kept.length, 8);
  assert.equal(history.length, 30);
  assert.equal(await maybeCompact({ history, compaction, serialize, ask: async () => "x" }), null);
  assert.ok(!validCompaction(chat(3), compaction));
});

test("short chats and helper failures are left alone", async () => {
  assert.equal(await maybeCompact({ history: chat(5), serialize, ask: async () => "s" }), null);
  assert.equal(await maybeCompact({ history: chat(15), serialize, ask: async () => null }), null);
});

test("digest: short stays raw, long is chunked, failure returns part 1", async () => {
  const reader = (text) => async (part) => paginateResult(text, part);
  assert.equal(await digestSource({}, { readPart: reader("short"), ask: async () => "no" }), "short");
  let calls = 0;
  const long = "x".repeat(100_000);
  const out = await digestSource({}, { readPart: reader(long), ask: async () => `s${++calls}` });
  assert.equal(calls, 3);
  assert.match(out, /Fact sheet/);
  assert.match(await digestSource({}, { readPart: reader(long), ask: async () => null }), /^\[Part 1 of 7/);
});

test("dangling tool calls get an error result", () => {
  const history = [{ role: "user", content: "x" }, { role: "assistant", content: "", toolCalls: [{ id: "1", name: "a" }, { id: "2", name: "b" }] }, { role: "tool", toolCallId: "1", content: "ok" }];
  assert.equal(repairInterrupted(history), "resend");
  assert.equal(history[3].toolCallId, "2");
  assert.ok(history[3].isError);
  assert.equal(repairInterrupted([{ role: "assistant", content: "half" }]), "retry");
});

test("resume is offered only for recent chats no tab is running", async () => {
  const row = { id: "c", pending: true, updatedAt: Date.now() };
  assert.equal(await findResumable([row], { locks: null }), row);
  assert.equal(await findResumable([row], { locks: { query: async () => ({ held: [{ name: "ai-agent-turn-c" }] }) } }), null);
  assert.equal(await findResumable([{ ...row, updatedAt: 0 }], { locks: null }), null);
});

test("stats count and group MCP tools; digest_source is known to the server", () => {
  const map = new Map();
  globalThis.localStorage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  recordToolStat("mcp__a__b", "ok");
  recordToolStat("mcp__c__d", "error", "boom");
  assert.deepEqual(readToolStats().mcp, { calls: 2, errors: 1, declined: 0, lastError: "boom" });
  assert.ok(TOOLS_BY_NAME.digest_source);
});
}

// ── ai-agent-panel-options ──
{
// Mimics ai-agent.js: one cached panel per pageKey, built from the first opener,
// refreshed by later page (non-launcher) opens.
function makePanelCache() {
  const panels = new Map();
  return {
    open(options) {
      const key = options.pageKey;
      let panel = panels.get(key);
      const next = resolvePanelOptions(!!panel, options);
      if (!panel) { panel = { ...options }; panels.set(key, panel); }
      else if (next) Object.assign(panel, next);
      return panel;
    },
  };
}

const launcherOptions = () => ({
  pageKey: "home", launcher: true, suggestedPrompts: ["s"], toolNames: ["fetch_attached_quiz"],
  onToolCall: async (tc) => { throw createUnsupportedToolError(tc.name); },
});
const homeOptions = () => ({
  pageKey: "home", suggestedPrompts: ["a", "b"], toolNames: HOME_TOOL_NAMES,
  onToolCall: async (tc) => `ok:${tc.name}`,
});

for (const tool of ["create_quiz", "create_lesson", "create_notebook"]) {
  test(`launcher-first panel still runs ${tool} (no attachment chat)`, async () => {
    const cache = makePanelCache();
    cache.open(launcherOptions()); // e.g. YouTube card "Ask AI" opened first
    const panel = cache.open(homeOptions()); // then the user opens the main agent
    assert.equal(await panel.onToolCall({ name: tool, input: {} }), `ok:${tool}`);
    assert.deepEqual(panel.suggestedPrompts, ["a", "b"]);
    assert.ok(panel.toolNames.includes(tool));
  });
}

test("a launcher never downgrades an existing page panel", async () => {
  const cache = makePanelCache();
  cache.open(homeOptions());
  const panel = cache.open(launcherOptions());
  assert.equal(await panel.onToolCall({ name: "create_quiz", input: {} }), "ok:create_quiz");
});

test("YouTube attachment: home panel keeps tools; lesson fetch tool is offered", () => {
  assert.ok(HOME_TOOL_NAMES.includes("fetch_attached_lesson"));
  assert.ok(HOME_TOOL_NAMES.includes("add_youtube"));
});

test("unsupported-tool error is non-retryable and the loop does not auto-correct it", async () => {
  const fake = installFakeChat([{ toolCalls: [{ name: "create_quiz", input: { t: 1 } }] }, { text: "done" }]);
  try {
    const statuses = [];
    const history = [{ role: "user", content: "hi" }];
    await runAgentLoop({
      history, systemPrompt: "s", provider: "google", signal: new AbortController().signal, apiUrl,
      onToolCallStart: () => ({ updateStatus: (s, i) => statuses.push([s, i]) }),
      executeToolCall: async () => { throw createUnsupportedToolError("create_quiz"); },
    });
    const err = statuses.find(([s]) => s === "error")[1];
    assert.equal(err.retrying, false);
    const tool = history.find((m) => m.role === "tool");
    assert.match(tool.content, /لا تعد المحاولة/);
  } finally { fake.restore(); }
});

test("home suggestions are grouped, include YouTube prompts that use real tools, and flat lists still work", () => {
  const groups = normalizeSuggestions(HOME_PAGE_SUGGESTED_PROMPTS);
  assert.ok(groups.length >= 4 && groups.every((g) => g.label && g.prompts.length >= 1));
  const yt = groups.find((g) => g.label === "يوتيوب");
  assert.ok(yt.prompts.length >= 3 && yt.prompts.some((p) => /Simplex/.test(p)));
  assert.deepEqual(normalizeSuggestions(["a", " ", "b"]), [{ label: "", prompts: ["a", "b"] }]);
  assert.deepEqual(normalizeSuggestions(undefined), []);
});
}

// ── ai-agent-bot-loop ──
{
test("the ceiling is higher than the old fixed 5 and the budget leaves room under 60 s", () => {
  assert.ok(MAX_TOOL_LOOPS > 5);
  assert.ok(TOOL_LOOP_TIME_BUDGET_MS < 60_000);
});

test("rounds continue while within budget and under the ceiling", () => {
  const startedAt = 1_000_000;
  for (let loop = 0; loop < MAX_TOOL_LOOPS - 1; loop++) {
    assert.equal(toolLoopPhase({ loop, startedAt, now: startedAt + 10_000 }), "continue");
  }
});

test("the last allowed round is a wrap-up", () => {
  assert.equal(toolLoopPhase({ loop: MAX_TOOL_LOOPS - 1, startedAt: 0, now: 1 }), "wrapup");
});

test("after the time budget the next round is a wrap-up", () => {
  const startedAt = 5_000;
  assert.equal(toolLoopPhase({ loop: 2, startedAt, now: startedAt + TOOL_LOOP_TIME_BUDGET_MS - 1 }), "continue");
  assert.equal(toolLoopPhase({ loop: 2, startedAt, now: startedAt + TOOL_LOOP_TIME_BUDGET_MS }), "wrapup");
});

test("the very first round never wraps up on time alone", () => {
  assert.equal(toolLoopPhase({ loop: 0, startedAt: 0, now: 10 * TOOL_LOOP_TIME_BUDGET_MS }), "continue");
});
}

// ── ai-agent-brain-moves ──
{
const TURN = Math.PI * 2;
const offTurn = (a) => Math.abs(a - Math.round(a / TURN) * TURN);

test("each activity performs all of its moves and never drifts crooked", () => {
  for (const [activity, routine] of Object.entries(ROUTINES)) {
    const seen = new Set();
    for (let t = 0; t < 20; t += 0.02) {
      const pose = brainPose(activity, t);
      seen.add(pose.move);
      for (const key of ["rx", "ry", "rz", "y", "squash"]) assert.ok(Number.isFinite(pose[key]), key);
      if (pose.move === "rest") assert.ok(offTurn(pose.rx) < 0.01 && offTurn(pose.rz) < 0.1, `${activity} at ${t}`);
    }
    for (const [name] of routine.moves) assert.ok(seen.has(name), `${activity}: ${name}`);
  }
});

test("an unknown activity falls back to thinking", () => {
  assert.deepEqual(brainPose("nope", 1), brainPose("thinking", 1));
});

test("a long wait calms down gradually, with longer rests than moves", () => {
  assert.equal(calmAmount(CALM_AFTER), 0);
  assert.ok(calmAmount(CALM_AFTER + 2) > 0 && calmAmount(CALM_AFTER + 2) < 1);
  assert.equal(calmAmount(CALM_AFTER + 60), 1);
  assert.equal(calmRate(0, "rest"), 1);
  assert.ok(calmRate(1, "rest") < calmRate(1, "spin"));
  assert.ok(calmRate(1, "spin") < 1);
});

test("changing activity starts from the pose on screen and turns the short way", () => {
  const from = { rx: -TURN + 0.1, ry: 1, rz: 0, y: 10, squash: 0 };
  const to = { move: "rest", rx: 0, ry: 0, rz: 0, y: 0, squash: 0 };
  const start = blendPose(from, to, 0);
  assert.ok(offTurn(start.rx - from.rx) < 1e-9);
  assert.ok(Math.abs(start.rx) < 0.2);
  assert.equal(start.y, 10);
  assert.deepEqual(blendPose(from, to, 1), to);
});

test("the finish flip plays once and the error droop holds", () => {
  assert.equal(brainPose("done", 0.4).move, "flip");
  assert.equal(brainPose("done", 2).move, "rest");
  assert.ok(offTurn(brainPose("done", 2).rx) < 0.01);
  assert.ok(brainPose("error", 0.9).rx > 0.3 && brainPose("error", 0.9).y < 0);
});
}

// ── ai-agent-history-render ──
{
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
}

// ── ai-agent-undo ──
{
const undoButton = (card) => card.children[0].children[2].children[1]; // header > meta > [timer, undo, toggle]

test("fingerprint / isUnchangedSince detect later edits", () => {
  const item = { id: "1", questions: [1, 2] };
  const fp = fingerprint(item);
  assert.ok(isUnchangedSince({ id: "1", questions: [1, 2] }, fp));
  assert.ok(!isUnchangedSince({ id: "1", questions: [1, 2, 3] }, fp));
});

test("createToolContext: registerUndo reaches the card; onUndone only after a real success", async () => {
  const calls = [];
  const card = { setUndo: (label, run, isStale) => calls.push({ label, run, isStale }) };
  const undone = [];
  const ctx = createToolContext(card, (l) => undone.push(l));
  ctx.registerUndo({ label: "L", run: async () => {}, isStale: () => true });
  assert.equal(calls[0].label, "L");
  assert.equal(calls[0].isStale(), true);
  assert.deepEqual(await calls[0].run(), { ok: true });
  assert.deepEqual(undone, ["L"]);

  ctx.registerUndo({ label: "F", run: () => ({ ok: false, reason: "no" }) });
  assert.deepEqual(await calls[1].run(), { ok: false, reason: "no" });
  assert.deepEqual(undone, ["L"]);
});

test("createToolContext tolerates a missing card or run", () => {
  assert.doesNotThrow(() => createToolContext(null).registerUndo({ label: "x", run() {} }));
  assert.doesNotThrow(() => createToolContext({ setUndo() {} }).registerUndo({ label: "x" }));
});

test("prependUndoNotes", () => {
  assert.equal(prependUndoNotes("hi", []), "hi");
  const out = prependUndoNotes("hi", ["A", "B"]);
  assert.match(out, /A/);
  assert.match(out, /B/);
  assert.ok(out.endsWith("hi"));
});

test("card: the undo button appears on success only and reverts once", async () => {
  const card = createToolCallCard({ id: "c", name: "delete_quiz", input: { title: "T" }, status: "running" });
  let runs = 0;
  card.setUndo("استعادة", async () => { runs++; }, () => false);
  const btn = undoButton(card);
  assert.equal(btn.hidden, true, "hidden while running");
  card.updateStatus("success", { result: "ok" });
  assert.equal(btn.hidden, false);
  assert.equal(btn.disabled, false);
  await btn.click();
  assert.equal(runs, 1);
  assert.equal(btn.hidden, true);
  assert.equal(card.dataset.reverted, "true");
  await btn.click();
  assert.equal(runs, 1, "second click does nothing");
});

test("card: a stale item disables the button with an explanation", async () => {
  const card = createToolCallCard({ id: "c", name: "edit_quiz", input: {}, status: "running" });
  let stale = true;
  let runs = 0;
  card.setUndo("x", async () => { runs++; }, () => stale);
  card.updateStatus("success", {});
  const btn = undoButton(card);
  assert.equal(btn.disabled, true);
  assert.match(btn.title, /تم تعديل/);
  await btn.click();
  assert.equal(runs, 0);
  stale = false;
  for (const fn of card.listeners.mouseenter) fn(); // re-evaluated on hover
  assert.equal(btn.disabled, false);
});

test("card: a failed undo keeps the button and shows the reason", async () => {
  const card = createToolCallCard({ id: "c", name: "edit_quiz", input: {}, status: "running" });
  card.setUndo("x", () => ({ ok: false, reason: "لم يعد موجوداً" }), () => false);
  card.updateStatus("success", {});
  const btn = undoButton(card);
  await btn.click();
  assert.equal(btn.hidden, false);
  assert.equal(btn.disabled, false);
  assert.equal(btn.title, "لم يعد موجوداً");
  assert.notEqual(card.dataset.reverted, "true");
});

test("card: an errored or aborted call has no undo button", () => {
  const card = createToolCallCard({ id: "c", name: "edit_quiz", input: {}, status: "running" });
  card.setUndo("x", async () => {}, () => false);
  card.updateStatus("error", { error: "boom" });
  assert.equal(undoButton(card).hidden, true);
});

test("trash round trip: delete -> hasTrashBatch -> restore puts the quiz back exactly once", () => {
  storage.clear();
  const quiz = { id: "q1", meta: { id: "q1", title: "امتحان 1", parentId: null }, questions: [{ q: "?" }] };
  localStorage.setItem("basmagi_library", JSON.stringify([quiz]));

  // what handleDeleteQuizToolCall does
  const batchId = moveToTrash([quiz], quiz.meta.title);
  localStorage.setItem("basmagi_library", JSON.stringify([]));
  assert.ok(hasTrashBatch(batchId));

  const res = restoreTrashBatch(batchId);
  assert.equal(res.ok, true);
  const restored = JSON.parse(localStorage.getItem("basmagi_library"));
  assert.equal(restored.length, 1);
  assert.equal(restored[0].meta.title, "امتحان 1");
  assert.equal(restored[0].questions.length, 1);
  assert.ok(!hasTrashBatch(batchId));
  assert.equal(restoreTrashBatch(batchId).ok, false, "cannot restore twice");
});
}

// ── ai-agent-result-cards ──
{
test("model summary covers notebooks and YouTube items", () => {
  assert.match(platformItemCardModelSummary(createItemCardResult({ kind: "notebook", title: "C++" })), /الدفتر «C\+\+»/);
  assert.match(platformItemCardModelSummary(createItemCardResult({ kind: "youtube_video", title: "V" })), /الفيديو «V»/);
  assert.match(platformItemCardModelSummary(createItemCardResult({ kind: "youtube_playlist", title: "P" })), /قائمة التشغيل «P»/);
});
}
