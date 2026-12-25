import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { resolveActiveTools, describeActivation } from "../public/src/components/ai-agent/core/tool-groups.js";
import { HOME_TOOL_NAMES } from "../public/src/components/ai-agent/ai-agent-page-tools.js";
import { createItemCardResult, createGeneratedFileCardResult, toolResultForModel } from "../public/src/components/ai-agent/ai-agent-result-cards.js";
import { lintMarkdown, lintLesson } from "../public/src/components/ai-agent/core/lesson-lint.js";
import { verifyNotebook } from "../public/src/components/ai-agent/core/notebook-verify.js";
import { trimContext } from "../public/src/components/ai-agent/core/context-trim.js";
import { runAgentLoop } from "../public/src/components/ai-agent/core/agent-loop.js";
import { TOOLS_BY_NAME } from "../api/ai-agent/chat.js";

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
