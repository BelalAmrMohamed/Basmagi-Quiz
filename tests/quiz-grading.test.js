import test from "node:test";
import assert from "node:assert/strict";
import { parseComplete, gradeComplete, completeToPlain, completeToFirstAnswers, degradeCompleteForExport } from "../public/src/shared/complete-question.js";
import { gradeEssay, calculateQuizMetrics, getQuestionKind, inferQuestionType } from "../public/src/shared/rate-answers.js";
import { updateReview, dueQuestions, INTERVAL_DAYS } from "../public/src/shared/review-schedule.js";
import { computeStreak, weeklyProgress, weekStartKey, heatmapFromHistory, mergeHeatmap, isValidGoal, addDays } from "../public/src/shared/streak.js";
import { buildExport, parseProgressFile, exportFileName, maxPointsFor, EXPORT_FORMAT } from "../public/src/shared/progressExport.js";
import { streakGoalHtml } from "../public/src/features/profile/streakGoalCard.js";
import { checkQuiz, checkLesson, cleanSource, LEGACY_AI_SOURCE } from "../public/src/shared/content-rules.js";
import { validateQuiz, validateLesson } from "../supabase/functions/mcp/lib.ts";
import { validateQuizPayload, computeStats } from "../api/_validateQuiz.js";
import { validateLessonContent } from "../api/_validateLesson.js";

// ── complete-question ──
{
test("parses blanks and variants", () => {
  const p = parseComplete("The {{sun|star}} is {{hot}}.");
  assert.equal(p.blanks.length, 2);
  assert.deepEqual(p.blanks[0].answers, ["sun", "star"]);
  assert.equal(p.errors.length, 0);
  assert.equal(completeToPlain("The {{sun}} is"), "The _____ is");
  assert.equal(completeToFirstAnswers("A {{x|y}} b"), "A x b");
});

test("escapes, code and math are ignored", () => {
  const p = parseComplete("\\{{not}} `{{code}}` $x^{{2}}$ {{a\\|b}}");
  assert.equal(p.blanks.length, 1);
  assert.deepEqual(p.blanks[0].answers, ["a|b"]);
  assert.ok(p.marked.startsWith("{{not}}"));
});

test("reports syntax errors", () => {
  assert.equal(parseComplete("a {{b").errors[0].code, "COMPLETE_SYNTAX");
  assert.equal(parseComplete("a {{}}").errors[0].code, "COMPLETE_BLANK_EMPTY");
  assert.equal(parseComplete("a {{b|}}").errors[0].code, "COMPLETE_BLANK_EMPTY");
});

test("grades per blank with partial credit", () => {
  const { blanks } = parseComplete("{{cat|kitten}} and {{dog}} and {{bird}}");
  const g = gradeComplete(blanks, ["KITTEN", "dog", ""], false);
  assert.equal(g.correct, 2);
  assert.equal(g.total, 3);
  assert.equal(g.allCorrect, false);
  assert.ok(Math.abs(g.earned - 2 / 3) < 1e-9);
  assert.equal(g.perBlank[2].empty, true);
});

test("lenient ignores Arabic diacritics, alef forms and digits; strict does not", () => {
  const { blanks } = parseComplete("{{أحمد}} {{3}}");
  assert.equal(gradeComplete(blanks, ["احمد", "٣"], false).allCorrect, true);
  assert.equal(gradeComplete(blanks, ["احمد", "٣"], true).correct, 0);
  assert.equal(gradeComplete(parseComplete("{{Cat}}").blanks, ["cat"], true).allCorrect, false);
  assert.equal(gradeComplete(parseComplete("{{العِلم}}").blanks, ["العلم"], false).allCorrect, true);
});

test("static exports degrade Complete to an open question with an answer key", () => {
  const { questions, userAnswers } = degradeCompleteForExport(
    [{ q: "A {{x|y}} B {{z}}", questionKind: "complete" }, { q: "m", options: ["1", "2"], correct: [0] }],
    [["x", ""], 0],
  );
  assert.equal(questions[0].q, "A _____ B _____");
  assert.equal(questions[0].answer, "1) x / y   2) z");
  assert.equal(questions[0].questionKind, undefined);
  assert.equal(userAnswers[0], "1) x  2) —");
  assert.equal(userAnswers[1], 0);
});
}

