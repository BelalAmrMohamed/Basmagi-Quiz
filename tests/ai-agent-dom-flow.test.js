import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./helpers/fake-dom.js";
import { installFakeChat } from "./helpers/fake-chat.js";

const dom = installFakeDom();
const { createMessageRenderer } = await import("../public/src/components/ai-agent/core/chat-rendering.js");
const { createThinkingFlow } = await import("../public/src/components/ai-agent/core/thinking-flow.js");
const { createHistoryView } = await import("../public/src/components/ai-agent/core/history-view.js");
const { runTurn } = await import("../public/src/components/ai-agent/core/turn-runner.js");
const { serializeWireMessage, toPersistedMessages } = await import("../public/src/components/ai-agent/core/chat-messages.js");
const { createToolCallCard } = await import("../public/src/components/ai-agent/components/tool-call-card.js");
const { attachmentsFromPersisted, createAttachmentHydrator, resolvePlatformRefFromManifest } = await import("../public/src/components/ai-agent/core/attachment-refs.js");
const { buildPlatformFolderAttachment } = await import("../public/src/components/ai-agent/core/platform-attachment.js");
const { buildPreviewLoading } = await import("../public/src/components/ai-agent/ai-agent-attachment-preview.js").catch(() => ({}));
const { document } = dom;

const detectDirection = (t) => (/[\u0600-\u06FF]/.test(String(t)) ? "rtl" : "ltr");
const escapeText = (t) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function makeChat() {
  const messagesEl = document.createElement("div");
  messagesEl.className = "ai-agent-messages";
  const previews = [];
  const renderer = createMessageRenderer({
    document, messagesEl, renderMarkdown: escapeText, decorateMessageTokens() {}, getPageActions: () => [], getQuickAccessMentionDefinitions: () => [],
    pageKey: "home", options: {}, openAttachmentPreviewModal: (att) => previews.push(att), iconForAttachment: () => "", addCopyButton() {}, addSpeakButton() {}, addEditButton() {},
    onBranchConversation: null, resetErrorDedup() {},
  });
  return { messagesEl, renderer, previews };
}
const blocks = (el) => el.querySelectorAll(".ai-agent-thinking");
const labelOf = (block) => block.querySelector(".ai-agent-thinking-label").textContent;

function withClock(fn) {
  const real = Date.now;
  const clock = { t: 1_700_000_000_000, advance(ms) { clock.t += ms; } };
  Date.now = () => clock.t;
  return Promise.resolve(fn(clock)).finally(() => { Date.now = real; });
}
function manualTimers() {
  const timers = new Map(); let id = 0;
  return {
    setIntervalFn: (fn) => { timers.set(++id, fn); return id; },
    clearIntervalFn: (i) => timers.delete(i),
    tick: () => [...timers.values()].forEach((fn) => fn()),
    get active() { return timers.size; },
  };
}

test("live thinking: label counts whole seconds once a second, stops when the step finishes, then shows the sum", () => withClock((clock) => {
  const { renderer, messagesEl } = makeChat();
  const timers = manualTimers();
  const flow = createThinkingFlow({ appendThinkingBlock: renderer.appendThinkingBlock, updateThinkingBlock: renderer.updateThinkingBlock, ...timers });
  flow.begin("thinking about it", "ltr");
  const block = blocks(messagesEl)[0];
  assert.equal(labelOf(block), "Thinking…");
  assert.equal(timers.active, 1);
  clock.advance(12_400); timers.tick();
  assert.equal(labelOf(block), "Thinking… 12s");
  flow.stream("still thinking, more text", "ltr", true); // a streamed update does not restart the clock
  assert.equal(labelOf(block), "Thinking… 12s");
  flow.finish("ltr", "final thought");
  assert.equal(timers.active, 0);
  assert.equal(flow.ticking, false);
  assert.equal(labelOf(block), "Thought for 12s");
  clock.advance(5000); timers.tick();
  assert.equal(labelOf(block), "Thought for 12s"); // stopped
  assert.equal(block.open, false);
}));

