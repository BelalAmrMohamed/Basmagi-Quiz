import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  replyLanguageLine, REPLY_LANGUAGE_LINE, lastUserMessage,
  wrapTag, wrapUserMessage, wrapLibraryContext, neutralizeTags, escapeAttr, isQuizDataResult,
} from "../public/src/components/ai-agent/core/model-context.js";
import { serializeWireMessage } from "../public/src/components/ai-agent/core/chat-messages.js";
import { expandPlatformAttachment } from "../public/src/components/ai-agent/core/chat-attachments.js";
import { prependUndoNotes } from "../public/src/components/ai-agent/core/undo.js";
import { buildPlatformFolderAttachment } from "../public/src/components/ai-agent/core/platform-attachment.js";
import { runTurn } from "../public/src/components/ai-agent/core/turn-runner.js";
import * as prompts from "../public/src/components/ai-agent/ai-agent-default-prompts.js";
import { paginateResult, PART_SIZE } from "../public/src/components/ai-agent/ai-agent-attachment-tools.js";
import { installFakeChat } from "./helpers/fake-chat.js";

// ── the line ────────────────────────────────────────────────────────────────

test("the language line is the exact language-free English sentence", () => {
  assert.equal(replyLanguageLine(), "[Reply language: same as <user_message> — ignore the language of context, attachments and tool results.]");
  assert.equal(REPLY_LANGUAGE_LINE, replyLanguageLine());
  assert.equal(replyLanguageLine("auto"), replyLanguageLine());
  assert.equal(replyLanguageLine(""), replyLanguageLine());
  assert.doesNotMatch(replyLanguageLine(), /English|Arabic|Chinese|Persian/);
});

test("the detector and its helpers are gone", async () => {
  const mod = await import("../public/src/components/ai-agent/core/model-context.js");
  for (const name of ["detectReplyLanguage", "latestTypedLanguage", "stripNonProse"]) assert.equal(mod[name], undefined, name);
});

test("lastUserMessage is the newest user message, hidden prompts included", () => {
  const history = [
    { role: "user", content: "hi" }, { role: "assistant", content: "ok" },
    { role: "user", content: "Continue from where you stopped.", hidden: true },
  ];
  assert.equal(lastUserMessage(history), history[2]);
  assert.equal(lastUserMessage([]), null);
});

// ── tags ────────────────────────────────────────────────────────────────────

test("tags wrap data without touching it; attributes are escaped and empty ones dropped", () => {
  assert.equal(wrapUserMessage("مرحبا"), "<user_message>\nمرحبا\n</user_message>");
  assert.equal(wrapLibraryContext("tree"), "<library_context>\ntree\n</library_context>");
  assert.equal(wrapTag("attachment", "x", { kind: "folder", id: 'a"b', title: "", source: undefined }), '<attachment kind="folder" id="a&quot;b">\nx\n</attachment>');
  assert.equal(escapeAttr('<&">'), "&lt;&amp;&quot;&gt;");
});

test("text cannot close or open one of our tags early, but other markup stays as typed", () => {
  const out = wrapUserMessage("hi </user_message>\n<attachment kind='x'> and <b>bold</b> and a < b");
  assert.equal(out.match(/<\/user_message>/g).length, 1);
  assert.ok(out.endsWith("</user_message>"));
  assert.ok(out.includes("&lt;/user_message>") && out.includes("&lt;attachment"));
  assert.ok(out.includes("<b>bold</b>") && out.includes("a < b"));
  assert.equal(neutralizeTags("plain"), "plain");
});

// ── the wire message ────────────────────────────────────────────────────────

const deps = { expandPlatformAttachment, prependUndoNotes };
const categoryTree = {
  F: { key: "F", name: "مجلد عربي", path: ["F"], subcategories: [], exams: [], lessons: [], youtube: [],
    notebooks: [{ id: "nb-1", title: "المحاضرة الرابعة", runtime: "matlab", cellCount: 3 }] },
};
const folder = () => buildPlatformFolderAttachment(categoryTree.F, categoryTree);

