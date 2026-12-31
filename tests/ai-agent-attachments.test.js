import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { HYDRATION, REF_SUMMARY_MAX, attachmentsFromPersisted, createAttachmentHydrator, hydrationNote, listPlatformRefs, matchRefByKindAndTitle, needsHydration, normalizeTitle, resolvePlatformRefFromManifest, toAttachmentRef, toPersistedAttachments, treeFingerprint, CHANGED_SINCE_ATTACH_HINT, CHANGED_SINCE_ATTACH_NOTE, attachmentChangedSinceAttach } from "../public/src/components/ai-agent/core/attachment-refs.js";
import { toPersistedMessages, serializeWireMessage } from "../public/src/components/ai-agent/core/chat-messages.js";
import { expandPlatformAttachment, describeAttachment } from "../public/src/components/ai-agent/core/chat-attachments.js";
import { buildPlatformFolderAttachment, findNodeInAttachments, collectLeafNodes, buildPlatformCourseAttachment, countAttachmentTree, findAttachmentNode, treeCountFacts, nodeToAttachment } from "../public/src/components/ai-agent/core/platform-attachment.js";
import { collectConversationAttachments, findSupersededTreeAttachments } from "../public/src/components/ai-agent/core/turn-runner.js";
import { prependUndoNotes } from "../public/src/components/ai-agent/core/undo.js";
import { formatBytes, friendlyType, parseFacts, pageHrefFor } from "../public/src/components/ai-agent/ai-agent-attachment-preview.js";
import { paginateResult, extractSearchPieces, findSnippets, PART_SIZE } from "../public/src/components/ai-agent/ai-agent-attachment-tools.js";
import { pruneToolResults, truncateStoredResult, STORED_RESULT_NOTE, STORED_RESULT_LIMIT, STORED_RESULT_KEEP, PRUNABLE_TOOL_RESULTS } from "../public/src/components/ai-agent/core/stored-results.js";
import { isQuizDataResult } from "../public/src/components/ai-agent/core/model-context.js";
import { runSubagent } from "../public/src/components/ai-agent/core/subagent.js";
import { extractImageRefs, pickImage, toWireWithImages } from "../public/src/components/ai-agent/core/image-view.js";
import { buildAskRecord } from "../public/src/components/ai-agent/components/ask-summary.js";
import { handleCreateFileToolCall, handleCreatePdfToolCall, sanitizeGeneratedFilename } from "../public/src/components/ai-agent/core/file-tools.js";
import { createGeneratedFileCardResult, resultCardModelSummary } from "../public/src/components/ai-agent/ai-agent-result-cards.js";
import { generateMarkdownPdf, parseMarkdownBlocks } from "../api/ai-agent/_pdfMarkdown.js";