test("live thinking in an Arabic turn: Arabic digits in the label", () => withClock((clock) => {
  const { renderer, messagesEl } = makeChat();
  const timers = manualTimers();
  const flow = createThinkingFlow({ appendThinkingBlock: renderer.appendThinkingBlock, updateThinkingBlock: renderer.updateThinkingBlock, ...timers });
  flow.begin("أفكر", "rtl");
  clock.advance(12_000); timers.tick();
  assert.equal(labelOf(blocks(messagesEl)[0]), "يفكر… ١٢ث");
}));

test("reduced motion: the live label stays static (no counting)", () => withClock((clock) => {
  document.documentElement.dataset.motion = "reduced";
  try {
    const { renderer, messagesEl } = makeChat();
    const timers = manualTimers();
    const flow = createThinkingFlow({ appendThinkingBlock: renderer.appendThinkingBlock, updateThinkingBlock: renderer.updateThinkingBlock, ...timers });
    flow.begin("x", "ltr");
    clock.advance(30_000); timers.tick();
    assert.equal(labelOf(blocks(messagesEl)[0]), "Thinking…");
  } finally { delete document.documentElement.dataset.motion; }
}));

test("several steps write into ONE block; the divider between sections numbers the steps; the total adds up", () => withClock((clock) => {
  const { renderer, messagesEl } = makeChat();
  const timers = manualTimers();
  const flow = createThinkingFlow({ appendThinkingBlock: renderer.appendThinkingBlock, updateThinkingBlock: renderer.updateThinkingBlock, ...timers });
  for (const [i, ms] of [3000, 4000, 5000].entries()) {
    flow.newStep();
    flow.begin(`step ${i + 1} text`, "ltr");
    clock.advance(ms);
    flow.finish("ltr");
  }
  const all = blocks(messagesEl);
  assert.equal(all.length, 1);
  const sections = all[0].querySelectorAll(".ai-agent-thinking-step");
  assert.deepEqual(sections.map((s) => s.textContent), ["step 1 text", "step 2 text", "step 3 text"]);
  assert.deepEqual(sections.map((s) => s.dataset.stepLabel), [undefined, "Step 2", "Step 3"]);
  assert.equal(labelOf(all[0]), "Thought for 12s");
  flow.newTurn();
  flow.begin("next turn", "ltr");
  assert.equal(blocks(messagesEl).length, 2); // a new user turn starts a new block
}));

test("a step's time is counted again as live in the second step: label shows previous total plus the running step", () => withClock((clock) => {
  const { renderer, messagesEl } = makeChat();
  const timers = manualTimers();
  const flow = createThinkingFlow({ appendThinkingBlock: renderer.appendThinkingBlock, updateThinkingBlock: renderer.updateThinkingBlock, ...timers });
  flow.begin("a", "ltr"); clock.advance(10_000); flow.finish("ltr");
  flow.newStep(); flow.begin("b", "ltr"); clock.advance(3_000); timers.tick();
  assert.equal(labelOf(blocks(messagesEl)[0]), "Thinking… 13s");
}));

