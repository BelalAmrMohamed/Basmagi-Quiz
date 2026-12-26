import test from "node:test";
import { readFileSync } from "node:fs";
import { TOOL_CATALOG } from "../public/src/components/ai-agent/core/tool-catalog.js";
import { buildPracticeQuiz } from "../public/src/features/result/practice-quiz.js";
import assert from "node:assert/strict";
import * as pages from "../public/src/components/ai-agent/ai-agent-page-tools.js";
import { NOTEBOOK_AGENT_TOOLS } from "../public/src/features/notebook/notebook-agent-tools.js";
import { normalizePlanSteps } from "../public/src/components/ai-agent/core/plan.js";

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
