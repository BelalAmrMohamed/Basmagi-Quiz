import test from "node:test";
import assert from "node:assert/strict";
import { validateQuiz, validateLesson, makeDraftCode, DRAFT_CODE_RE, draftUrl, AUTHORING_GUIDE, CREATOR_INFO } from "../supabase/functions/mcp/lib.ts";

const mcq = { q: "2+2؟", options: ["3", "4"], correct: 1, explanation: "لأن 2+2=4" };

test("quiz: valid MCQ + essay passes; essay gets NO fake options", () => {
  const v = validateQuiz({ title: "t", description: "d", questions: [mcq, { q: "اشرح", answer: "نموذج" }] });
  assert.equal(v.ok, true);
  assert.equal(v.data.questions[1].options, undefined);
  assert.equal(v.data.questions[1].answer, "نموذج");
  assert.deepEqual(v.data.questions[0].correct, [1]);
  assert.equal(v.stats.essay, 1);
});

test("quiz: missing / out-of-range correct is an error, never guessed", () => {
  const a = validateQuiz({ title: "t", questions: [{ q: "x", options: ["a", "b"], explanation: "e" }] });
  assert.equal(a.ok, false);
  assert.match(a.errors[0], /السؤال 1.*correct/);
  const b = validateQuiz({ title: "t", questions: [{ q: "x", options: ["a", "b"], correct: 5 }] });
  assert.equal(b.ok, false);
  assert.match(b.errors.join(), /خارج النطاق/);
});

test("quiz: multi-select inferred, source must be a URL, warnings reported", () => {
  const v = validateQuiz({ title: "t", source: "lecture 3", questions: [{ q: "x", options: ["a", "b", "c"], correct: [0, 2] }] });
  assert.equal(v.ok, false);
  assert.match(v.errors.join(), /source/);
  const w = validateQuiz({ title: "t", source: "https://x.y/z", questions: [{ q: "x", options: ["a", "b", "c"], correct: [0, 2] }] });
  assert.equal(w.ok, true);
  assert.equal(w.data.questions[0].multiSelect, true);
  assert.ok(w.warnings.some((x) => /explanation/.test(x)));
});

test("quiz: empty / oversize title rejected, duplicates warned", () => {
  assert.equal(validateQuiz({ title: "", questions: [mcq] }).ok, false);
  assert.equal(validateQuiz({ title: "x".repeat(101), questions: [mcq] }).ok, false);
  assert.ok(validateQuiz({ title: "t", description: "d", questions: [mcq, mcq] }).warnings.some((w) => /مكرر/.test(w)));
});

test("lesson: valid lesson with all block kinds", () => {
  const v = validateLesson({
    title: "درس", description: "d", source: "",
    sections: [{ title: "s1", blocks: [
      { type: "markdown", body: "# hi" },
      { type: "media", kind: "image", url: "https://a.b/c.png" },
      { type: "question", questionKind: "mcq", prompt: "p", options: ["a", "b"], correctIndex: 1, explanation: "e" },
      { type: "question", questionKind: "essay", prompt: "p2", modelAnswer: "m" },
      { type: "quizRef", quizId: "abc12345" },
    ] }],
  });
  assert.equal(v.ok, true, v.errors.join("\n"));
  assert.equal(v.stats.questions, 2);
  assert.equal(v.data.sections[0].blocks[2].correctIndex, 1);
});

test("lesson: bad blocks produce located errors", () => {
  const v = validateLesson({ title: "t", sections: [{ title: "s", blocks: [
    { type: "question", prompt: "p", options: ["a", "b"] },
    { type: "nope" },
    { type: "media" },
  ] }] });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /القسم 1 \/ العنصر 1.*correctIndex/.test(e)));
  assert.ok(v.errors.some((e) => /type="nope"/.test(e)));
  assert.ok(v.errors.some((e) => /العنصر 3.*url/.test(e)));
});

test("lesson: legacy shapes (content string, correct) still accepted", () => {
  const v = validateLesson({ title: "t", sections: [{ title: "s", content: "text" }] });
  assert.equal(v.ok, true);
  assert.equal(v.data.sections[0].blocks[0].body, "text");
});