// ── ai-agent-attachment-refs ──
{
// Shaped like quizManifest.js's categoryTree / examList.
const categoryTree = {
  Course: {
    key: "Course", name: "Course", path: ["Course"],
    subcategories: ["Course/Codes"],
    exams: [{ id: "EX1", dbId: "db-1", title: "Midterm", questionCount: 20 }],
    lessons: [{ id: "les-1", slug: "intro", title: "Intro", sectionCount: 4, description: "Basics" }, { id: "les-2", title: "Locked", passwordProtected: true }],
    notebooks: [], youtube: [],
  },
  "Course/Codes": {
    key: "Course/Codes", name: "Codes", path: ["Course", "Codes"], parent: "Course",
    subcategories: [], exams: [], lessons: [],
    notebooks: [
      { id: "nb-1", title: "Lecture 4", runtime: "matlab", cellCount: 12 },
      { id: "nb-2", title: "Lecture 5", runtime: "matlab", cellCount: 8 },
    ],
    youtube: [{ itemType: "youtube_video", id: "yt-1", title: "Cropping", youtubeId: "dQw4w9WgXcQ", durationSeconds: 125, channelTitle: "Ch" }],
  },
};
const examList = [{ id: "EX1", dbId: "db-1", title: "Midterm", questionCount: 20 }];
const manifest = { categoryTree, examList };

const folderAtt = () => buildPlatformFolderAttachment(categoryTree["Course/Codes"], categoryTree);
const roundTrip = (messages) => JSON.parse(JSON.stringify(toPersistedMessages(messages)));

// ── persisting ──────────────────────────────────────────────────────────────

test("a platform attachment is stored as a light reference, never its payload", () => {
  const ref = toAttachmentRef(folderAtt());
  assert.deepEqual(ref, { kind: "folder", id: "Course/Codes", title: "Codes", source: "platform", summary: folderAtt().summary, fp: treeFingerprint(folderAtt().payload.tree) });
  assert.match(ref.fp, /^[0-9a-f]{8}$/); // 8 chars: references stay small
  assert.equal("payload" in ref, false);
  const quiz = toAttachmentRef({ kind: "quiz", id: "EX1", dbId: "db-1", title: "Midterm", source: "platform", summary: "عدد الأسئلة: 20", payload: { questions: new Array(500).fill("q") } });
  assert.deepEqual(quiz, { kind: "quiz", id: "EX1", dbId: "db-1", title: "Midterm", source: "platform", summary: "عدد الأسئلة: 20" });
  const nb = toAttachmentRef({ kind: "lesson", itemType: "notebook", id: "nb-1", title: "L4", source: "platform", payload: { content: "x" } });
  assert.equal(nb.itemType, "notebook");
});

test("a long summary is capped; an empty one is omitted", () => {
  const ref = toAttachmentRef({ kind: "lesson", id: "l", title: "T", summary: "x".repeat(5000) });
  assert.equal(ref.summary.length, REF_SUMMARY_MAX);
  assert.equal("summary" in toAttachmentRef({ kind: "lesson", id: "l", title: "T", summary: "" }), false);
});

test("a file keeps its name, type and size but never its bytes", () => {
  const ref = toAttachmentRef({ kind: "file", name: "a.pdf", mimeType: "application/pdf", base64: "A".repeat(4096) });
  assert.deepEqual(ref, { kind: "file", name: "a.pdf", mimeType: "application/pdf", sizeBytes: 3072 });
  assert.equal(toAttachmentRef({ kind: "file" }), null);
  assert.equal(toAttachmentRef(null), null);
  assert.equal(toAttachmentRef({ kind: "weird", title: "x" }), null);
});

test("every attachment of a message survives, in order, and the flat fields of the first stay", () => {
  const [stored] = roundTrip([{
    role: "user", content: "hi",
    attachments: [folderAtt(), { kind: "quiz", id: "EX1", title: "Midterm", source: "platform", payload: { questions: [1] } }, { kind: "file", name: "n.txt", base64: "AAAA" }],
  }]);
  assert.deepEqual(stored.attachments.map((a) => a.kind), ["folder", "quiz", "file"]);
  assert.equal(stored.attachments[0].id, "Course/Codes");
  assert.equal(stored.attachmentName, "Codes");
  assert.equal(stored.attachmentKind, "folder");
  assert.ok(!JSON.stringify(stored).includes("payload"));
  assert.ok(!JSON.stringify(stored).includes("AAAA"));
});

test("a stored folder message is far smaller than the folder it references", () => {
  const big = { ...folderAtt(), payload: { tree: Array.from({ length: 400 }, (_, i) => ({ kind: "notebook", id: `n${i}`, title: `Notebook number ${i}` })) } };
  const live = JSON.stringify(big).length;
  const stored = JSON.stringify(toPersistedMessages([{ role: "user", content: "q", attachments: [big] }])).length;
  assert.ok(live > 15000);
  assert.ok(stored < 600, `stored ${stored} bytes`);
});

test("a message without attachments gets no attachments field; hidden messages are skipped", () => {
  const out = toPersistedMessages([{ role: "user", content: "a" }, { role: "user", content: "b", hidden: true }]);
  assert.equal(out.length, 1);
  assert.equal("attachments" in out[0], false);
});

// ── loading ─────────────────────────────────────────────────────────────────

test("references come back as pending stubs; a file needs no lookup", () => {
  const stored = roundTrip([{ role: "user", content: "x", attachments: [folderAtt(), { kind: "file", name: "n.txt", mimeType: "text/plain", base64: "AAAA" }] }])[0];
  const [folder, file] = attachmentsFromPersisted(stored);
  assert.equal(folder.hydration, HYDRATION.PENDING);
  assert.equal(folder.id, "Course/Codes");
  assert.equal(folder.payload, undefined);
  assert.equal(file.kind, "file");
  assert.equal(file.hydration, undefined);
  assert.equal(file.base64, undefined);
});

test("a chat saved before references existed comes back from the flat fields, as a legacy stub", () => {
  const [att] = attachmentsFromPersisted({ attachmentName: "Lecture 4", attachmentKind: "lesson", attachmentItemType: "notebook", attachmentSummary: "عدد الخلايا: 12" });
  assert.deepEqual(att, { kind: "lesson", itemType: "notebook", title: "Lecture 4", summary: "عدد الخلايا: 12", hydration: "pending", legacy: true });
  const [file] = attachmentsFromPersisted({ attachmentName: "a.png" });
  assert.deepEqual(file, { kind: "file", name: "a.png" });
  assert.deepEqual(attachmentsFromPersisted({}), []);
  assert.deepEqual(attachmentsFromPersisted(null), []);
});

test("hydration notes", () => {
  assert.equal(hydrationNote({ hydration: "missing" }), "المحتوى لم يعد متاحًا");
  assert.equal(hydrationNote({ hydration: "unmatched" }), "أعد إرفاق العنصر لعرض محتواه");
  assert.equal(hydrationNote({ hydration: "ready" }), "");
  assert.equal(hydrationNote({}), "");
});

// ── matching old chats ──────────────────────────────────────────────────────

test("kind + title matching ignores case, spaces and Arabic diacritics, and refuses to guess", () => {
  assert.equal(normalizeTitle("  Lecture   4 "), "lecture 4");
  assert.equal(normalizeTitle("مُحَاضَرة"), normalizeTitle("محاضرة"));
  const candidates = [
    { kind: "folder", id: "a", title: "Codes" }, { kind: "folder", id: "b", title: "Other" },
    { kind: "lesson", itemType: "notebook", id: "n1", title: "Same" }, { kind: "lesson", id: "l1", title: "Same" },
    { kind: "quiz", id: "q1", title: "Dup" }, { kind: "quiz", id: "q2", title: "dup" },
  ];
  assert.equal(matchRefByKindAndTitle(candidates, { kind: "folder", title: "codes" }).id, "a");
  assert.equal(matchRefByKindAndTitle(candidates, { kind: "lesson", itemType: "notebook", title: "Same" }).id, "n1");
  assert.equal(matchRefByKindAndTitle(candidates, { kind: "lesson", title: "Same" }).id, "l1");
  assert.equal(matchRefByKindAndTitle(candidates, { kind: "quiz", title: "Dup" }), null); // two matches
  assert.equal(matchRefByKindAndTitle(candidates, { kind: "course", title: "Codes" }), null);
  assert.equal(matchRefByKindAndTitle(candidates, { kind: "folder", title: "" }), null);
});

test("listPlatformRefs covers courses, folders, quizzes, lessons, notebooks and youtube", () => {
  const refs = listPlatformRefs(manifest);
  const kinds = (k) => refs.filter((r) => r.kind === k).map((r) => r.id);
  assert.deepEqual(kinds("course"), ["Course"]);
  assert.deepEqual(kinds("folder"), ["Course/Codes"]);
  assert.deepEqual(kinds("quiz"), ["EX1"]);
  assert.deepEqual(refs.filter((r) => r.itemType === "notebook").map((r) => r.id), ["nb-1", "nb-2"]);
  assert.deepEqual(kinds("youtube"), ["yt-1"]);
});

// ── manifest resolution ─────────────────────────────────────────────────────

test("a folder reference is rebuilt with its whole tree from the manifest", () => {
  const att = resolvePlatformRefFromManifest({ kind: "folder", id: "Course/Codes" }, manifest);
  assert.equal(att.kind, "folder");
  assert.deepEqual(collectLeafNodes([att], ["notebook"]).map((n) => n.id), ["nb-1", "nb-2"]);
  assert.match(att.summary, /عدد الدفاتر: 2/);
  assert.equal(resolvePlatformRefFromManifest({ kind: "course", id: "Course" }, manifest).kind, "course");
  assert.equal(resolvePlatformRefFromManifest({ kind: "folder", id: "Gone" }, manifest), null);
});

test("quiz, lesson, notebook and youtube references are rebuilt as metadata with their content pending", () => {
  const quiz = resolvePlatformRefFromManifest({ kind: "quiz", id: "EX1" }, manifest);
  assert.deepEqual([quiz.dbId, quiz.needsContent, quiz.payload], ["db-1", true, undefined]);
  assert.equal(resolvePlatformRefFromManifest({ kind: "quiz", id: "db-1" }, manifest).id, "EX1"); // by dbId too
  const lesson = resolvePlatformRefFromManifest({ kind: "lesson", id: "les-1" }, manifest);
  assert.equal(lesson.needsContent, true);
  assert.equal(lesson.summary, "Basics");
  assert.equal(resolvePlatformRefFromManifest({ kind: "lesson", id: "intro" }, manifest).id, "les-1"); // by slug
  assert.equal(resolvePlatformRefFromManifest({ kind: "lesson", id: "les-2" }, manifest).needsContent, false); // protected
  const nb = resolvePlatformRefFromManifest({ kind: "lesson", itemType: "notebook", id: "nb-2" }, manifest);
  assert.deepEqual([nb.kind, nb.itemType, nb.needsContent, nb.summary], ["lesson", "notebook", true, "عدد الخلايا: 8"]);
  const yt = resolvePlatformRefFromManifest({ kind: "youtube", id: "yt-1" }, manifest);
  assert.equal(yt.payload.youtubeId, "dQw4w9WgXcQ");
  for (const gone of [{ kind: "quiz", id: "x" }, { kind: "lesson", id: "x" }, { kind: "lesson", itemType: "notebook", id: "x" }, { kind: "youtube", id: "x" }, { kind: "quiz" }]) {
    assert.equal(resolvePlatformRefFromManifest(gone, manifest), null);
  }
});

// ── the hydrator ────────────────────────────────────────────────────────────

const stub = (over = {}) => ({ kind: "folder", id: "Course/Codes", title: "Codes", source: "platform", summary: "عدد الدفاتر: 2", hydration: "pending", ...over });
const platformResolvers = (over = {}) => ({ resolvePlatform: async (ref) => resolvePlatformRefFromManifest(ref, manifest), ...over });

test("a platform folder stub is resolved in place: tree and JSON payload are back", async () => {
  const h = createAttachmentHydrator(platformResolvers());
  const att = stub();
  const same = att;
  await h.hydrate(att);
  assert.equal(att, same);
  assert.equal(att.hydration, HYDRATION.READY);
  assert.equal(att.payload.tree[0].children.length, 3);
  assert.equal(needsHydration(att), false);
});

test("source decides where to look; an unknown source tries the library first", async () => {
  const calls = [];
  const h = createAttachmentHydrator({
    resolveLocal: async (r) => { calls.push(`local:${r.id}`); return r.id === "mine" ? { kind: "quiz", id: "mine", title: "Mine", source: "local", payload: { questions: [] } } : null; },
    resolvePlatform: async (r) => { calls.push(`platform:${r.id}`); return r.id === "pub" ? { kind: "quiz", id: "pub", title: "Pub", source: "platform" } : null; },
  });
  const a = stub({ kind: "quiz", id: "mine", source: "local" });
  const b = stub({ kind: "quiz", id: "pub", source: "platform" });
  const c = stub({ kind: "quiz", id: "pub", source: undefined });
  await Promise.all([h.hydrate(a), h.hydrate(b), h.hydrate(c)]);
  assert.deepEqual(calls.sort(), ["local:mine", "local:pub", "platform:pub", "platform:pub"].sort());
  assert.deepEqual([a.hydration, b.hydration, c.hydration], ["ready", "ready", "ready"]);
  assert.ok(a.payload);
});

test("an item that no longer exists keeps its reference and is marked missing", async () => {
  const h = createAttachmentHydrator(platformResolvers());
  const att = stub({ id: "Gone" });
  await h.hydrate(att);
  assert.equal(att.hydration, HYDRATION.MISSING);
  assert.equal(att.title, "Codes");
  assert.equal(att.summary, "عدد الدفاتر: 2");
  assert.equal(att.payload, undefined);
  assert.equal(needsHydration(att), false); // settled: not retried
});

test("an old chat without an id is matched by kind + title, library first, then the platform", async () => {
  const h = createAttachmentHydrator({
    findLocalByTitle: (r) => (r.title === "Mine" ? { kind: r.kind, id: "m1", title: "Mine", source: "local", payload: { questions: [] } } : null),
    findPlatformByTitle: async (r) => { const hit = matchRefByKindAndTitle(listPlatformRefs(manifest), r); return hit ? resolvePlatformRefFromManifest(hit, manifest) : null; },
  });
  const local = { kind: "quiz", title: "Mine", hydration: "pending", legacy: true };
  const platform = { kind: "folder", title: "codes", hydration: "pending", legacy: true };
  const nobody = { kind: "folder", title: "Nope", summary: "عدد الدفاتر: 9", hydration: "pending", legacy: true };
  await h.hydrateAll([{ attachments: [local, platform, nobody] }]);
  assert.equal(local.id, "m1");
  assert.equal(local.legacy, undefined);
  assert.equal(platform.id, "Course/Codes");
  assert.equal(platform.payload.tree.length, 1);
  assert.equal(nobody.hydration, HYDRATION.UNMATCHED);
  assert.equal(nobody.summary, "عدد الدفاتر: 9"); // summary-only behaviour is kept
  assert.equal(nobody.payload, undefined);
});

test("a failing or hanging lookup leaves the stub retryable and never throws", async () => {
  let mode = "throw";
  const h = createAttachmentHydrator({
    resolvePlatform: async (ref) => {
      if (mode === "throw") throw new Error("offline");
      if (mode === "hang") return new Promise(() => {});
      return resolvePlatformRefFromManifest(ref, manifest);
    },
  }, { timeoutMs: 30 });
  const att = stub();
  await h.hydrate(att);
  assert.equal(att.hydration, HYDRATION.FAILED);
  assert.equal(needsHydration(att), true);
  mode = "hang";
  await h.hydrate(att);
  assert.equal(att.hydration, HYDRATION.FAILED);
  mode = "ok";
  await h.hydrate(att);
  assert.equal(att.hydration, HYDRATION.READY);
});

test("hydrateAll resolves every attachment of every message, shares identical lookups, and skips files and settled stubs", async () => {
  let lookups = 0;
  const h = createAttachmentHydrator(platformResolvers({ resolvePlatform: async (ref) => { lookups++; return resolvePlatformRefFromManifest(ref, manifest); } }));
  const history = [
    { role: "user", attachments: [stub(), { kind: "file", name: "a.txt" }, stub({ kind: "quiz", id: "EX1", title: "Midterm" })] },
    { role: "assistant", content: "ok" },
    { role: "user", attachments: [stub()] },
    { role: "user", attachments: [stub({ id: "Done", hydration: "ready" })] },
  ];
  assert.equal(await h.hydrateAll(history), 3);
  assert.equal(lookups, 2); // the folder referenced twice is looked up once
  assert.deepEqual(history[0].attachments.map((a) => a.hydration), ["ready", undefined, "ready"]);
  assert.equal(history[2].attachments[0].hydration, "ready");
  assert.equal(await h.hydrateAll(history), 0);
});

test("concurrent hydrate calls on one stub share a single lookup", async () => {
  let lookups = 0;
  const h = createAttachmentHydrator(platformResolvers({ resolvePlatform: async (ref) => { lookups++; return resolvePlatformRefFromManifest(ref, manifest); } }));
  const att = stub();
  await Promise.all([h.hydrate(att), h.hydrate(att), h.ensureContent(att)]);
  assert.equal(lookups, 1);
});

test("ensureContent loads a lesson / quiz body once, then stops asking", async () => {
  let loads = 0;
  const h = createAttachmentHydrator({
    ...platformResolvers(),
    loadContent: async () => { loads++; return { payload: { content: { sections: [1] } } }; },
  });
  const att = stub({ kind: "lesson", id: "les-1", title: "Intro" });
  await Promise.all([h.ensureContent(att), h.ensureContent(att)]);
  await h.ensureContent(att);
  assert.equal(loads, 1);
  assert.deepEqual(att.payload.content.sections, [1]);
  assert.equal(att.needsContent, false);
  assert.equal(att.hydration, "ready");
});

test("a content load that fails is retried next time; one that has nothing to load is not", async () => {
  let fail = true;
  const h = createAttachmentHydrator({ ...platformResolvers(), loadContent: async () => { if (fail) throw new Error("net"); return null; } });
  const att = stub({ kind: "lesson", id: "les-1", title: "Intro" });
  await h.ensureContent(att);
  assert.equal(att.needsContent, true);
  fail = false;
  await h.ensureContent(att);
  assert.equal(att.needsContent, false);
  assert.equal(att.payload.passwordProtected, false); // still the metadata payload
});

test("ensureContent does nothing for a missing item or a plain file", async () => {
  let loads = 0;
  const h = createAttachmentHydrator({ ...platformResolvers(), loadContent: async () => { loads++; return {}; } });
  const gone = stub({ kind: "lesson", id: "nope", title: "x" });
  await h.ensureContent(gone);
  const file = { kind: "file", name: "a.txt" };
  await h.ensureContent(file);
  assert.equal(loads, 0);
  assert.equal(gone.hydration, "missing");
});

// ── what the model sees ─────────────────────────────────────────────────────

test("a reopened chat with a rehydrated folder sends the real tree and its notebooks stay readable", async () => {
  const stored = roundTrip([{ role: "user", content: "اقرأ الدفاتر", attachments: [folderAtt()] }])[0];
  const message = { role: stored.role, content: stored.content, attachments: attachmentsFromPersisted(stored) };
  const before = serializeWireMessage(message, { expandPlatformAttachment, prependUndoNotes: (c) => c }).content;
  assert.ok(!before.includes("nb-1")); // a stub: summary only

  await createAttachmentHydrator(platformResolvers()).hydrateAll([message]);
  const after = serializeWireMessage(message, { expandPlatformAttachment, prependUndoNotes: (c) => c }).content;
  assert.ok(after.includes("nb-1") && after.includes("Lecture 4") && after.includes("fetch_attached_lesson"));
  // what fetch_attached_lesson / search_attached_content look in:
  assert.equal(findNodeInAttachments(collectConversationAttachments([message]), "nb-2", ["lesson", "notebook"]).title, "Lecture 5");
});

test("tree compaction still works between rehydrated attachments", async () => {
  const messages = ["a", "b"].map((content) => {
    const stored = roundTrip([{ role: "user", content, attachments: [folderAtt()] }])[0];
    return { role: "user", content, attachments: attachmentsFromPersisted(stored) };
  });
  await createAttachmentHydrator(platformResolvers()).hydrateAll(messages);
  const history = [messages[0], { role: "assistant", content: "ok" }, messages[1]];
  const superseded = findSupersededTreeAttachments(history);
  assert.ok(superseded.has(messages[0].attachments[0]));
  assert.ok(!superseded.has(messages[1].attachments[0]));
  const deps = { expandPlatformAttachment, prependUndoNotes: (c) => c, compactAttachmentIds: superseded };
  assert.ok(!serializeWireMessage(messages[0], deps).content.includes("Lecture 4"));
  assert.ok(serializeWireMessage(messages[1], deps).content.includes("Lecture 4"));
});

test("a missing or unmatched attachment tells the model only the title and summary", () => {
  const missing = expandPlatformAttachment({ kind: "folder", id: "Gone", title: "Old", summary: "عدد الدفاتر: 9", source: "platform", hydration: "missing" });
  assert.match(missing, /Old/);
  assert.match(missing, /عدد الدفاتر: 9/);
  assert.match(missing, /no longer available/);
  assert.ok(!missing.includes("Gone")); // no id to chase with the tools
  const unmatched = expandPlatformAttachment({ kind: "folder", title: "Old", summary: "عدد الدفاتر: 9", hydration: "unmatched" });
  assert.match(unmatched, /attach it again/);
});

test("a restored lesson / quiz stub exposes its id and how to read it", () => {
  const lesson = expandPlatformAttachment({ kind: "lesson", id: "les-1", title: "Intro", payload: { description: "d" }, needsContent: true, hydration: "ready" });
  assert.match(lesson, /les-1/);
  assert.match(lesson, /fetch_attached_lesson/);
  const quiz = expandPlatformAttachment({ kind: "quiz", id: "EX1", title: "Midterm", summary: "عدد الأسئلة: 20", needsContent: true, hydration: "ready" });
  assert.match(quiz, /fetch_attached_quiz/);
  // once the body is loaded it is sent inline again, like a freshly attached one
  const loaded = expandPlatformAttachment({ kind: "lesson", id: "les-1", title: "Intro", payload: { content: { sections: [] } }, needsContent: false, hydration: "ready" });
  assert.ok(!loaded.includes("fetch_attached_lesson"));
});

test("toPersistedAttachments tolerates junk input", () => {
  assert.deepEqual(toPersistedAttachments(undefined), []);
  assert.deepEqual(toPersistedAttachments([null, {}, { kind: "file" }]), []);
});
}

