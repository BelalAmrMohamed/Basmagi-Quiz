import test from "node:test";
import assert from "node:assert/strict";
import {
  HYDRATION,
  REF_SUMMARY_MAX,
  attachmentsFromPersisted,
  createAttachmentHydrator,
  hydrationNote,
  listPlatformRefs,
  matchRefByKindAndTitle,
  needsHydration,
  normalizeTitle,
  resolvePlatformRefFromManifest,
  toAttachmentRef,
  toPersistedAttachments,
  treeFingerprint,
} from "../public/src/components/ai-agent/core/attachment-refs.js";
import { toPersistedMessages, serializeWireMessage } from "../public/src/components/ai-agent/core/chat-messages.js";
import { expandPlatformAttachment } from "../public/src/components/ai-agent/core/chat-attachments.js";
import { buildPlatformFolderAttachment, findNodeInAttachments, collectLeafNodes } from "../public/src/components/ai-agent/core/platform-attachment.js";
import { collectConversationAttachments, findSupersededTreeAttachments } from "../public/src/components/ai-agent/core/turn-runner.js";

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