test("draft codes: unguessable format, URL shape", () => {
  const codes = new Set(Array.from({ length: 500 }, () => makeDraftCode()));
  assert.equal(codes.size, 500);
  for (const c of codes) assert.match(c, DRAFT_CODE_RE);
  assert.match(draftUrl("quiz", "abcdefghjk"), /^https:\/\/basmagi-quiz\.vercel\.app\/my-content\?draft=abcdefghjk$/);
  assert.ok(draftUrl("lesson", "abcdefghjk").length < 80); // vs. thousands of chars for base64
});

test("static content exposes the expected sections", () => {
  assert.deepEqual(Object.keys(AUTHORING_GUIDE).sort(), ["convert", "lesson", "markdown", "notebook", "quiz", "video", "workflow"]);
  assert.deepEqual(Object.keys(CREATOR_INFO).sort(), ["contact", "links", "pages", "platform", "profile"]);
  assert.match(CREATOR_INFO.contact, /belalamrofficial@gmail\.com/);
});

import { applyDraftPatch, outlineQuiz, outlineLesson, quizToDraftInput, lessonToDraftInput } from "../supabase/functions/mcp/lib.ts";

const baseQuiz = () => validateQuiz({ title: "t", description: "d", questions: [
  { q: "one", options: ["a", "b"], correct: 0, explanation: "e" },
  { q: "two", options: ["a", "b"], correct: 1, explanation: "e" },
  { q: "three", answer: "m", explanation: "e" },
] }).data;

test("patch quiz: set/insert/delete/move/append/meta are 1-based and atomic-validated", () => {
  let r = applyDraftPatch("quiz", baseQuiz(), { meta: { title: "new" }, ops: [
    { op: "set_question", at: 2, question: { q: "TWO", options: ["x", "y", "z"], correct: 2, explanation: "e" } },
    { op: "insert_question", at: 1, question: { q: "zero", answer: "a", explanation: "e" } },
    { op: "delete_question", at: 4 },
    { op: "move_question", at: 3, to: 1 },
    { op: "append_questions", questions: [{ q: "last", answer: "a", explanation: "e" }] },
  ] });
  assert.ok(!r.error, r.error);
  assert.equal(r.data.meta.title, "new");
  assert.deepEqual(r.data.questions.map((q) => q.q), ["TWO", "zero", "one", "last"]);
  const v = validateQuiz({ ...r.data.meta, questions: r.data.questions });
  assert.equal(v.ok, true, v.errors.join());
});

test("patch quiz: bad index / unknown op / empty patch give clear errors; input not mutated", () => {
  const d = baseQuiz(); const snap = JSON.stringify(d);
  assert.match(applyDraftPatch("quiz", d, { ops: [{ op: "delete_question", at: 9 }] }).error, /العملية 1.*خارج النطاق/);
  assert.match(applyDraftPatch("quiz", d, { ops: [{ op: "fly" }] }).error, /غير معروفة/);
  assert.match(applyDraftPatch("quiz", d, {}).error, /فارغ/);
  assert.equal(JSON.stringify(d), snap);
});

test("patch quiz: set_question that breaks validation is caught by re-validation", () => {
  const r = applyDraftPatch("quiz", baseQuiz(), { ops: [{ op: "set_question", at: 1, question: { q: "x", options: ["a", "b"], correct: 7 } }] });
  const v = validateQuiz({ ...r.data.meta, questions: r.data.questions });
  assert.equal(v.ok, false);
});

test("patch: replace_text hits every string and errors when absent", () => {
  const r = applyDraftPatch("quiz", baseQuiz(), { ops: [{ op: "replace_text", find: "two", replace: "اثنان" }] });
  assert.equal(r.data.questions[1].q, "اثنان");
  assert.match(applyDraftPatch("quiz", baseQuiz(), { ops: [{ op: "replace_text", find: "zzz", replace: "" }] }).error, /غير موجود/);
});