// ── ai-agent-attachment-changed ──
{
const makeTree = (extra = []) => ({
  F: { key: "F", name: "Physics", path: ["F"], subcategories: [], exams: [{ id: "EX1", title: "Midterm", questionCount: 5 }], lessons: [], youtube: [],
    notebooks: [{ id: "nb-1", title: "Lecture 1", runtime: "matlab", cellCount: 3 }, ...extra] },
});
const folderOf = (tree) => buildPlatformFolderAttachment(tree.F, tree);
const stored = (tree) => attachmentsFromPersisted(toPersistedMessages([{ role: "user", content: "x", attachments: [folderOf(tree)] }])[0])[0];
const hydrate = async (stub, tree) => {
  await createAttachmentHydrator({ resolvePlatform: (ref) => resolvePlatformRefFromManifest(ref, { categoryTree: tree, examList: [] }) }).hydrate(stub);
  return stub;
};

test("the fingerprint is 8 hex chars, stable, order-aware, and sees a rename that counts would miss", () => {
  const t = folderOf(makeTree()).payload.tree;
  assert.match(treeFingerprint(t), /^[0-9a-f]{8}$/);
  assert.equal(treeFingerprint(t), treeFingerprint(JSON.parse(JSON.stringify(t))));
  const renamed = JSON.parse(JSON.stringify(t));
  renamed[0].children[1].title = "Lecture 1 (new)";
  assert.notEqual(treeFingerprint(renamed), treeFingerprint(t));
  const swapped = JSON.parse(JSON.stringify(t));
  swapped[0].children.reverse();
  assert.notEqual(treeFingerprint(swapped), treeFingerprint(t));
  assert.equal(treeFingerprint([]), "");
  assert.equal(treeFingerprint(undefined), "");
});

test("a folder/course reference stores the fingerprint; other kinds and files do not", () => {
  const ref = toAttachmentRef(folderOf(makeTree()));
  assert.equal(ref.fp, treeFingerprint(folderOf(makeTree()).payload.tree));
  assert.equal(toAttachmentRef({ kind: "quiz", id: "EX1", title: "Q", source: "platform" }).fp, undefined);
  assert.equal(toAttachmentRef({ kind: "file", name: "a.txt" }).fp, undefined);
  assert.equal(toAttachmentRef({ kind: "folder", id: "F", title: "no tree" }).fp, undefined);
});

test("a stub keeps its stored fingerprint, so saving after a hydration cannot hide the change", async () => {
  const stub = stored(makeTree());
  const attachFp = stub.fp;
  await hydrate(stub, makeTree([{ id: "nb-2", title: "Lecture 2", runtime: "matlab", cellCount: 1 }]));
  assert.equal(stub.fp, attachFp);
  assert.equal(toAttachmentRef(stub).fp, attachFp);
});

test("same tree: not changed; different tree: changed (and in memory only)", async () => {
  const same = await hydrate(stored(makeTree()), makeTree());
  assert.equal(same.hydration, HYDRATION.READY);
  assert.equal(same.changedSinceAttach, undefined);
  assert.equal(hydrationNote(same), "");

  const changed = await hydrate(stored(makeTree()), makeTree([{ id: "nb-2", title: "Lecture 2", runtime: "matlab", cellCount: 1 }]));
  assert.equal(changed.changedSinceAttach, true);
  assert.equal(hydrationNote(changed), CHANGED_SINCE_ATTACH_NOTE);
  assert.equal("changedSinceAttach" in toAttachmentRef(changed), false);
});

test("a rename with the same counts is still detected through the fingerprint", async () => {
  const renamedTree = makeTree();
  renamedTree.F.notebooks[0].title = "Lecture 1 — revised";
  const att = await hydrate(stored(makeTree()), renamedTree);
  assert.equal(att.changedSinceAttach, true);
});

test("a chat saved before fingerprints existed falls back to the summary facts", () => {
  const current = folderOf(makeTree([{ id: "nb-2", title: "x", runtime: "matlab", cellCount: 1 }]));
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", summary: folderOf(makeTree()).summary }, current), true);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", summary: current.summary }, current), false);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", summary: "  " + current.summary.replace(" — ", "  —  ") }, current), false);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder" }, current), false); // nothing to compare
});

