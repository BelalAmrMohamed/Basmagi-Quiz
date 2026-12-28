import test from "node:test";
import assert from "node:assert/strict";
import { groupTurnThinking, sumThinkingMs } from "../public/src/components/ai-agent/core/thinking-turns.js";
import { createMessageRenderer } from "../public/src/components/ai-agent/core/chat-rendering.js";
import { toPersistedMessages } from "../public/src/components/ai-agent/core/chat-messages.js";
import { runAgentLoop } from "../public/src/components/ai-agent/core/agent-loop.js";
import { installFakeChat, apiUrl } from "./helpers/fake-chat.js";

// ── pure helper ─────────────────────────────────────────────────────────────

test("durations add up; junk counts as zero", () => {
  assert.equal(sumThinkingMs([1000, 2500, undefined, null, NaN, -5, "7", 0]), 3500);
  assert.equal(sumThinkingMs([]), 0);
  assert.equal(sumThinkingMs(undefined), 0);
});

test("all thinking steps of one turn make ONE group, drawn at the first one", () => {
  const messages = [
    { role: "user", content: "q" },
    { role: "assistant", content: "", toolCalls: [{ name: "a" }], thinking: " first ", thinkingMs: 2000 },
    { role: "tool", content: "r1" },
    { role: "assistant", content: "", toolCalls: [{ name: "b" }], thinking: "second", thinkingMs: 3000 },
    { role: "tool", content: "r2" },
    { role: "assistant", content: "the answer", thinking: "third", thinkingMs: 1500 },
  ];
  const groups = groupTurnThinking(messages);
  assert.equal(groups.size, 1);
  const g = groups.get(1);
  assert.deepEqual(g.indices, [1, 3, 5]);
  assert.deepEqual(g.parts, ["first", "second", "third"]); // trimmed, in order
  assert.equal(g.durationMs, 6500);
  assert.equal(g.turnEnd, 5);
});

test("each user turn gets its own group; steps without thinking are skipped; hidden prompts do not split a turn", () => {
  const messages = [
    { role: "user", content: "one" },
    { role: "assistant", content: "a1", thinking: "t1", thinkingMs: 1000 },
    { role: "user", content: "two" },
    { role: "assistant", content: "", toolCalls: [{}] },
    { role: "tool", content: "r" },
    { role: "assistant", content: "a2" },
    { role: "user", content: "three" },
    { role: "assistant", content: "partial", thinking: "t3a" },
    { role: "user", content: "Continue from where you stopped.", hidden: true },
    { role: "assistant", content: "rest", thinking: "t3b", thinkingMs: 4000 },
  ];
  const groups = groupTurnThinking(messages);
  assert.deepEqual([...groups.keys()], [1, 7]); // turn two has no thinking at all
  assert.equal(groups.get(1).durationMs, 1000);
  assert.deepEqual(groups.get(7).parts, ["t3a", "t3b"]);
  assert.equal(groups.get(7).durationMs, 4000); // a missing duration counts as 0
  assert.deepEqual(groupTurnThinking([]), new Map());
  assert.equal(groupTurnThinking([{ role: "assistant", thinking: "   " }]).size, 0);
});

// ── the block (a small fake DOM: just what the thinking functions touch) ────

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.className = ""; this.dir = ""; this.open = false; this.textContent = ""; this._html = ""; this._label = null; this.listeners = {}; this.hidden = false; const set = new Set(); this.set = set; this.classList = { toggle: (c, on) => { if (on) set.add(c); else set.delete(c); }, contains: (c) => set.has(c), add: (c) => set.add(c) }; }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = v; }
  appendChild(n) { this.children.push(n); return n; }
  append(...n) { n.forEach((x) => this.appendChild(x)); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  querySelector(sel) {
    if (sel === ".ai-agent-thinking-label") { this._label ||= new El("span"); return this._label; }
    const cls = sel.replace(".", "");
    const walk = (el) => { for (const c of el.children) { if (c.className.split(" ").includes(cls)) return c; const f = walk(c); if (f) return f; } return null; };
    return walk(this);
  }
}
const fakeDocument = { createElement: (tag) => new El(tag) };

function makeRenderer() {
  const messagesEl = new El("div");
  messagesEl.querySelector = () => null;
  const noop = () => {};
  const api = createMessageRenderer({
    document: fakeDocument, messagesEl, renderMarkdown: (t) => `<p>${t}</p>`, decorateMessageTokens: noop, getPageActions: () => [],
    getQuickAccessMentionDefinitions: () => [], pageKey: "home", options: {}, openAttachmentPreviewModal: noop, iconForAttachment: () => "",
    addCopyButton: noop, addSpeakButton: noop, addEditButton: noop, onBranchConversation: null, resetErrorDedup: noop,
  });
  return { ...api, messagesEl };
}
const sections = (block) => block.querySelector(".ai-agent-thinking-body").children.map((c) => c.innerHTML);
const label = (block) => block.querySelector(".ai-agent-thinking-label").textContent;