test("patch lesson: sections and blocks ops + outline numbering", () => {
  const lesson = validateLesson({ title: "L", description: "d", sections: [
    { title: "A", blocks: [{ type: "markdown", body: "a1" }, { type: "markdown", body: "a2" }] },
    { title: "B", blocks: [{ type: "markdown", body: "b1" }] },
  ] }).data;
  const r = applyDraftPatch("lesson", lesson, { meta: { description: "dd" }, ops: [
    { op: "insert_block", section: 1, at: 2, block: { type: "question", questionKind: "essay", prompt: "p", modelAnswer: "m" } },
    { op: "delete_block", section: 1, at: 1 },
    { op: "append_blocks", section: 2, blocks: [{ type: "markdown", body: "b2" }] },
    { op: "move_section", at: 2, to: 1 },
    { op: "append_sections", sections: [{ title: "C", blocks: [] }] },
  ] });
  assert.ok(!r.error, r.error);
  assert.equal(r.data.description, "dd");
  assert.deepEqual(r.data.sections.map((s) => s.title), ["B", "A", "C"]);
  assert.equal(validateLesson(r.data).ok, true);
  assert.match(outlineLesson(r.data), /2\.1 \[question\] essay: p/);
});

test("outline + clone helpers", () => {
  assert.match(outlineQuiz(baseQuiz()), /3\. \[essay\] three/);
  const clone = quizToDraftInput({ meta: { id: "X", path: "p", author_id: "a", title: "T", source: "not a url" }, questions: [{ q: "q", options: ["a", "b"], correct: 1 }] });
  assert.equal(clone.source, "");
  assert.equal(validateQuiz(clone).ok, true);
  const l = lessonToDraftInput({ title: "T", description: "d", source: "https://a.b", content: { sections: [{ title: "s", blocks: [{ type: "markdown", body: "x" }] }] } });
  assert.equal(validateLesson(l).ok, true);
});

import { validateNotebook as vnb, notebookToDraftInput as nb2draft, outlineNotebook as outNb } from "../supabase/functions/mcp/lib.ts";

test("notebook challenges: validated, normalized, counted and round-tripped", () => {
  const ok = vnb({ title: "t", runtime: "cpp", cells: [
    { type: "markdown", source: "Print the sum" },
    { type: "code", source: "// TODO", challenge: { expectedOutput: "7", testStdin: "3 4", hint: " add ", solution: "int main(){}" } },
  ] });
  assert.equal(ok.ok, true, ok.errors.join("|"));
  assert.equal(ok.stats.challenges, 1);
  assert.equal(ok.data.cells[1].challenge.hint, "add");
  assert.match(outNb(ok.data), /🏁challenge/);
  assert.deepEqual(nb2draft({ runtime: "cpp", content: { cells: ok.data.cells } }).cells[1].challenge.testStdin, "3 4");
  const bad = (challenge, runtime = "matlab", type = "code") => vnb({ title: "t", runtime, cells: [{ type, source: "x", challenge }] });
  assert.equal(bad({ expectedOutput: "1", matchMode: "fuzzy" }).ok, false);
  assert.equal(bad({ expectedOutput: "(", matchMode: "regex" }).ok, false);
  assert.equal(bad({}).ok, false);
  assert.equal(bad({ expectedOutput: "1", testStdin: "x" }).ok, false, "stdin is C++ only");
  assert.equal(bad({ expectedOutput: "1", tolerance: 0.1 }).ok, false, "tolerance needs numeric");
  assert.equal(bad({ expectedOutput: "1" }, "matlab", "markdown").ok, false);
  assert.equal(bad({ expectedOutput: "1", extra: 1 }).ok, false);
  assert.ok(AUTHORING_GUIDE.notebook.includes("Challenges"));
});

test("validateQuiz / validateLesson keep Complete (fill-in-the-blank) questions", async () => {
  const { validateQuiz, validateLesson } = await import("../supabase/functions/mcp/lib.ts");
  const quiz = validateQuiz({
    title: "T",
    description: "d",
    source: "",
    questions: [{ q: "Capital: {{Cairo|القاهرة}}", questionKind: "complete", explanation: "e", strictMatch: true }],
  });
  assert.equal(quiz.ok, true, JSON.stringify(quiz.errors));
  assert.equal(quiz.stats.complete, 1);
  assert.equal(quiz.data.questions[0].questionKind, "complete");
  assert.equal(quiz.data.questions[0].options, undefined);
  const bad = validateQuiz({ title: "T", description: "d", source: "", questions: [{ q: "no blanks", questionKind: "complete", explanation: "e" }] });
  assert.equal(bad.ok, false);
  const lesson = validateLesson({
    title: "L",
    description: "d",
    source: "",
    sections: [{ title: "S", blocks: [{ type: "question", questionKind: "complete", prompt: "x {{y}}", explanation: "e" }] }],
  });
  assert.equal(lesson.data.sections[0].blocks[0].questionKind, "complete");
});