// ── rate-answers ──
{
test("gradeEssay awards partial credit for a valid singular essay answer", () => {
  assert.equal(gradeEssay("assignment", "assignment (assignments)"), 3);
});

test("gradeEssay remains case- and punctuation-insensitive", () => {
  assert.equal(gradeEssay("The ASSIGNMENT!", "assignment"), 5);
});

test("gradeEssay gives no credit for a blank response", () => {
  assert.equal(gradeEssay("   ", "assignment"), 0);
});

test("gradeEssay ignores Arabic diacritics (tashkeel) and tatweel", () => {
  assert.equal(gradeEssay("الْعِلْمُ نُورٌ", "العلم نور"), 5);
  assert.equal(gradeEssay("العلم نور", "الْعِلْمُ نُورٌ"), 5);
  assert.equal(gradeEssay("الإســـلام", "الاسلام"), 5);
});

test("gradeEssay treats alef variants as the same letter", () => {
  assert.equal(gradeEssay("احمد", "أحمد"), 5);
  assert.equal(gradeEssay("اسلام", "إسلام"), 5);
  assert.equal(gradeEssay("القران", "القرآن"), 5);
});

test("gradeEssay is not thrown off by Arabic punctuation", () => {
  assert.equal(gradeEssay("الماء والهواء", "الماء، والهواء؟"), 5);
  assert.equal(gradeEssay("«الماء» والهواء", "الماء والهواء"), 5);
});

test("gradeEssay reads Arabic-Indic digits and decimal separator", () => {
  assert.equal(gradeEssay("٤٢", "42"), 5);
  assert.equal(gradeEssay("42", "٤٢"), 5);
  assert.equal(gradeEssay("٣٫٥", "3.5"), 5);
});

test("gradeEssay compares LaTeX answers with what a student types", () => {
  assert.equal(gradeEssay("x^2", "$x^2$"), 5);
  assert.equal(gradeEssay("x^2 + 1", "\\(x^2 + 1\\)"), 5);
  assert.equal(gradeEssay("1/2", "$\\frac{1}{2}$"), 5);
  assert.equal(gradeEssay("نصف قطر الدائرة", "$$\\text{نصف قطر الدائرة}$$"), 5);
  assert.equal(gradeEssay("sin x", "$\\left(\\sin x\\right)$"), 5);
});

test("gradeEssay still gives no credit to unrelated answers", () => {
  assert.equal(gradeEssay("القاهرة", "العلم نور"), 0);
  assert.equal(gradeEssay("x^3", "$x^2$"), 1);
});

test("gradeEssay stays self-contained (it is embedded via toString())", () => {
  const embedded = new Function(`return (${gradeEssay.toString().replace(/^export\s+/, "")})`)();
  assert.equal(embedded("الْعِلْمُ نُورٌ", "العلم نور"), 5);
  assert.equal(embedded("٤٢", "$42$"), 5);
});


test("Complete questions are their own kind and score with partial credit", () => {
  const cq = { q: "{{a}} and {{b}}", questionKind: "complete" };
  assert.equal(getQuestionKind(cq), "complete");
  assert.equal(inferQuestionType(cq), "Complete");
  assert.equal(inferQuestionType({ q: "x", answer: "y" }), "Essay");
  const m = calculateQuizMetrics([cq, { q: "m", options: ["1", "2", "3"], correct: [0] }], [["a", "x"], 0]);
  assert.equal(m.completeCount, 1);
  assert.equal(m.percentage, 75);
  assert.equal(m.isEssayOnly, false);
});
}

// ── review-schedule ──
{
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const q = { q: "2+2?", options: ["3", "4"], correct: 1 };
const at = (n) => new Date(2026, 0, 1 + n, 12);

test("a missed question is due the next day, not the same day", () => {
  const storage = memory();
  updateReview([{ question: q, correct: false }], { storage, now: at(0) });
  assert.equal(dueQuestions({ storage, now: at(0) }).length, 0);
  assert.deepEqual(dueQuestions({ storage, now: at(1) }), [q]);
});

test("correct answers move through the intervals and then retire the card", () => {
  const storage = memory();
  updateReview([{ question: q, correct: false }], { storage, now: at(0) });
  let now = 0;
  for (const days of INTERVAL_DAYS) {
    now += days;
    assert.equal(dueQuestions({ storage, now: at(now - 1) }).length, 0);
    assert.equal(dueQuestions({ storage, now: at(now) }).length, 1);
    updateReview([{ question: q, correct: true }], { storage, now: at(now) });
  }
  assert.equal(dueQuestions({ storage, now: at(now + 400) }).length, 0);
});
}