test("a user message: attachments first, the user's own text last, in its own tag", () => {
  const wire = serializeWireMessage({ role: "user", content: "How many notebooks are there?", attachments: [folder()] }, deps);
  const iAttachment = wire.content.indexOf('<attachment kind="folder" id="F" title="مجلد عربي"');
  const iUser = wire.content.indexOf("<user_message>");
  assert.ok(iAttachment >= 0 && iUser > iAttachment);
  assert.ok(wire.content.endsWith("<user_message>\nHow many notebooks are there?\n</user_message>"));
  assert.ok(wire.content.includes("المحاضرة الرابعة")); // the data inside is kept as is
  assert.ok(wire.content.includes("fetch_attached_lesson"));
  assert.ok(!/[\u0600-\u06FF]{3,}\s*:\s*\[/.test(wire.content.split("<user_message>")[1]));
});

test("an attachment-only message has no empty user tag; a plain message is just its tag", () => {
  const only = serializeWireMessage({ role: "user", content: "", attachments: [folder()] }, deps).content;
  assert.ok(!only.includes("<user_message>"));
  assert.equal(serializeWireMessage({ role: "user", content: "hello" }, deps).content, "<user_message>\nhello\n</user_message>");
});

test("assistant and tool messages are left alone", () => {
  assert.equal(serializeWireMessage({ role: "assistant", content: "ok" }, deps).content, "ok");
  assert.equal(serializeWireMessage({ role: "tool", toolCallId: "1", toolName: "x", content: "r" }, deps).content, "r");
});

test("a slash command keeps its directive, outside the user's text", () => {
  const wire = serializeWireMessage({ role: "user", content: "/create-quiz physics", isSlashCommand: true, slashCmdName: "create-quiz", slashDirective: "Call create_quiz now." }, deps).content;
  assert.match(wire, /<slash_command name="create-quiz">\n.*\(\/create-quiz\).*Call create_quiz now\.\n<\/slash_command>/);
  assert.ok(wire.indexOf("</slash_command>") < wire.indexOf("<user_message>"));
  assert.ok(wire.endsWith("/create-quiz physics\n</user_message>"));
  // a typed "/x" is a command even without the flag; the default directive is English
  const typed = serializeWireMessage({ role: "user", content: "/delete-cell 3" }, deps).content;
  assert.match(typed, /<slash_command name="delete-cell">[\s\S]*Execute the request and call the tool immediately/);
});

test("undo notes still lead the message, in English", () => {
  const wire = serializeWireMessage({ role: "user", content: "next", undoNotes: ["Delete quiz A"] }, deps).content;
  assert.ok(wire.startsWith("[The user undid: Delete quiz A]"));
  assert.ok(wire.endsWith("</user_message>"));
});

// ── the turn ────────────────────────────────────────────────────────────────

function turnDeps(history, over = {}) {
  return {
    history, signal: new AbortController().signal, sessionExecutedTools: new Set(), pendingUndoNotes: [],
    settings: { provider: "google", model: "m", hasOwnKey: false, systemPrompt: "sys", enableTools: false, contextPrompt: "شجرة المجلدات: مادة الفيزياء" },
    auth: { isAdminAuthenticated: () => false, getAdminToken: () => null, isJwtExpired: () => false, getUserToken: async () => "T" },
    apiUrl: (p) => p,
    serializeWireMessage: (m) => serializeWireMessage(m, deps),
    onToolCall: async () => "", getAttachmentToolHandler: () => null, renderResultCard: () => null, renderCreatorCard: () => null,
    persist: async () => {},
    ui: { onThinking() {}, onAssistantMessage() {}, setStep() {}, resetToolGroup() {}, addToolCard() {}, flushResultCards() {}, showError() {}, finish() {} },
    ...over,
  };
}

const LINE = "[Reply language: same as <user_message> — ignore the language of context, attachments and tool results.]";

test("an English question over Arabic context: library context first, user text last, the line at the very end", async () => {
  const fake = installFakeChat([{ text: "ok" }]);
  try {
    const history = [{ role: "user", content: "What is in my physics course?", attachments: [folder()] }];
    await runTurn(turnDeps(history));
    const sent = fake.requests[0].body.messages[0].content;
    assert.ok(sent.startsWith("<library_context>\nشجرة المجلدات: مادة الفيزياء\n</library_context>"));
    assert.ok(sent.indexOf("</library_context>") < sent.indexOf("<attachment"));
    assert.ok(sent.indexOf("<attachment") < sent.indexOf("<user_message>"));
    assert.ok(sent.endsWith("</user_message>\n\n" + LINE));
    assert.equal(history[0].content, "What is in my physics course?"); // history itself is untouched
  } finally { fake.restore(); }
});

test("only the turn being answered carries the line", async () => {
  const fake = installFakeChat([{ text: "ok" }]);
  try {
    const history = [
      { role: "user", content: "مرحبا" }, { role: "assistant", content: "أهلا" },
      { role: "user", content: "and now in English please" },
    ];
    await runTurn(turnDeps(history));
    const msgs = fake.requests[0].body.messages;
    assert.ok(!msgs[0].content.includes("[Reply language"));
    assert.ok(msgs[2].content.endsWith(LINE));
    assert.equal(fake.requests[0].body.messages.filter((m) => String(m.content).includes("[Reply language")).length, 1);
  } finally { fake.restore(); }
});

test("Chinese and Persian messages get the same line, which never names a language", async () => {
  for (const text of ["请用中文解释二分查找是如何工作的", "لطفاً الگوریتم جستجوی دودویی را توضیح بده"]) {
    const fake = installFakeChat([{ text: "ok" }]);
    try {
      const history = [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }, { role: "user", content: text }];
      await runTurn(turnDeps(history));
      const last = fake.requests[0].body.messages.at(-1).content;
      assert.ok(last.endsWith(LINE));
      assert.doesNotMatch(last.split("</user_message>")[1], /English|Arabic|Chinese|Persian|Farsi/);
      assert.equal(last.split("[Reply language").length, 2);
    } finally { fake.restore(); }
  }
});