test("runTurn across several agent steps (real loop, scripted model) draws ONE thinking block", async () => {
  const { renderer, messagesEl } = makeChat();
  const flow = createThinkingFlow({ appendThinkingBlock: renderer.appendThinkingBlock, updateThinkingBlock: renderer.updateThinkingBlock });
  let state = 0; // mirrors the chat's wiring of the ui callbacks
  const history = [{ role: "user", content: "compare my quizzes" }];
  const fake = installFakeChat([
    { thinking: "first: list the quizzes", toolCalls: [{ id: "1", name: "search_library", input: {} }] },
    { thinking: "second: compare them", toolCalls: [{ id: "2", name: "search_library", input: {} }] },
    { thinking: "third: write the answer", text: "Here is the comparison." },
  ]);
  try {
    flow.newTurn();
    await runTurn({
      history, signal: new AbortController().signal, sessionExecutedTools: new Set(), pendingUndoNotes: [],
      settings: { provider: "google", model: "m", hasOwnKey: false, systemPrompt: "s", enableTools: true },
      auth: { isAdminAuthenticated: () => false, getAdminToken: () => null, isJwtExpired: () => false, getUserToken: async () => "T" },
      apiUrl: (p) => p, serializeWireMessage: (m) => serializeWireMessage(m, {}),
      onToolCall: async (tc) => `result ${tc.id}`, getAttachmentToolHandler: () => null, renderResultCard: () => null, renderCreatorCard: () => null,
      persist: async () => {},
      ui: {
        onThinking: (thinking) => { if (flow.state === 0) flow.begin(thinking, "ltr"); if (flow.state === 1) flow.finish("ltr", thinking); },
        onAssistantMessage: (text) => { renderer.appendMessage("assistant", text); flow.align(detectDirection(text)); },
        setStep() {}, resetToolGroup: () => flow.newStep(), addToolCard: () => ({ updateStatus() {} }), flushResultCards() {}, showError(m) { throw new Error(m); }, finish() {},
      },
    });
  } finally { fake.restore(); flow.dispose(); }
  const all = blocks(messagesEl);
  assert.equal(all.length, 1);
  const sections = all[0].querySelectorAll(".ai-agent-thinking-step").map((s) => s.textContent);
  assert.deepEqual(sections, ["first: list the quizzes", "second: compare them", "third: write the answer"]);
  assert.equal(history.at(-1).content, "Here is the comparison.");
  assert.equal(messagesEl.querySelectorAll(".ai-agent-msg--assistant").length, 1);
});

// ── loadConversation / loadBranch rendering ─────────────────────────────────
const storedChat = () => [
  { role: "user", content: "اشرح الدرس" },
  { role: "assistant", content: "", thinking: "نبدأ بقراءة الدرس", thinkingMs: 4000, toolCalls: [{ id: "c1", name: "fetch_attached_lesson", input: { id: "L1" } }] },
  { role: "tool", toolName: "fetch_attached_lesson", toolCallId: "c1", content: "Lesson data — x" },
  { role: "assistant", content: "هذا هو الشرح", thinking: "ثم أكتب الشرح", thinkingMs: 2000 },
  { role: "user", content: "and in English?" },
  { role: "assistant", content: "Sure.", thinking: "translate", thinkingMs: 1000 },
];
function viewFor(chat) {
  return createHistoryView({
    document, messagesEl: chat.messagesEl, appendMessage: chat.renderer.appendMessage, buildThinkingBlock: chat.renderer.buildThinkingBlock,
    updateThinkingBlock: chat.renderer.updateThinkingBlock, addToolToBlock: chat.renderer.addToolToBlock,
    createToolCallCard, renderResultCard: () => null, renderCreatorCard: () => null, appendResultCardsGroup() {}, detectDirection,
  });
}
test("a reopened chat draws one thinking block per turn, in the right place, with the summed time and numbered steps", () => {
  const chat = makeChat();
  viewFor(chat).render(storedChat());
  const all = blocks(chat.messagesEl);
  assert.equal(all.length, 2);
  assert.equal(all[0].dir, "rtl");
  assert.equal(labelOf(all[0]), "فكّر لمدة ٦ ث · أداة واحدة");
  assert.deepEqual(all[0].querySelectorAll(".ai-agent-thinking-step").map((s) => s.dataset.stepLabel), [undefined, "الخطوة 2"]);
  assert.equal(all[1].dir, "ltr");
  assert.equal(labelOf(all[1]), "Thought for 1s");
  assert.equal(all[0].querySelectorAll(".ai-agent-tool-card").length, 1);
  assert.equal(all[0].open, false);
  const userBubbles = chat.messagesEl.querySelectorAll(".ai-agent-msg--user");
  assert.equal(userBubbles.length, 2);
});