// ── streak-and-export ──
{
const at = (iso) => new Date(`${iso}T10:00:00Z`);

// ── streak ───────────────────────────────────────────────────────────────────
test("streak: counts consecutive days ending today, or yesterday while today is still open", () => {
  const hm = { "2026-12-01": 1, "2026-12-02": 3, "2026-12-03": 1 };
  assert.deepEqual(computeStreak(hm, at("2026-12-03")), { current: 3, longest: 3, activeToday: true, atRisk: false });
  const open = computeStreak(hm, at("2026-12-04"));
  assert.equal(open.current, 3);
  assert.equal(open.atRisk, true, "alive but not extended today");
  assert.equal(computeStreak(hm, at("2026-12-05")).current, 0, "a whole day without a quiz breaks it");
});

test("streak: longest run is kept after a gap, empty and junk keys are ignored", () => {
  const hm = { "2026-11-01": 1, "2026-11-02": 1, "2026-11-03": 1, "2026-11-04": 1, "2026-11-10": 2, "2026-11-11": 1, bad: 5, "2026-11-12": 0 };
  const s = computeStreak(hm, at("2026-11-11"));
  assert.equal(s.current, 2);
  assert.equal(s.longest, 4);
  assert.deepEqual(computeStreak({}, at("2026-11-11")), { current: 0, longest: 0, activeToday: false, atRisk: false });
});

test("streak: month and year boundaries", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  const hm = { "2026-12-30": 1, "2026-12-31": 1, "2027-01-01": 1 };
  assert.equal(computeStreak(hm, at("2027-01-01")).current, 3);
});

// ── weekly goal ──────────────────────────────────────────────────────────────
test("week starts on Saturday and the goal counts quizzes of this week only", () => {
  assert.equal(weekStartKey(at("2026-12-04")), "2026-11-28"); // Friday 4 Dec 2026 -> Saturday 28 Nov
  assert.equal(weekStartKey(at("2026-11-28")), "2026-11-28");
  const hm = { "2026-11-27": 4, "2026-11-28": 1, "2026-12-01": 2, "2026-12-04": 1 };
  const w = weeklyProgress(hm, 5, at("2026-12-04"));
  assert.equal(w.done, 4);
  assert.equal(w.remaining, 1);
  assert.equal(w.reached, false);
  assert.equal(w.pct, 80);
  assert.equal(w.daysLeft, 0);
  assert.equal(weeklyProgress({ "2026-12-04": 9 }, 5, at("2026-12-04")).reached, true);
  assert.equal(weeklyProgress({ "2026-12-04": 9 }, 5, at("2026-12-04")).pct, 100);
});

test("goal validation and default", () => {
  assert.ok(isValidGoal(1) && isValidGoal(50) && !isValidGoal(0) && !isValidGoal(51) && !isValidGoal(2.5) && !isValidGoal("5"));
  assert.equal(weeklyProgress({}, 999, at("2026-12-04")).goal, 5, "a bad goal falls back to the default of 5");
});

test("history and pending attempts feed the same day map as the server (UTC days)", () => {
  const history = [{ date: "2026-12-03T23:30:00Z" }, { date: "2026-12-03T01:00:00Z" }, { date: "nope" }];
  assert.deepEqual(heatmapFromHistory(history), { "2026-12-03": 2 });
  assert.deepEqual(mergeHeatmap({ "2026-12-03": 1 }, [{ date: "2026-12-04T05:00:00Z" }]), { "2026-12-03": 1, "2026-12-04": 1 });
});

test("the card renders numbers only (no user text), with an edit button only for the owner", () => {
  const summary = { streak: { current: 3, longest: 9, activeToday: false, atRisk: true }, week: { done: 2, goal: 5, pct: 40, remaining: 3, reached: false, daysLeft: 2 } };
  const owner = streakGoalHtml(summary, { editable: true });
  assert.ok(owner.includes("editWeeklyGoalBtn") && owner.includes("2 / 5") && owner.includes("حل امتحاناً اليوم"));
  assert.ok(!streakGoalHtml(summary).includes("editWeeklyGoalBtn"));
});