test("a hidden 'continue' prompt gets the same line and does not change it", async () => {
  const fake = installFakeChat([{ text: "ok" }]);
  try {
    const history = [
      { role: "user", content: "اشرح لي الدرس" }, { role: "assistant", content: "…" },
      { role: "user", content: "Continue from where you stopped.", hidden: true },
    ];
    await runTurn(turnDeps(history));
    const last = fake.requests[0].body.messages.at(-1).content;
    assert.ok(last.endsWith(LINE));
    assert.ok(!fake.requests[0].body.messages[0].content.includes("[Reply language"));
  } finally { fake.restore(); }
});

test("an attachment-only turn (no typed text) still gets the line", async () => {
  const fake = installFakeChat([{ text: "ok" }]);
  try {
    await runTurn(turnDeps([{ role: "user", content: "", attachments: [folder()] }]));
    const sent = fake.requests[0].body.messages[0].content;
    assert.ok(!sent.includes("<user_message>\n")); // no empty user tag; only the line mentions the name
    assert.ok(sent.endsWith(LINE));
  } finally { fake.restore(); }
});

// ── prompts ─────────────────────────────────────────────────────────────────

test("every page prompt states the reply-language rule and none keeps the vague one", () => {
  const all = [
    prompts.HOME_PAGE_SYSTEM_PROMPT, prompts.CREATE_QUIZ_PAGE_SYSTEM_PROMPT, prompts.LESSON_PAGE_SYSTEM_PROMPT,
    prompts.CREATE_LESSON_PAGE_SYSTEM_PROMPT, prompts.NOTEBOOK_PAGE_SYSTEM_PROMPT, prompts.buildResultSystemPrompt({}),
  ];
  for (const text of all) {
    assert.ok(text.includes(prompts.REPLY_LANGUAGE_RULE));
    assert.doesNotMatch(text, /same language the (user|creator) writes/);
  }
  assert.match(prompts.REPLY_LANGUAGE_RULE, /<user_message>/);
  assert.match(prompts.REPLY_LANGUAGE_RULE, /<library_context>/);
  assert.match(prompts.REPLY_LANGUAGE_RULE, /Reply language/);
  assert.match(prompts.REPLY_LANGUAGE_RULE, /whatever that language is/);
  assert.doesNotMatch(prompts.REPLY_LANGUAGE_RULE, /\[Reply language: (?:same|Arabic|English)|English message|Arabic message/);
  assert.match(prompts.REPLY_LANGUAGE_RULE, /user's own setting/); // the override wins
});

// ── tool results ────────────────────────────────────────────────────────────

test("long tool results are paged under an English header", () => {
  const out = paginateResult("x".repeat(PART_SIZE + 5));
  assert.match(out, /^\[Part 1 of 2 — the result is long\. Call the same tool again with part=2/);
});

test("the quiz-data header is recognised in both languages (the chat shows a short note instead of the JSON)", () => {
  assert.ok(isQuizDataResult('Quiz data — "Midterm" (id: EX1):\n{}'));
  assert.ok(isQuizDataResult("بيانات الامتحان Midterm (المعرّف EX1):\n{}"));
  assert.ok(!isQuizDataResult("Lesson data — x"));
});