test("only folders and courses are compared", () => {
  assert.equal(attachmentChangedSinceAttach({ kind: "quiz", summary: "a" }, { kind: "quiz", summary: "b" }), false);
  assert.equal(attachmentChangedSinceAttach(null, null), false);
  assert.equal(attachmentChangedSinceAttach({ kind: "folder", fp: "deadbeef" }, { kind: "quiz" }), false);
});

test("the model is told the tree is the current one, only for a changed container", async () => {
  const wire = (att) => serializeWireMessage({ role: "user", content: "hi", attachments: [att] }, { expandPlatformAttachment, prependUndoNotes }).content;
  const changed = await hydrate(stored(makeTree()), makeTree([{ id: "nb-2", title: "Lecture 2", runtime: "matlab", cellCount: 1 }]));
  assert.ok(wire(changed).includes(CHANGED_SINCE_ATTACH_HINT));
  assert.ok(wire(changed).includes("nb-2")); // and it is the current tree
  const same = await hydrate(stored(makeTree()), makeTree());
  assert.ok(!wire(same).includes("changed after the user attached it"));
  assert.ok(!wire(folderOf(makeTree())).includes("changed after the user attached it")); // a fresh attachment
});
}

// ── ai-agent-attachment-preview ──
{
test("formatBytes / friendlyType describe files", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(84 * 1024), "84 KB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
  assert.equal(formatBytes(null), "");
  assert.equal(friendlyType({ mimeType: "image/png" }), "PNG");
  assert.equal(friendlyType({ mimeType: "application/octet-stream", name: "notes.CSV" }), "CSV");
});

