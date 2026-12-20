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