// ── export ───────────────────────────────────────────────────────────────────
const attempt = (n, extra = {}) => ({ id: `attempt-${String(n).padStart(4, "0")}`, examId: "ex1", title: "Exam", score: 8, total: 10, pointsEarned: 100, date: `2026-11-${String(10 + (n % 15)).padStart(2, "0")}T10:00:00.000Z`, timeElapsed: 60, mode: "exam", ...extra });

test("export has format + version, no pictures and no base64", () => {
  const out = buildExport({
    profile: { displayName: "Sara", bio: "hi", avatarUrl: "https://x/a.webp", socialLinks: { github: "x", evil: "y", linkedin: "data:text/html;base64,AAA" }, weeklyGoal: 7 },
    attempts: [attempt(1)], bookmarks: ["ex1_3", "bad key"], badges: ["first"], now: new Date("2026-12-04T00:00:00Z"),
  });
  assert.equal(out.format, EXPORT_FORMAT);
  assert.equal(out.version, 1);
  assert.deepEqual(out.profile.socialLinks, { github: "x" });
  assert.ok(!("avatarUrl" in out.profile));
  assert.ok(!JSON.stringify(out).includes("data:"));
  assert.deepEqual(out.bookmarks, ["ex1_3"]);
  assert.equal(exportFileName(new Date("2026-12-04T00:00:00Z")), "basmagi-progress-2026-12-04.json");
});

test("import: a round trip is accepted and de-duplicated by id", () => {
  const file = buildExport({ profile: { displayName: "Sara", weeklyGoal: 3 }, attempts: [attempt(1), attempt(1), attempt(2)], bookmarks: ["ex1_0"], now: new Date("2026-12-01T00:00:00Z") });
  const r = parseProgressFile(JSON.stringify(file), Date.parse("2026-12-04T00:00:00Z"));
  assert.equal(r.ok, true);
  assert.equal(r.data.attempts.length, 2);
  assert.equal(r.stats.skipped, 1);
  assert.equal(r.data.profile.weeklyGoal, 3);
});

test("import rejects: not JSON, wrong format, newer version, embedded images, too big, nothing usable", () => {
  const now = Date.parse("2026-12-04T00:00:00Z");
  const good = buildExport({ attempts: [attempt(1)], now: new Date(now) });
  assert.match(parseProgressFile("{nope", now).error, /JSON/);
  assert.match(parseProgressFile(JSON.stringify({ format: "other", version: 1 }), now).error, /ليس ملف تقدّم/);
  assert.match(parseProgressFile(JSON.stringify({ ...good, version: 99 }), now).error, /أحدث/);
  assert.match(parseProgressFile(JSON.stringify({ ...good, profile: { displayName: "x", avatar: "data:image/png;base64,AAAA" } }), now).error, /صور/);
  assert.match(parseProgressFile("x".repeat(1.6 * 1024 * 1024), now).error, /كبير/);
  assert.match(parseProgressFile(JSON.stringify({ ...good, attempts: [] , profile: {}, bookmarks: [] }), now).error, /لا توجد بيانات/);
  assert.equal(parseProgressFile("", now).ok, false);
});

test("import sanitises attempts: bad rows skipped, points clamped to the server ceiling, future dates refused, 200 newest kept", () => {
  const now = Date.parse("2026-12-04T00:00:00Z");
  const rows = [
    attempt(1, { score: 5, total: 10, pointsEarned: 99999 }),
    attempt(2, { score: 11, total: 10 }),
    attempt(3, { examId: "../../x" }),
    attempt(4, { date: "2027-06-01T00:00:00Z" }),
    attempt(5, { date: "1999-01-01T00:00:00Z" }),
    attempt(6, { id: "bad id!" }),
  ];
  const r = parseProgressFile(JSON.stringify({ format: EXPORT_FORMAT, version: 1, attempts: rows }), now);
  assert.equal(r.ok, true);
  assert.equal(r.data.attempts.length, 2, "attempt 1 and the one with a repaired id");
  assert.equal(r.data.attempts.find((a) => a.score === 5).pointsEarned, maxPointsFor(5));
  assert.equal(r.stats.adjusted, 1);
  assert.ok(r.data.attempts.every((a) => /^[A-Za-z0-9_-]{8,64}$/.test(a.id)));

  const many = Array.from({ length: 450 }, (_, i) => attempt(i + 10, { id: `bulk-${String(i).padStart(5, "0")}`, date: new Date(Date.parse("2026-01-01T00:00:00Z") + i * 3600000).toISOString() }));
  const big = parseProgressFile(JSON.stringify({ format: EXPORT_FORMAT, version: 1, attempts: many }), now);
  assert.equal(big.data.attempts.length, 200);
  assert.ok(Date.parse(big.data.attempts[0].date) > Date.parse(big.data.attempts[199].date), "newest first");
});
}