test("parseFacts reads the launcher's 'label: value — label: value' summaries", () => {
  assert.deepEqual(parseFacts("عدد الامتحانات: 3 — عدد المجلدات: 1"), [["عدد الامتحانات", "3"], ["عدد المجلدات", "1"]]);
  assert.equal(parseFacts("نص حر بدون تسميات"), null);
  assert.equal(parseFacts("مقدمة: كيف نبدأ", { allowSingle: false }), null);
});

test("pageHrefFor: local items live behind ?type=user, platform ones do not", () => {
  assert.equal(pageHrefFor({ kind: "quiz", id: "q 1", source: "local" }), "/quiz/q%201?type=user");
  assert.equal(pageHrefFor({ kind: "quiz", id: "q1", source: "platform" }), "/quiz/q1");
  assert.equal(pageHrefFor({ kind: "lesson", id: "l1", source: "local" }), "/lesson/l1?type=user");
  assert.equal(pageHrefFor({ kind: "lesson", itemType: "notebook", id: "n1", source: "platform" }), "/notebook/n1");
  assert.equal(pageHrefFor({ kind: "course", id: "c1" }), "");
});
}

// ── ai-agent-attachment-tools ──
{
test("short results are untouched, long ones are served in numbered parts", () => {
  assert.equal(paginateResult("short"), "short");
  const big = "x".repeat(PART_SIZE * 2 + 10);
  const p1 = paginateResult(big);
  assert.match(p1, /Part 1 of 3/);
  assert.match(p1, /part=2/);
  assert.match(paginateResult(big, 3), /This is the last part/);
  assert.match(paginateResult(big, 99), /Part 3 of 3/); // clamped
  assert.match(paginateResult(big, "abc"), /Part 1 of 3/);
});

test("notebook cells and lesson sections become searchable pieces", () => {
  const nb = { content: { cells: [{ n: 1, type: "markdown", source: "Cropping an image" }, { n: 2, type: "code", source: "I2 = imcrop(I, rect);" }] } };
  const pieces = extractSearchPieces(nb);
  assert.deepEqual(pieces.map((p) => p.where), ["cell 1 (text)", "cell 2 (code)"]);
  const lesson = { content: { sections: [{ title: "Intro", blocks: [{ type: "markdown", body: "histogram basics" }, { type: "question", prompt: "What is a histogram?", options: ["a", "b"] }] }] } };
  assert.equal(extractSearchPieces(lesson).length, 3);
});

test("findSnippets matches ANY term case-insensitively and counts every matching piece", () => {
  const pieces = [{ where: "cell 1", text: "Cropping an image" }, { where: "cell 2", text: "nothing" }, { where: "cell 3", text: "imcrop(I, r)" }];
  const { total, snippets } = findSnippets(pieces, ["crop", "imcrop"]);
  assert.equal(total, 2);
  assert.equal(snippets.length, 2);
  assert.match(snippets[0], /cell 1/);
  assert.equal(findSnippets(pieces, ["zzz"]).total, 0);
});
}