test("a branch (edit) renders exactly like a stored chat: same blocks, same tool cards", () => {
  const a = makeChat(); viewFor(a).render(storedChat());
  const b = makeChat(); viewFor(b).render(storedChat().map((m) => ({ ...m }))); // the branch path uses the same renderer
  assert.equal(b.messagesEl.innerHTML, a.messagesEl.innerHTML);
  assert.equal(blocks(b.messagesEl).length, 2);
});

test("a tool error is shown without the model-facing wrapper in a reopened chat", () => {
  const chat = makeChat();
  viewFor(chat).render([
    { role: "user", content: "x" },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "edit_item", input: {} }] },
    { role: "tool", toolName: "edit_item", toolCallId: "c1", isError: true, content: "[Tool error]: Item not found\nGuidance: check the arguments, fix them and retry." },
  ]);
  const html = chat.messagesEl.innerHTML;
  assert.ok(html.includes("Item not found"));
  assert.ok(!html.includes("Guidance:"));
});

// ── attachment stubs, chips, hydration on load ──────────────────────────────
const treeOf = () => ({ F: { key: "F", name: "Physics", path: ["F"], subcategories: [], exams: [], lessons: [], youtube: [], notebooks: [{ id: "nb-1", title: "L1", runtime: "matlab", cellCount: 3 }] } });
test("restored attachment cards: stubs render, the unavailable chip appears after hydration and clears again, clicks open the preview", async () => {
  const chat = makeChat();
  const t = treeOf();
  const saved = toPersistedMessages([{ role: "user", content: "see", attachments: [buildPlatformFolderAttachment(t.F, t), { kind: "lesson", id: "gone", title: "Old lesson", source: "platform", itemType: "lesson" }] }]);
  const history = [{ ...saved[0], attachments: attachmentsFromPersisted(saved[0]) }];
  chat.renderer.appendMessage("user", "see", history[0].attachments, 0);
  const cards = () => chat.messagesEl.querySelectorAll(".ai-agent-msg-attachment");
  assert.equal(cards().length, 2);
  assert.equal(cards()[0].querySelector(".ai-agent-msg-attachment-flag"), null); // a stub: nothing is claimed yet
  const hydrator = createAttachmentHydrator({ resolvePlatform: async (ref) => resolvePlatformRefFromManifest(ref, { categoryTree: t, examList: [] }) });
  await hydrator.hydrateAll(history);
  chat.renderer.syncAttachmentCards(history);
  assert.equal(cards()[0].querySelector(".ai-agent-msg-attachment-flag"), null);
  const chip = cards()[1].querySelector(".ai-agent-msg-attachment-flag");
  assert.equal(chip.textContent, "غير متاح");
  assert.equal(cards()[1].dataset.hydration, "missing");
  assert.equal(cards()[1].classList.contains("is-unavailable"), true);
  chat.renderer.syncAttachmentCards(history); // syncing twice does not stack chips
  assert.equal(cards()[1].querySelectorAll(".ai-agent-msg-attachment-flag").length, 1);
  history[0].attachments[1].hydration = "ready"; // the item came back
  chat.renderer.syncAttachmentCards(history);
  assert.equal(cards()[1].querySelector(".ai-agent-msg-attachment-flag"), null);
  assert.equal(cards()[1].classList.contains("is-unavailable"), false);
  await cards()[0].click();
  assert.equal(chat.previews[0], history[0].attachments[0]);
});

test("the preview loading state is a polite busy region with a spinner and skeleton lines", { skip: !buildPreviewLoading }, () => {
  const box = buildPreviewLoading();
  assert.equal(box.getAttribute("aria-busy"), "true");
  assert.equal(box.getAttribute("role"), "status");
  assert.ok(box.querySelector(".ai-att-loading-spinner"));
  assert.equal(box.querySelectorAll(".ai-att-skeleton-line").length, 3);
  assert.equal(box.querySelector(".ai-att-loading-text").textContent, "جارِ تحميل المحتوى…");
});

// No dom.restore(): node --test runs each file in its own process, and some imported modules keep timers that read `document`.