test("protocol version negotiation, UUID guard, PostgREST escaping, and YouTube draft outline", async () => {
  const {
    negotiateProtocolVersion,
    isUuid,
    escapePostgrestLike,
    outlineYoutubeDraft,
    draftUrl,
    validateNotebook,
  } = await import("../supabase/functions/mcp/lib.ts");

  assert.equal(negotiateProtocolVersion("2025-06-18"), "2025-06-18");
  assert.equal(negotiateProtocolVersion("2024-11-05"), "2024-11-05");
  assert.equal(negotiateProtocolVersion("2099-01-01"), "2025-03-26");
  assert.equal(negotiateProtocolVersion(undefined), "2025-03-26");

  assert.equal(isUuid("99e44474-2c90-4986-97e7-43a24885b7c3"), true);
  assert.equal(isUuid("some-slug"), false);
  assert.equal(isUuid(""), false);

  assert.equal(escapePostgrestLike("Lec 9: Slicing, Video (1)%*\\"), "Lec 9: Slicing  Video  1");
  assert.equal(draftUrl("youtube_video", "abcdefghjk"), "https://basmagi-quiz.vercel.app/my-content?draft=abcdefghjk");

  const ytVidOutline = outlineYoutubeDraft("youtube_video", { youtubeId: "abc12345678", meta: { title: "Demo", channelTitle: "Chan", durationSeconds: 90 } });
  assert.match(ytVidOutline, /youtubeId: abc12345678/);
  const ytPlOutline = outlineYoutubeDraft("youtube_playlist", { playlist: { id: "PL1234567890", title: "Course", channelTitle: "Chan" }, items: [{ title: "Ep 1" }] });
  assert.match(ytPlOutline, /items: 1/);

  // Notebook size cap aligns with LIMITS.notebookBytes (300 KB), not 200 KB.
  const bigMarkdown = "a".repeat(19_000);
  const cells = Array.from({ length: 12 }, () => ({ type: "markdown", source: bigMarkdown }));
  const nb = validateNotebook({ title: "Big NB", runtime: "matlab", cells });
  assert.equal(nb.ok, true, JSON.stringify(nb.errors));
});

test("validateQuiz accepts correctIndex / correctIndexes without mutating input", () => {
  const input = {
    title: "Gemini-safe quiz",
    description: "d",
    questions: [
      { q: "Single?", options: ["a", "b"], correctIndex: 1, explanation: "e" },
      { q: "Multi?", options: ["a", "b", "c"], correctIndexes: [0, 2], multiSelect: true, explanation: "e" },
    ],
  };
  const snap = JSON.stringify(input);
  const res = validateQuiz(input);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.deepEqual(res.data.questions[0].correct, [1]);
  assert.deepEqual(res.data.questions[1].correct, [0, 2]);
  assert.equal(res.data.questions[1].multiSelect, true);
  assert.equal(JSON.stringify(input), snap);
});

test("checkRateLimit enforces sliding window limits and resets after expiry", async () => {
  const { checkRateLimit } = await import("../supabase/functions/mcp/lib.ts");
  assert.equal(checkRateLimit("test-bucket", "ip-1", 2, 60_000, 1000).allowed, true);
  assert.equal(checkRateLimit("test-bucket", "ip-1", 2, 60_000, 2000).allowed, true);
  const blocked = checkRateLimit("test-bucket", "ip-1", 2, 60_000, 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 58);
  assert.equal(checkRateLimit("test-bucket", "ip-2", 2, 60_000, 3000).allowed, true);
  assert.equal(checkRateLimit("test-bucket", "ip-1", 2, 60_000, 62_000).allowed, true);
});