// ── ai-agent-platform-attachment ──
{
// Shaped like quizManifest.js's categoryTree: `subcategories` holds child KEYS.
const categoryTree = {
  "Image Processing": {
    key: "Image Processing", name: "Image Processing", path: ["Image Processing"],
    subcategories: ["Image Processing/Lecture Codes", "Image Processing/Empty"],
    exams: [{ id: "EX1", dbId: "db-1", title: "Midterm", questionCount: 20 }],
    lessons: [{ id: "les-1", slug: "intro", title: "Intro", sectionCount: 4, passwordProtected: true }],
    notebooks: [], youtube: [],
  },
  "Image Processing/Lecture Codes": {
    key: "Image Processing/Lecture Codes", name: "Lecture Codes", path: ["Image Processing", "Lecture Codes"], parent: "Image Processing",
    subcategories: [], exams: [], lessons: [],
    notebooks: [
      { id: "nb-1", title: "Lecture 4 - Cropping", runtime: "matlab", cellCount: 12 },
      { id: "nb-2", title: "Lecture 5", runtime: "matlab", cellCount: 8 },
    ],
    youtube: [
      { itemType: "youtube_video", id: "yt-1", title: "Cropping explained", youtubeId: "dQw4w9WgXcQ", durationSeconds: 125, channelTitle: "Ch" },
      { itemType: "youtube_playlist", id: "yt-2", title: "All lectures", playlistId: "PL1", totalCount: 9 },
    ],
  },
  "Image Processing/Empty": { key: "Image Processing/Empty", name: "Empty", path: ["Image Processing", "Empty"], parent: "Image Processing", subcategories: [], exams: [], lessons: [], notebooks: [], youtube: [] },
};

test("a folder that holds only notebooks is no longer reported as empty", () => {
  const att = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  assert.equal(att.kind, "folder");
  assert.equal(att.payload.tree[0].children.length, 4);
  assert.equal(att.payload.totalNotebookCount, 2);
  assert.match(att.summary, /عدد الدفاتر: 2/);
});

test("a course tree carries every kind of content, recursively", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  assert.equal(att.kind, "course");
  assert.deepEqual(
    { q: att.payload.totalQuizCount, l: att.payload.totalLessonCount, n: att.payload.totalNotebookCount, v: att.payload.totalVideoCount, p: att.payload.totalPlaylistCount, f: att.payload.totalFolderCount },
    { q: 1, l: 1, n: 2, v: 1, p: 1, f: 2 },
  );
  const root = att.payload.tree[0];
  assert.equal(root.kind, "course");
  const codes = root.children.find((c) => c.id === "Image Processing/Lecture Codes");
  assert.deepEqual(codes.children.map((c) => c.kind), ["notebook", "notebook", "youtube", "youtube"]);
  assert.equal(codes.children[2].youtubeId, "dQw4w9WgXcQ");
  assert.equal(codes.children[2].duration, "2:05");
  assert.equal(codes.children[3].videoCount, 9);
  const lesson = root.children.find((c) => c.kind === "lesson");
  assert.equal(lesson.passwordProtected, true);
});

test("the summary stays in the 'label: value — label: value' shape the preview parses", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  const facts = parseFacts(att.summary);
  assert.ok(facts && facts.length >= 5);
  assert.equal(treeCountFacts(countAttachmentTree([])), "المحتوى: فارغ");
  assert.ok(parseFacts("المحتوى: فارغ"));
});

test("a parent cycle in the category tree cannot loop forever", () => {
  const loop = { a: { key: "a", name: "a", subcategories: ["b"] }, b: { key: "b", name: "b", subcategories: ["a"] } };
  const att = buildPlatformFolderAttachment(loop.a, loop);
  assert.equal(att.payload.tree[0].children[0].children[0].children.length, 0);
});

test("findAttachmentNode finds nested leaves by id, dbId or slug, and only of the asked kinds", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  assert.equal(findAttachmentNode(att, "nb-1", ["lesson", "notebook"]).title, "Lecture 4 - Cropping");
  assert.equal(findAttachmentNode(att, "db-1", ["quiz"]).id, "EX1");
  assert.equal(findAttachmentNode(att, "intro", ["lesson", "notebook"]).id, "les-1");
  assert.equal(findAttachmentNode(att, "nb-1", ["quiz"]), null);
  assert.equal(findAttachmentNode(att, "", ["quiz"]), null);
});

test("the model is told how to read a tree and is never asked to paste content", () => {
  const att = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  const text = expandPlatformAttachment(att);
  assert.match(text, /fetch_attached_lesson/);
  assert.match(text, /Lecture 4 - Cropping/);
  assert.match(text, /nb-1/);
});

test("an attachment picked without content still exposes its id to the model", () => {
  const text = expandPlatformAttachment({ kind: "quiz", id: "EX1", title: "Midterm", source: "platform" });
  assert.match(text, /EX1/);
});


test("describeAttachment gives every kind a title, subtitle and accent", () => {
  assert.deepEqual(
    (({ accent, badge, subtitle }) => ({ accent, badge, subtitle }))(describeAttachment({ kind: "file", name: "report.pdf", mimeType: "application/pdf", base64: "A".repeat(4096) })),
    { accent: "pdf", badge: "PDF", subtitle: "PDF · 3 KB" },
  );
  const img = describeAttachment({ kind: "file", name: "s.png", mimeType: "image/png", base64: "AAAA" });
  assert.equal(img.accent, "image");
  assert.match(img.thumb, /^data:image\/png;base64,/);
  const nb = describeAttachment({ kind: "lesson", itemType: "notebook", title: "L4", summary: "عدد الخلايا: 12 — x: y" });
  assert.equal(nb.accent, "notebook");
  assert.equal(nb.subtitle, "دفتر · عدد الخلايا: 12");
  assert.equal(describeAttachment({ kind: "folder", title: "F" }).accent, "folder");
  assert.equal(describeAttachment({ kind: "youtube", itemType: "youtube_video", title: "V" }).accent, "youtube");
});

test("leaves of an attachment can be listed and attached on their own", () => {
  const att = buildPlatformCourseAttachment(categoryTree["Image Processing"], categoryTree);
  assert.deepEqual(collectLeafNodes([att], ["notebook"]).map((n) => n.id), ["nb-1", "nb-2"]);
  const nb = nodeToAttachment(findNodeInAttachments([att], "nb-2", ["notebook"]));
  assert.equal(nb.kind, "lesson");
  assert.equal(nb.itemType, "notebook");
  assert.equal(nodeToAttachment({ kind: "folder", id: "x" }), null);
  const yt = nodeToAttachment(findNodeInAttachments([att], "yt-1", ["youtube"]));
  assert.equal(yt.kind, "youtube");
  assert.equal(yt.payload.youtubeId, "dQw4w9WgXcQ");
});