test("one block holds every step in order; the label is live while a step thinks and shows the SUM afterwards", () => {
  const r = makeRenderer();
  const block = r.appendThinkingBlock("step one", { dir: "ltr", live: true });
  assert.equal(r.messagesEl.children.length, 1);
  assert.match(label(block), /^Thinking…( \d+s)?$/); // live: with the elapsed seconds once there are some
  assert.equal(block.open, false); // collapsed by default, also while live

  r.updateThinkingBlock(block, { dir: "ltr", live: false, collapse: true, addDurationMs: 2400 });
  assert.equal(label(block), "Thought for 2s");
  assert.equal(block.open, false);

  // a later step of the same turn: appended into the SAME block, live again
  r.updateThinkingBlock(block, { text: "step two", step: 1, live: true });
  assert.equal(r.messagesEl.children.length, 1);
  assert.match(label(block), /^Thinking…( \d+s)?$/); // live: with the elapsed seconds once there are some
  assert.equal(block.open, false); // collapsed by default, also while live
  r.updateThinkingBlock(block, { text: "step two, longer", step: 1, live: false, collapse: true, addDurationMs: 3700 });
  r.updateThinkingBlock(block, { text: "step three", step: 2, live: true });
  r.updateThinkingBlock(block, { live: false, collapse: true, addDurationMs: 1000 });

  assert.deepEqual(sections(block), ["<p>step one</p>", "<p>step two, longer</p>", "<p>step three</p>"]);
  assert.equal(label(block), "Thought for 7s"); // 2.4 + 3.7 + 1.0 = 7.1
  assert.equal(block.open, false);
});

test("an omitted step updates the latest section (streaming), the Arabic label follows rtl", () => {
  const r = makeRenderer();
  const block = r.appendThinkingBlock("a", { dir: "rtl", live: true });
  r.updateThinkingBlock(block, { text: "a, growing" });
  r.updateThinkingBlock(block, { text: "b", step: 1 });
  r.updateThinkingBlock(block, { text: "b, growing" });
  assert.deepEqual(sections(block), ["<p>a, growing</p>", "<p>b, growing</p>"]);
  assert.equal(label(block), "يفكر…");
  r.updateThinkingBlock(block, { live: false, addDurationMs: 4000 });
  assert.match(label(block), /^فكّر لمدة /);
});

test("a reader who toggled the block by hand is never re-opened or collapsed", () => {
  const r = makeRenderer();
  const block = r.appendThinkingBlock("a", { dir: "ltr", live: true });
  block.dataset.userToggled = "1";
  block.open = false; // the reader closed it while it was live
  r.updateThinkingBlock(block, { text: "b", step: 1, live: true });
  assert.equal(block.open, false);
  block.open = true;
  r.updateThinkingBlock(block, { live: false, collapse: true, addDurationMs: 1000 });
  assert.equal(block.open, true);
});

test("a finished turn with no recorded time shows the plain label", () => {
  const r = makeRenderer();
  const block = r.appendThinkingBlock("x", { dir: "ltr" });
  r.updateThinkingBlock(block, { live: false, collapse: true, addDurationMs: 0 });
  assert.equal(label(block), "Thinking");
});

test("a reopened chat builds the whole turn's block in one call: sections in order, summed duration", () => {
  const r = makeRenderer();
  const block = r.buildThinkingBlock(["one", "two", "three"], { dir: "ltr", durationMs: 6500 });
  assert.deepEqual(sections(block), ["<p>one</p>", "<p>two</p>", "<p>three</p>"]);
  assert.equal(label(block), "Thought for 7s");
  assert.equal(block.open, false);
  assert.deepEqual(sections(r.buildThinkingBlock("single", { dir: "ltr" })), ["<p>single</p>"]);
});

// ── persistence ─────────────────────────────────────────────────────────────

test("a step's thinking time is stored with its message, and only with thinking", () => {
  const stored = toPersistedMessages([
    { role: "assistant", content: "a", thinking: "t", thinkingMs: 1234.6 },
    { role: "assistant", content: "b", thinkingMs: 500 },
    { role: "assistant", content: "c", thinking: "t", thinkingMs: 0 },
  ]);
  assert.equal(stored[0].thinkingMs, 1235);
  assert.equal("thinkingMs" in stored[1], false);
  assert.equal("thinkingMs" in stored[2], false);
});

// ── the loop records the time ───────────────────────────────────────────────

test("a streamed step records how long it thought (first thinking delta -> first answer delta)", async () => {
  const original = globalThis.fetch;
  const enc = new TextEncoder();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === "content-type" ? "text/event-stream" : null) },
    body: new ReadableStream({
      async start(controller) {
        const send = (event, data) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        send("thinking", { delta: "hmm " });
        await wait(60);
        send("thinking", { delta: "ok" });
        await wait(60);
        send("text", { delta: "Hello" });
        send("done", { text: "Hello", thinking: "hmm ok" });
        controller.close();
      },
    }),
  });
  try {
    const history = [{ role: "user", content: "hi" }];
    const res = await runAgentLoop({
      history, systemPrompt: "s", provider: "google", authToken: "T", enableTools: false, turnId: "t",
      signal: new AbortController().signal, apiUrl, sessionExecutedTools: new Set(),
      onUsage() {}, onThinking() {}, onAssistantMessage() {}, onStepChange() {}, executeToolCall: async () => "",
    });
    assert.equal(res.success, true);
    const reply = history.at(-1);
    assert.equal(reply.thinking, "hmm ok");
    assert.ok(reply.thinkingMs >= 100 && reply.thinkingMs < 2000, `thinkingMs ${reply.thinkingMs}`);
  } finally { globalThis.fetch = original; }
});

test("a non-streamed reply has thinking text but no duration", async () => {
  const fake = installFakeChat([{ text: "done", thinking: "quietly" }]);
  try {
    const history = [{ role: "user", content: "hi" }];
    await runAgentLoop({
      history, systemPrompt: "s", provider: "google", authToken: "T", enableTools: false, turnId: "t",
      signal: new AbortController().signal, apiUrl, sessionExecutedTools: new Set(),
      onUsage() {}, onThinking() {}, onAssistantMessage() {}, onStepChange() {}, executeToolCall: async () => "",
    });
    assert.equal(history.at(-1).thinking, "quietly");
    assert.equal("thinkingMs" in history.at(-1), false);
  } finally { fake.restore(); }
});
