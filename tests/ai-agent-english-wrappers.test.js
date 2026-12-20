import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { TOOL_ERROR_HEADER, isCreatorInfoResult, toolErrorMessage } from "../public/src/components/ai-agent/core/model-context.js";
import { toolResultForModel, resultCardModelSummary, platformItemCardModelSummary, flashcardDeckModelSummary, generatedFileModelSummary } from "../public/src/components/ai-agent/ai-agent-result-cards.js";
import { creatorCardModelSummary } from "../public/src/components/ai-agent/ai-agent-creator-tools.js";
import { buildSummarizeResult } from "../public/src/shared/youtube-transcript.js";

test("toolErrorMessage strips the wrapper: old Arabic, new English, and plain text", () => {
  assert.equal(toolErrorMessage(`${TOOL_ERROR_HEADER} Quiz not found\nGuidance: check the arguments, fix them and retry.`), "Quiz not found");
  assert.equal(toolErrorMessage("[خطأ في تنفيذ الأداة]: لم يتم العثور\nتوجيه للنموذج: قم بفحص المعاملات"), "لم يتم العثور");
  assert.equal(toolErrorMessage("[Tool error]: no guidance line"), "no guidance line");
  assert.equal(toolErrorMessage("plain failure"), "plain failure");
  assert.equal(toolErrorMessage(undefined), "");
});

test("isCreatorInfoResult recognises the old Arabic and the new English header", () => {
  assert.ok(isCreatorInfoResult("معلومات مطوّر بصمجي:\nالاسم: x"));
  assert.ok(isCreatorInfoResult("  Basmagi creator info:\nName: x"));
  assert.ok(!isCreatorInfoResult("Quiz data — x"));
  assert.ok(!isCreatorInfoResult(null));
});

const itemCard = (extra = {}) => "[PLATFORM_ITEM_CARD]" + JSON.stringify({ kind: "quiz", id: "EX1", title: "Midterm", ...extra });

test("item-card summaries: English for the model, Arabic by default (export), unchanged for other text", () => {
  const en = platformItemCardModelSummary(itemCard(), { lang: "en" });
  assert.match(en, /^The quiz "Midterm" was created/);
  assert.doesNotMatch(en, /[\u0600-\u06FF]/);
  assert.match(platformItemCardModelSummary(itemCard({ existing: true }), { lang: "en" }), /already exists/);
  assert.match(platformItemCardModelSummary(itemCard()), /[\u0600-\u06FF]/);
  assert.equal(platformItemCardModelSummary("plain", { lang: "en" }), "plain");
  assert.equal(resultCardModelSummary("plain", { lang: "en" }), "plain");
  assert.equal(resultCardModelSummary(itemCard(), { lang: "en" }), en);
});

test("flashcard and generated-file summaries have an English form", () => {
  const deck = "[FLASHCARD_DECK]" + JSON.stringify({ title: "Cells", cards: [{ q: "a", a: "b" }, { q: "c", a: "d" }] });
  const out = flashcardDeckModelSummary(deck, { lang: "en" });
  if (out !== deck) assert.match(out, /deck of 2 review flashcards/);
  const card = "[GENERATED_FILE_CARD]" + JSON.stringify({ filename: "notes.pdf", content: "AAAA" });
  const en = generatedFileModelSummary(card, { lang: "en" });
  assert.match(en, /^The file "notes.pdf"/);
  assert.doesNotMatch(en, /[\u0600-\u06FF]/);
  assert.equal(generatedFileModelSummary("plain", { lang: "en" }), "plain");
});

test("toolResultForModel: English summary for cards, any other text unchanged", () => {
  assert.match(toolResultForModel(itemCard()), /^The quiz "Midterm" was created/);
  assert.equal(toolResultForModel("ok"), "ok");
  assert.equal(toolResultForModel(""), "");
  assert.equal(creatorCardModelSummary("plain", { lang: "en" }), "plain");
});

test("summarize_youtube result is English and no longer forces Arabic", () => {
  const out = buildSummarizeResult({ title: "T", channelTitle: "C", durationSeconds: 65 }, { available: false, reason: "no_captions" });
  assert.match(out, /^Video: T/);
  assert.match(out, /Reply in the language of the user's message/);
  assert.doesNotMatch(out, /بالعربية/);
});

test("notebook tool errors: the model reads English, the card shows Arabic", async () => {
  const { runNotebookTool } = await import("../public/src/features/notebook/notebook-agent-tools.js");
  const handle = { getCells: () => [{ type: "code", source: "a" }], setCells() {}, getRuntime: () => "matlab" };
  let err;
  try { await runNotebookTool({ name: "notebook_edit_cell", input: { cell: 9, source: "z" } }, { handle, runtime: "matlab" }); } catch (e) { err = e; }
  assert.ok(err, "expected an error");
  assert.match(err.agentMessage, /Invalid cell number/);
  assert.match(err.message, /Invalid cell number/);
  assert.match(err.userMessage, /رقم الخلية/);
});

test("a tool error card shows the Arabic message while the model gets the English one", async () => {
  const { runTurn } = await import("../public/src/components/ai-agent/core/turn-runner.js");
  const { serializeWireMessage } = await import("../public/src/components/ai-agent/core/chat-messages.js");
  const { installFakeChat } = await import("./helpers/fake-chat.js");
  const shown = [];
  const history = [{ role: "user", content: "edit it" }];
  const fake = installFakeChat([{ toolCalls: [{ id: "1", name: "edit_item", input: { x: 1 } }] }, { text: "sorry" }]);
  try {
    await runTurn({
      history, signal: new AbortController().signal, sessionExecutedTools: new Set(), pendingUndoNotes: [],
      settings: { provider: "google", model: "m", hasOwnKey: false, systemPrompt: "s", enableTools: true },
      auth: { isAdminAuthenticated: () => false, getAdminToken: () => null, isJwtExpired: () => false, getUserToken: async () => "T" },
      apiUrl: (p) => p, serializeWireMessage: (m) => serializeWireMessage(m, {}),
      onToolCall: async () => { throw Object.assign(new Error("لم يتم العثور على العنصر"), { agentMessage: "Item not found" }); },
      getAttachmentToolHandler: () => null, renderResultCard: () => null, renderCreatorCard: () => null, persist: async () => {},
      ui: { onThinking() {}, onAssistantMessage() {}, setStep() {}, resetToolGroup() {}, flushResultCards() {}, showError() {}, finish() {},
        addToolCard: () => ({ updateStatus: (status, data) => shown.push([status, data?.error]) }) },
    });
  } finally { fake.restore(); }
  assert.ok(shown.some(([status, error]) => status === "error" && /لم يتم العثور/.test(error)));
  const toolMsg = history.find((m) => m.role === "tool");
  assert.match(toolMsg.content, /^\[Tool error\]: Item not found/);
});