test("a folder attached twice sends its tree once: older copies are compact", () => {
  const first = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  const again = buildPlatformFolderAttachment(categoryTree["Image Processing/Lecture Codes"], categoryTree);
  const history = [{ role: "user", content: "a", attachments: [first] }, { role: "assistant", content: "ok" }, { role: "user", content: "b", attachments: [again] }];
  const superseded = findSupersededTreeAttachments(history);
  assert.ok(superseded.has(first) && !superseded.has(again));
  const deps = { expandPlatformAttachment, prependUndoNotes: (c) => c, compactAttachmentIds: superseded };
  const old = serializeWireMessage(history[0], deps).content;
  const latest = serializeWireMessage(history[2], deps).content;
  assert.ok(!old.includes("Lecture 4 - Cropping") && old.includes(String(first.id)));
  assert.ok(latest.includes("Lecture 4 - Cropping"));
  assert.equal(collectConversationAttachments(history).length, 2);
});
}

// ── ai-agent-stored-results ──
{
const bigQuiz = () => `Quiz data — "Midterm" (id: EX1):\n${JSON.stringify({ questions: Array.from({ length: 200 }, (_, i) => ({ q: `سؤال رقم ${i}`, options: ["أ", "ب", "ج", "د"], correct: 1 })) })}`;

test("a big result keeps its header, the first characters and a note", () => {
  const text = bigQuiz();
  const out = truncateStoredResult(text);
  assert.ok(out.startsWith('Quiz data — "Midterm" (id: EX1):\n{"questions"'));
  assert.ok(out.endsWith(STORED_RESULT_NOTE));
  assert.ok(out.length < STORED_RESULT_KEEP + 400);
  assert.ok(out.length < text.length / 5);
  assert.ok(isQuizDataResult(out)); // the reload UI still recognises it
});

test("short results, non-strings and already-shortened results are returned as they are", () => {
  assert.equal(truncateStoredResult("short"), "short");
  assert.equal(truncateStoredResult(undefined), undefined);
  const once = truncateStoredResult(bigQuiz());
  assert.equal(truncateStoredResult(once, { limit: 10 }), once);
  const edge = "x".repeat(STORED_RESULT_LIMIT);
  assert.equal(truncateStoredResult(edge), edge);
});

test("a result without a header line is cut from the start", () => {
  const out = truncateStoredResult("y".repeat(5000));
  assert.equal(out, "y".repeat(STORED_RESULT_KEEP) + "\n" + STORED_RESULT_NOTE);
});

test("only the listed tools are shortened; the input is not mutated", () => {
  const big = bigQuiz();
  const msgs = [
    { role: "tool", toolName: "fetch_attached_quiz", toolCallId: "1", content: big },
    { role: "tool", toolName: "search_attached_content", toolCallId: "2", content: "Search results for \"x\" in 3 items:\n" + "l\n".repeat(3000) },
    { role: "tool", toolName: "parse_item_info", toolCallId: "3", content: "z".repeat(4000) },
    { type: "tool-result", toolName: "fetch_attached_lesson", content: "w".repeat(4000) },
    { role: "tool", toolName: "create_quiz", toolCallId: "4", content: "q".repeat(9000) },
    { role: "user", content: "u".repeat(9000) },
  ];
  const before = JSON.stringify(msgs);
  const out = pruneToolResults(msgs);
  assert.equal(JSON.stringify(msgs), before);
  for (const i of [0, 1, 2, 3]) assert.ok(out[i].content.endsWith(STORED_RESULT_NOTE), `message ${i}`);
  assert.equal(out[4], msgs[4]);
  assert.equal(out[5], msgs[5]);
  assert.deepEqual(PRUNABLE_TOOL_RESULTS.slice().sort(), ["fetch_attached_lesson", "fetch_attached_quiz", "parse_item_info", "search_attached_content"]);
  assert.deepEqual(pruneToolResults(undefined), []);
});

test("saving prunes the persisted copy only: the live history keeps the full result, other fields survive", () => {
  const big = bigQuiz();
  const history = [
    { role: "user", content: "اقرأ الامتحان" },
    { role: "assistant", content: "", toolCalls: [{ id: "1", name: "fetch_attached_quiz", input: {} }] },
    { role: "tool", toolName: "fetch_attached_quiz", toolCallId: "1", content: big },
  ];
  const saved = pruneToolResults(toPersistedMessages(history));
  assert.equal(history[2].content, big);
  assert.equal(saved[2].toolCallId, "1");
  assert.equal(saved[2].toolName, "fetch_attached_quiz");
  assert.ok(saved[2].content.length < 1500);
  const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
  const full = bytes(toPersistedMessages(history));
  const pruned = bytes(saved);
  console.log(`# saved-chat size sample: ${full} B -> ${pruned} B (${Math.round((1 - pruned / full) * 100)}% smaller)`);
  assert.ok(pruned < full / 4);
});
}

// ── ai-agent-subagent-images ──
{
test("runSubagent records calls, tokens and the final report", async () => {
  const loop = async (p) => {
    const card = p.onToolCallStart({ name: "search_library", input: { query: "trees" } });
    card.updateStatus("success");
    p.onUsage({ input: 10, output: 4 });
    p.history.push({ role: "assistant", content: "Report" });
    return { success: true };
  };
  const { text, record } = await runSubagent({ title: "T", task: "find" }, { loop, loopParams: {} });
  assert.equal(text, "Report");
  assert.equal(record.status, "done");
  assert.deepEqual(record.calls, [{ name: "search_library", target: "trees", status: "done" }]);
  assert.deepEqual(record.usage, { input: 10, output: 4 });
});

test("a failed sub-agent throws with its record", async () => {
  await assert.rejects(
    runSubagent({ task: "x" }, { loop: async () => ({ success: false, error: "quota" }), loopParams: {} }),
    (e) => e.record.status === "failed" && e.record.error === "quota",
  );
});

test("extractImageRefs reads markdown, HTML and image fields, skipping audio and video", () => {
  const refs = extractImageRefs({ q: "![a](a.png) ![video](v.mp4)", blocks: ['<img src="b.jpg">'], image: "c.webp", src: "d.mp3" });
  assert.deepEqual(refs, ["a.png", "b.jpg", "c.webp"]);
});

test("pickImage selects by 1-based index and reports missing images", async () => {
  const { view } = await pickImage({ source: "quiz", index: 2 }, [{ src: "a" }, { src: "b", label: "Q" }], { convert: async (s) => s });
  assert.deepEqual(view, { source: "quiz", label: "Q", src: "b", index: 2, total: 2 });
  await assert.rejects(pickImage({ source: "lesson" }, []), /No images/);
});

test("images follow their tool results, for the current turn only", () => {
  const tool = (src) => ({ role: "tool", content: "ok", imageView: { src } });
  const wire = toWireWithImages([
    { role: "user", content: "1" }, tool("data:image/jpeg;base64,OLD"),
    { role: "user", content: "2" }, tool("data:image/jpeg;base64,AAA"), tool("data:image/png;base64,BBB"),
  ]);
  assert.equal(wire.length, 6);
  assert.deepEqual(wire[5].attachments.map((a) => a.base64), ["AAA", "BBB"]);
});

test("card data survives persistence; question records keep custom and skipped answers", () => {
  const record = buildAskRecord({ questions: [{ question: "q", type: "single", options: ["a"] }] }, [{ chosen: ["mine"], custom: "mine" }]);
  assert.equal(record.items[0].custom, "mine");
  assert.deepEqual(buildAskRecord({ questions: [{ question: "q" }] }, [], "skipped").items[0].chosen, []);
  const [saved] = toPersistedMessages([{ role: "tool", content: "x", askRecord: record, subagent: { status: "done" }, imageView: { src: "s" } }]);
  assert.deepEqual([saved.askRecord, saved.subagent.status, saved.imageView.src], [record, "done", "s"]);
});
}