// ── content-rules ──
{
const mcq = { q: "2+2؟", options: ["3", "4"], correct: 1, explanation: "e" };
const uploadQuiz = (meta, questions) => ({
  meta: { id: "ABCDEFGH", ...meta },
  questions,
  stats: computeStats(questions),
});

// Each fixture must be rejected by the shared rules, the MCP wrapper and the upload API.
const quizBad = {
  "title too long": { title: "x".repeat(101), questions: [mcq] },
  "description too long": { title: "t", description: "d".repeat(501), questions: [mcq] },
  "source not a link": { title: "t", source: LEGACY_AI_SOURCE, questions: [mcq] },
  "essay without answer": { title: "t", questions: [{ q: "اشرح", explanation: "e" }] },
  "correct missing": { title: "t", questions: [{ q: "x", options: ["a", "b"], explanation: "e" }] },
  "correct out of range": { title: "t", questions: [{ q: "x", options: ["a", "b"], correct: 5 }] },
  "empty option": { title: "t", questions: [{ q: "x", options: ["a", ""], correct: 0 }] },
  "one option": { title: "t", questions: [{ q: "x", options: ["a"], correct: 0 }] },
};

for (const [name, input] of Object.entries(quizBad)) {
  test(`quiz parity (rejected everywhere): ${name}`, () => {
    assert.ok(checkQuiz(input).errors.length > 0, "shared");
    assert.equal(validateQuiz(input).ok, false, "mcp");
    // upload receives stored shape (no empty-string source; essay keeps answer)
    const questions = input.questions.map((q) => ({ ...q }));
    assert.throws(
      () => validateQuizPayload(uploadQuiz({ title: input.title, description: input.description, source: input.source }, questions)),
      undefined,
      "upload",
    );
  });
}

test("quiz parity: valid quiz passes everywhere; empty source is fine", () => {
  const input = { title: "t", description: "d", source: "", questions: [mcq, { q: "اشرح", answer: "نموذج", explanation: "e" }] };
  assert.equal(checkQuiz(input).errors.length, 0);
  assert.equal(validateQuiz(input).ok, true);
  assert.doesNotThrow(() => validateQuizPayload(uploadQuiz({ title: "t", description: "d", source: "" }, input.questions)));
});

test("quiz: plain-text math and T/F language mismatch are warnings, not errors", () => {
  const r = checkQuiz({
    title: "t",
    questions: [
      { q: "Solve x^2 = 4", options: ["2", "3"], correct: 0, explanation: "e" },
      { q: "Is the sky blue today?", options: ["صح", "خطأ"], correct: 0, explanation: "e" },
      { q: "حل $x^2=4$", options: ["2", "3"], correct: 0, explanation: "e" },
    ],
  });
  assert.equal(r.errors.length, 0);
  assert.ok(r.warnings.some((w) => w.code === "PLAIN_TEXT_MATH" && /1/.test(w.message) && !/3/.test(w.message.split("—")[0])));
  assert.ok(r.warnings.some((w) => w.code === "TF_LABEL_LANGUAGE"));
});

test("cleanSource drops the legacy sentence and non-links", () => {
  assert.equal(cleanSource(LEGACY_AI_SOURCE), "");
  assert.equal(cleanSource("lecture 3"), "");
  assert.equal(cleanSource(" https://a.b/c "), "https://a.b/c");
});

const lessonBad = {
  "too many blocks": { title: "t", sections: [{ title: "s", blocks: Array.from({ length: 41 }, () => ({ type: "markdown", body: "x" })) }] },
  "source not a link": { title: "t", source: "some note", sections: [{ title: "s", blocks: [{ type: "markdown", body: "x" }] }] },
  "essay without model answer": { title: "t", sections: [{ title: "s", blocks: [{ type: "question", questionKind: "essay", prompt: "p" }] }] },
  "lesson-reference not uuid": { title: "t", sections: [{ title: "s", blocks: [{ type: "lesson-reference", lessonId: "local-1" }] }] },
  "notebook-reference not uuid": { title: "t", sections: [{ title: "s", blocks: [{ type: "notebook-reference", notebookId: "nb-1" }] }] },
  "folder-reference missing id": { title: "t", sections: [{ title: "s", blocks: [{ type: "folder-reference" }] }] },
  "course-reference not uuid": { title: "t", sections: [{ title: "s", blocks: [{ type: "courseRef", courseId: "c" }] }] },
};

test("lesson: shared + MCP reject the same fixtures", () => {
  for (const [name, input] of Object.entries(lessonBad)) {
    assert.ok(checkLesson(input, { publish: true }).errors.length > 0, `shared: ${name}`);
    assert.equal(validateLesson(input).ok, false, `mcp: ${name}`);
  }
});

test("lesson upload rejects too many blocks / bad refs with the shared Arabic list", () => {
  const sec = (blocks) => ({ content: { sections: [{ id: "s1", title: "s", blocks }] } }).content;
  assert.throws(
    () => validateLessonContent(sec(Array.from({ length: 41 }, (_, i) => ({ type: "markdown", id: `b${i}`, body: "x" })))),
    /مشكلة/,
  );
  assert.throws(() => validateLessonContent(sec([{ type: "lesson-reference", lessonId: "local-1" }])), /UUID|lessonId/);
});

test("lesson: valid lesson passes shared + MCP", () => {
  const input = { title: "t", description: "d", sections: [{ title: "s", blocks: [{ type: "markdown", body: "نص $x^2$" }] }] };
  assert.equal(checkLesson(input, { publish: true }).errors.length, 0);
  assert.equal(validateLesson(input).ok, true);
});

const UUID_A = "11111111-1111-4111-8111-111111111111";

test("lesson: notebook/folder/course references (kebab + aliases) pass shared + MCP + upload validators", () => {
  const input = {
    title: "t", description: "d",
    sections: [{ title: "s", blocks: [
      { type: "notebook-reference", notebookId: UUID_A },
      { type: "folderRef", folderId: UUID_A },
      { type: "courseRef", courseId: UUID_A },
    ] }],
  };
  assert.equal(checkLesson(input, { publish: true }).errors.length, 0);
  assert.equal(validateLesson(input).ok, true);
  // MCP normalizes aliases to the kebab type.
  assert.deepEqual(validateLesson(input).data.sections[0].blocks.map((b) => b.type), ["notebook-reference", "folder-reference", "course-reference"]);
  const content = { sections: [{ id: "s1", title: "s", blocks: [
    { type: "notebook-reference", notebookId: UUID_A },
    { type: "folder-reference", folderId: UUID_A },
    { type: "course-reference", courseId: UUID_A },
  ] }] };
  assert.doesNotThrow(() => validateLessonContent(content));
  assert.throws(() => validateLessonContent({ sections: [{ id: "s1", title: "s", blocks: [{ type: "folder-reference", folderId: "x" }] }] }), /UUID/);
});

test("Complete quiz question: valid, then each broken shape", async () => {
  const { checkQuiz, checkLesson } = await import("../public/src/shared/content-rules.js");
  const base = { title: "T", description: "d", source: "", questions: [] };
  const ok = checkQuiz({ ...base, questions: [{ q: "Capital: {{Cairo|القاهرة}}", questionKind: "complete", explanation: "e" }] });
  assert.equal(ok.errors.length, 0);
  const code = (q) => checkQuiz({ ...base, questions: [q] }).errors.map((e) => e.code);
  assert.ok(code({ q: "no blanks", questionKind: "complete" }).includes("COMPLETE_NO_BLANKS"));
  assert.ok(code({ q: "{{a}}", questionKind: "complete", options: ["x", "y"] }).includes("COMPLETE_HAS_OPTIONS"));
  assert.ok(code({ q: "{{a}}", questionKind: "complete", answer: "a" }).includes("COMPLETE_HAS_ANSWER"));
  assert.ok(code({ q: "{{a", questionKind: "complete" }).includes("COMPLETE_SYNTAX"));
  assert.ok(code({ q: "x", questionKind: "essay", answer: "a" }).includes("QUESTION_KIND_INVALID"));
  const lesson = checkLesson({ title: "L", description: "d", sections: [{ title: "S", blocks: [{ type: "question", questionKind: "complete", prompt: "{{a}}" }] }] });
  assert.equal(lesson.errors.length, 0);
});
}