// ── ai-agent-file-tools ──
{
test("create_file creates cards for text, markdown, code, and html extensions", async () => {
  const samples = [
    { filename: "notes.txt", content: "Hello world", ext: "txt", mime: "text/plain" },
    { filename: "guide.md", content: "# Title\n\nBody", ext: "md", mime: "text/markdown" },
    { filename: "app.js", content: "console.log(1);", ext: "js", mime: "text/javascript" },
    { filename: "solver.py", content: "print(42)", ext: "py", mime: "text/x-python" },
    { filename: "matrix.m", content: "A = [1 2; 3 4];", ext: "m", mime: "text/x-matlab" },
    { filename: "index.html", content: "<h1>Hi</h1>", ext: "html", mime: "text/html" },
  ];

  for (const s of samples) {
    const raw = await handleCreateFileToolCall({
      name: "create_file",
      input: { filename: s.filename, content: s.content },
    });
    assert.ok(raw.startsWith("[GENERATED_FILE_CARD]"));
    const payload = JSON.parse(raw.slice("[GENERATED_FILE_CARD]".length));
    assert.equal(payload.kind, "text");
    assert.equal(payload.filename, s.filename);
    assert.equal(payload.extension, s.ext);
    assert.equal(payload.mimeType, s.mime);
    assert.equal(payload.content, s.content);
    assert.ok(payload.sizeBytes > 0);
  }
});

test("create_file rejects .pdf and binary extensions", async () => {
  await assert.rejects(
    () => handleCreateFileToolCall({ name: "create_file", input: { filename: "doc.pdf", content: "hi" } }),
    (err) => /create_pdf/.test(err.agentMessage),
  );
  await assert.rejects(
    () => handleCreateFileToolCall({ name: "create_file", input: { filename: "pic.png", content: "hi" } }),
    /Unsupported binary extension/,
  );
});

test("sanitizeGeneratedFilename strips path separators and traversal", () => {
  const safe = sanitizeGeneratedFilename("../../secret/run.py");
  assert.ok(!safe.includes("/"));
  assert.ok(!safe.includes("\\"));
  assert.ok(!safe.includes(".."));
});

test("resultCardModelSummary omits raw file content and base64", () => {
  const textCard = createGeneratedFileCardResult({
    kind: "text",
    filename: "secret.py",
    sizeBytes: 120,
    content: "SECRET_TOKEN_XYZ",
  });
  const textSummary = resultCardModelSummary(textCard);
  assert.match(textSummary, /secret\.py/);
  assert.ok(!textSummary.includes("SECRET_TOKEN_XYZ"));

  const pdfCard = createGeneratedFileCardResult({
    kind: "pdf",
    filename: "notes.pdf",
    sizeBytes: 2048,
    base64: "JVBERi0xLjQK",
  });
  const pdfSummary = resultCardModelSummary(pdfCard);
  assert.match(pdfSummary, /notes\.pdf/);
  assert.ok(!pdfSummary.includes("JVBERi0xLjQK"));
});

test("generateMarkdownPdf produces valid PDF buffers for English and Arabic Markdown", async () => {
  const enBuf = await generateMarkdownPdf({
    title: "Study Guide",
    markdown: "# Chapter 1\n\n- Item A\n- **Item B**\n\n```js\nconsole.log(1);\n```",
    direction: "ltr",
  });
  assert.ok(Buffer.isBuffer(enBuf));
  assert.equal(enBuf.subarray(0, 5).toString("ascii"), "%PDF-");

  const arBuf = await generateMarkdownPdf({
    title: "ملخص سؤال الميدتيرم colorImage",
    markdown: "# ملخص دفتر: سؤال الكود في الميدتيرم (`colorImage`)\n\nهذا نص تجريبي باللغة العربية ✅.\n\n- نقطة أولى\n\n```matlab\nimg = imread('test.png');\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |",
    direction: "rtl",
  });
  assert.ok(Buffer.isBuffer(arBuf));
  assert.equal(arBuf.subarray(0, 5).toString("ascii"), "%PDF-");
  const [math] = parseMarkdownBlocks("$$\n\\frac{1}{1+e^{-z}}\n$$");
  assert.deepEqual(math, { type: "math", text: "\\frac{1}{1+e^{-z}}" });
});

test("handleCreatePdfToolCall calls apiUrl(path) function and surfaces detailed errors", async () => {
  const prevFetch = globalThis.fetch;
  let calledUrl = null;
  let calledBody = null;
  try {
    globalThis.fetch = async (url, init) => {
      calledUrl = url;
      calledBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ filename: "summary.pdf", mimeType: "application/pdf", base64: "JVBERi0x", sizeBytes: 6 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await handleCreatePdfToolCall(
      { name: "create_pdf", input: { filename: "summary", title: "Summary", markdown: "# Hi" } },
      { apiUrl: (p) => `https://example.test${p}` },
    );
    assert.equal(calledUrl, "https://example.test/api/ai-agent/chat");
    assert.equal(calledBody.action, "createPdf");
    assert.ok(res.startsWith("[GENERATED_FILE_CARD]"));

    globalThis.fetch = async () => new Response("Gateway Timeout", { status: 504 });
    await assert.rejects(
      () => handleCreatePdfToolCall({ name: "create_pdf", input: { filename: "x.pdf", title: "X", markdown: "# X" } }, { apiUrl: (p) => p }),
      (err) => err.userMessage.includes("Gateway Timeout") && err.agentMessage.includes("504"),
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("edit_pdf rejects a file that was never generated", async () => {
  const { handleEditPdfToolCall } = await import("../public/src/components/ai-agent/core/file-tools.js");
  await assert.rejects(handleEditPdfToolCall({ input: { filename: "x.pdf", edits: [] } }, { history: [] }));
});
}
