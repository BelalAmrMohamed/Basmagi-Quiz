import test from "node:test";
import assert from "node:assert/strict";
import { FILE_KINDS, EMPTY_TEXT, normalizeCounts, countsByKind, totalItems, pocketFiles, dominantKind, contentChips, summarizeContents, formatTotalItems, folderAriaLabel, resolveLabelPlacement, buildFolderCardModel } from "../public/src/features/home/folder-card-model.js";
import { resolveFolderPath } from "../api/_folderPath.js";
import { planSync, notebookFolderName } from "../public/src/shared/folder-sync.js";
import { routeFile } from "../public/src/shared/runtime-config.js";
import { normalizeSource, formatInfoDate, parseQuizPath, buildInfoModel } from "../public/src/components/quiz-info-modal/info-model.js";
import { buildInfoBodyHtml, buildQuizInfoModalHtml } from "../public/src/components/quiz-info-modal/quiz-info-html.js";
import { validateTrackPath } from "../scripts/lib/quizPath.js";
import { validatePath, validateQuizPayload } from "../api/_validateQuiz.js";

// ── folder-card-model ──
{
const C = (o) => ({ quizCount: 0, lessonCount: 0, notebookCount: 0, videoCount: 0, playlistCount: 0, subfolderCount: 0, ...o });

test("normalizeCounts: missing, negative, fractional and junk values become safe integers", () => {
  assert.deepEqual(normalizeCounts(null), C({}));
  assert.deepEqual(normalizeCounts({ quizCount: -3, lessonCount: "4", notebookCount: 2.9, videoCount: NaN, playlistCount: undefined }), C({ lessonCount: 4, notebookCount: 2 }));
});

test("countsByKind folds videos and playlists into «youtube»", () => {
  assert.deepEqual(countsByKind(C({ videoCount: 2, playlistCount: 1, subfolderCount: 4 })), { quiz: 0, lesson: 0, notebook: 0, youtube: 3, folder: 4 });
  assert.equal(totalItems(C({ quizCount: 1, videoCount: 2, playlistCount: 1 })), 4);
});

test("pocketFiles: empty folder → no files; never more than 3 or than the folder holds", () => {
  assert.deepEqual(pocketFiles(C({})), []);
  assert.deepEqual(pocketFiles(C({ quizCount: 1 })), ["quiz"]);
  assert.deepEqual(pocketFiles(C({ quizCount: 2 })), ["quiz", "quiz"]);
  assert.equal(pocketFiles(C({ quizCount: 40 })).length, 3);
  assert.deepEqual(pocketFiles(C({ quizCount: 9 }), 0), []);
});

test("pocketFiles: every kind present gets a file before any kind gets a second one", () => {
  assert.deepEqual(pocketFiles(C({ quizCount: 5, lessonCount: 1 })), ["quiz", "lesson", "quiz"]);
  assert.deepEqual(pocketFiles(C({ quizCount: 1, lessonCount: 1 })), ["quiz", "lesson"]);
});

test("pocketFiles: with more than 3 kinds the biggest groups win, ties keep the FILE_KINDS order", () => {
  const c = C({ quizCount: 1, lessonCount: 5, notebookCount: 3, videoCount: 1, subfolderCount: 9 });
  assert.deepEqual(pocketFiles(c), ["folder", "lesson", "notebook"]);
  assert.deepEqual(pocketFiles(C({ quizCount: 1, lessonCount: 1, notebookCount: 1, videoCount: 1, subfolderCount: 1 })), ["quiz", "lesson", "notebook"]);
  assert.ok(pocketFiles(c).every((k) => FILE_KINDS.includes(k)));
});

test("pocketFiles: a playlist and a video are both a YouTube file", () => {
  assert.deepEqual(pocketFiles(C({ videoCount: 1, playlistCount: 1 })), ["youtube", "youtube"]);
});

test("dominantKind", () => {
  assert.equal(dominantKind(C({})), "empty");
  assert.equal(dominantKind(C({ quizCount: 2, lessonCount: 7 })), "lesson");
  assert.equal(dominantKind(C({ quizCount: 3, lessonCount: 3 })), "quiz");
  assert.equal(dominantKind(C({ videoCount: 1, playlistCount: 2, notebookCount: 2 })), "youtube"); // 1 + 2 = 3 YouTube items
  assert.equal(dominantKind(C({ videoCount: 1, playlistCount: 2, notebookCount: 3 })), "notebook"); // tie → earlier kind
});

test("contentChips: one per kind present, in FILE_KINDS order, with the Arabic label", () => {
  const chips = contentChips(C({ subfolderCount: 2, quizCount: 3, lessonCount: 1, videoCount: 1, playlistCount: 1 }));
  assert.deepEqual(chips.map((c) => [c.kind, c.text]), [["quiz", "3"], ["lesson", "1"], ["youtube", "2"], ["folder", "2"]]);
  assert.deepEqual(chips.map((c) => c.label), ["3 امتحانات", "درس واحد", "فيديو واحد · قائمة تشغيل", "مجلدان"]);
  assert.deepEqual(contentChips(C({})), []);
});

test("contentChips: large counts stay compact", () => {
  const [chip] = contentChips(C({ quizCount: 250 }));
  assert.equal(chip.text, "99+");
  assert.equal(chip.count, 250);
});

test("summarizeContents: Arabic plurals; an empty folder says «لا يوجد محتوى بعد»", () => {
  assert.equal(EMPTY_TEXT, "لا يوجد محتوى بعد");
  assert.equal(summarizeContents(C({})), EMPTY_TEXT);
  assert.equal(summarizeContents(null), EMPTY_TEXT);
  assert.equal(summarizeContents(C({ subfolderCount: 1, quizCount: 3, notebookCount: 2 })), "مجلد واحد · 3 امتحانات · دفتران");
});

test("formatTotalItems", () => {
  assert.deepEqual([1, 2, 3, 10, 11, 120].map(formatTotalItems), ["عنصر واحد", "عنصران", "3 عناصر", "10 عناصر", "11 عنصراً", "120 عنصراً"]);
});

test("folderAriaLabel carries the title and the contents summary", () => {
  assert.equal(folderAriaLabel("الفصل الأول", "3 امتحانات"), "مجلد الفصل الأول، 3 امتحانات");
  assert.equal(folderAriaLabel("x", ""), "مجلد x");
});

test("resolveLabelPlacement: the design's left/right are the inline start/end (mirrored in RTL), unknown → bottom-start", () => {
  assert.equal(resolveLabelPlacement("bottom-left"), "bottom-start");
  assert.equal(resolveLabelPlacement("top-left"), "top-start");
  assert.equal(resolveLabelPlacement("top-right"), "top-end");
  assert.equal(resolveLabelPlacement("top-end"), "top-end");
  assert.equal(resolveLabelPlacement(undefined), "bottom-start");
  assert.equal(resolveLabelPlacement("bottom-right"), "bottom-start");
});

test("buildFolderCardModel: empty folder", () => {
  const m = buildFolderCardModel({ title: "فارغ", contents: C({}) });
  assert.equal(m.empty, true);
  assert.equal(m.dominant, "empty");
  assert.deepEqual(m.files, []);
  assert.deepEqual(m.chips, []);
  assert.equal(m.meta, EMPTY_TEXT);
  assert.equal(m.ariaLabel, `مجلد فارغ، ${EMPTY_TEXT}`);
});

test("buildFolderCardModel: folder with content", () => {
  const m = buildFolderCardModel({ title: "الدروس", contents: C({ quizCount: 4, lessonCount: 2 }), labelPlacement: "top-right" });
  assert.equal(m.empty, false);
  assert.equal(m.dominant, "quiz");
  assert.deepEqual(m.files, ["quiz", "lesson", "quiz"]);
  assert.equal(m.chips.length, 2);
  assert.equal(m.meta, "6 عناصر");
  assert.equal(m.ariaLabel, "مجلد الدروس، 4 امتحانات · درسان");
  assert.equal(m.placement, "top-end");
});

test("buildFolderCardModel: unknown contents keep the pocket closed and the given subtext (not «empty»)", () => {
  const m = buildFolderCardModel({ title: "نتيجة بحث", subtext: "5 امتحانات" });
  assert.equal(m.known, false);
  assert.equal(m.empty, false);
  assert.deepEqual(m.files, []);
  assert.equal(m.meta, "5 امتحانات");
  assert.equal(m.ariaLabel, "مجلد نتيجة بحث، 5 امتحانات");
});
}

// ── folder-path-resolve ──
{
const db = (rows, error = null) => ({ from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: rows, error }) }) }) }) });
const rows = [
  { id: "f1", name: "محاضرات", parent_folder_id: null },
  { id: "f2", name: "الأسبوع 1", parent_folder_id: "f1" },
  { id: "f3", name: "الأسبوع 1", parent_folder_id: null },
  { id: "f4", name: "مكرر", parent_folder_id: null },
  { id: "f5", name: "مكرر", parent_folder_id: null },
];

test("empty path means the course root", async () => {
  assert.deepEqual(await resolveFolderPath(db(rows), "c", []), { ok: true, folderId: null });
});
test("walks nested names by parent", async () => {
  assert.deepEqual(await resolveFolderPath(db(rows), "c", ["محاضرات", "الأسبوع 1"]), { ok: true, folderId: "f2" });
  assert.deepEqual(await resolveFolderPath(db(rows), "c", ["الأسبوع 1"]), { ok: true, folderId: "f3" });
});
test("missing, duplicate and db errors are reported", async () => {
  assert.equal((await resolveFolderPath(db(rows), "c", ["غير موجود"])).ok, false);
  assert.equal((await resolveFolderPath(db(rows), "c", ["مكرر"])).ok, false);
  assert.equal((await resolveFolderPath(db(null, { message: "x" }), "c", ["a"])).ok, false);
});
}

// ── folder-sync ──
{
const T0 = 1_000_000;
test("first sync: copies missing files each way, newest wins for clashes", () => {
  const p = planSync([{ path: "a.png", mtime: T0 }, { path: "both.png", mtime: T0 + 10_000 }], [{ path: "b.png", mtime: T0 }, { path: "both.png", mtime: T0 }], {});
  assert.deepEqual(p.toDisk.sort(), ["a.png", "both.png"]);
  assert.deepEqual(p.toBrowser, ["b.png"]);
});
test("changes since the last sync move in the right direction", () => {
  const snap = { "x.png": { l: T0, r: T0 }, "y.png": { l: T0, r: T0 } };
  const p = planSync([{ path: "x.png", mtime: T0 + 60_000 }, { path: "y.png", mtime: T0 }], [{ path: "x.png", mtime: T0 }, { path: "y.png", mtime: T0 + 60_000 }], snap);
  assert.deepEqual(p.toDisk, ["x.png"]);
  assert.deepEqual(p.toBrowser, ["y.png"]);
});
test("deletions are never automatic: previously synced + missing on one side => ask", () => {
  const snap = { "gone-disk.png": { l: T0, r: T0 }, "gone-browser.png": { l: T0, r: T0 } };
  const p = planSync([{ path: "gone-disk.png", mtime: T0 }], [{ path: "gone-browser.png", mtime: T0 }], snap);
  assert.deepEqual(p.askDeleteBrowser, ["gone-disk.png"]);
  assert.deepEqual(p.askDeleteDisk, ["gone-browser.png"]);
  assert.deepEqual(p.toDisk.concat(p.toBrowser), []);
});
test("unchanged files do nothing; tolerance ignores tiny clock differences", () => {
  const snap = { "a.png": { l: T0, r: T0 } };
  const p = planSync([{ path: "a.png", mtime: T0 + 500 }], [{ path: "a.png", mtime: T0 + 900 }], snap);
  assert.deepEqual(p, { toDisk: [], toBrowser: [], askDeleteBrowser: [], askDeleteDisk: [] });
});
test("folder names are safe and stable", () => {
  assert.equal(notebookFolderName('Lecture: 1/2*?', "user_notebook_abcdef123456"), "Lecture 1 2-123456");
});
test("import routing per runtime", () => {
  assert.equal(routeFile("matlab", "Lecture_01.m"), "code");
  assert.equal(routeFile("matlab", "x.ipynb"), "code");
  assert.equal(routeFile("matlab", "Test.PNG"), "workspace");
  assert.equal(routeFile("matlab", "My Nb.notebook.zip"), "bundle");
  assert.equal(routeFile("matlab", "Lecture_01.pdf"), "unsupported");
  assert.equal(routeFile("matlab", "all files.zip"), "unsupported");
});
}

// ── info-model ──
{
test("normalizeSource hides the catalog flag but keeps real sources", () => {
  assert.equal(normalizeSource("platform"), null);
  assert.equal(normalizeSource(" Platform "), null);
  assert.equal(normalizeSource(""), null);
  assert.equal(normalizeSource(null), null);
  assert.equal(normalizeSource("https://example.com/x"), "https://example.com/x");
});

test("formatInfoDate gives YYYY-MM-DD for every stored shape", () => {
  assert.equal(formatInfoDate("2026-11-05"), "2026-11-05");
  assert.equal(formatInfoDate("2026-11-05T10:00:00+00:00"), "2026-11-05");
  assert.equal(formatInfoDate("11/5/2026"), "2026-11-05");
  assert.equal(formatInfoDate("11/5/2026, 3:04:05 PM"), "2026-11-05");
  assert.equal(formatInfoDate(new Date(2026, 10, 5)), "2026-11-05");
  assert.equal(formatInfoDate(null), null);
  assert.equal(formatInfoDate("garbage"), null);
});

test("parseQuizPath never mistakes the term for the course", () => {
  const p = parseQuizPath("quizzes/University/Computer Science/3/1/Data Mining/Midterms/quiz.json");
  assert.equal(p.eduType, "University");
  assert.equal(p.college, "Computer Science");
  assert.equal(p.year, "3");
  assert.equal(p.term, "1");
  assert.equal(p.course, "Data Mining");
  assert.deepEqual(p.folders, ["Midterms"]);
  const f = parseQuizPath("Featured Courses/IELTS/Cambridge 2020/test2.json");
  assert.equal(f.course, "IELTS");
  assert.deepEqual(f.folders, ["Cambridge 2020"]);
  assert.equal(parseQuizPath("a/1/b/q.json").course, "b");
});

test("buildInfoModel: same date format, no equal updated date, hides 'All' college", () => {
  const m = buildInfoModel("lesson", { createdAt: "2026-11-05", updatedAt: "11/6/2026", college: "All", source: "platform" });
  assert.equal(m.created, "2026-11-05");
  assert.equal(m.updated, "2026-11-06");
  assert.equal(m.source, null);
  assert.equal(m.classification.length, 0);
  assert.equal(buildInfoModel("quiz", { createdAt: "2026-11-05", updatedAt: "11/5/2026" }).updated, null);
});

test("shared renderer omits empty parts and never prints 'platform' or a fake source", () => {
  const html = buildInfoBodyHtml(buildInfoModel("notebook", { title: "T", source: "platform", local: true, createdAt: "2026-01-01" }));
  assert.ok(!/platform/i.test(html));
  assert.ok(!html.includes("المصدر"));
  assert.ok(!html.includes("فارغ"));
  assert.ok(html.includes("محلي"));
  assert.ok(!html.includes("info-chips"));
});

test("renderer shows classification chips, trail and escaped values", () => {
  const html = buildInfoBodyHtml(buildInfoModel("lesson", {
    title: "<b>x</b>", eduType: "University", college: "CS", year: 3, term: 1, course: "Data Mining", folders: ["A", "B"],
    createdAt: "2026-11-05", updatedAt: "2026-11-06",
  }));
  assert.ok(html.includes("جامعي") && html.includes("Data Mining") && html.includes("info-trail"));
  assert.ok(html.includes("2026-11-05") && html.includes("2026-11-06"));
  assert.ok(!html.includes("<b>x</b>"));
});

test("quiz modal: المادة is the course, not '1 → course'", () => {
  const html = buildQuizInfoModalHtml({ id: "abc", title: "Q", category: "1 → Data Mining", createdAt: "2026-11-05", syncedAt: "2026-11-06T10:00:00Z", source: "platform" }, 10, null);
  assert.ok(html.includes("Data Mining"));
  assert.ok(!html.includes("1 →") && !html.includes("1 ›"));
  assert.ok(!/platform/i.test(html));
  assert.ok(html.includes("2026-11-06"));
});
}

// ── quiz-path ──
{
test("validateTrackPath accepts configured university years above year two", () => {
  assert.doesNotThrow(() => {
    validateTrackPath("University", {
      college: "Computer Science",
      year: "3",
      term: "1",
      subject: "English II",
    });
  });
});

test("validateTrackPath explains invalid university year and term values", () => {
  assert.throws(
    () => validateTrackPath("University", {
      college: "Computer Science",
      year: "13",
      term: "1",
      subject: "English II",
    }),
    /السنة الدراسية غير صالحة.*1 إلى 12/,
  );
  assert.throws(
    () => validateTrackPath("University", {
      college: "Computer Science",
      year: "3",
      term: "5",
      subject: "English II",
    }),
    /الترم الدراسي غير صالح.*1 إلى 4/,
  );
});

test("validateTrackPath explains missing university placement values", () => {
  assert.throws(
    () => validateTrackPath("University", {
      college: "Computer Science",
      year: "",
      term: "1",
      subject: "English II",
    }),
    /اختر السنة الدراسية/,
  );
});
}

// ── validate-quiz-path ──
{
test("validatePath accepts international names and common punctuation", () => {
  assert.doesNotThrow(() => {
    validatePath({
      name: "Unit 1 | Study Guide & Exercises (By Ziad Ayman)",
      folderSegments: "Biology/Unit 1 | Study Guide & Exercises (By Ziad Ayman)",
    });
    validatePath({
      name: "Français – 日本語 – الأحياء",
    });
  });
});

test("validatePath continues to reject traversal and backslashes", () => {
  assert.throws(
    () => validatePath({ name: "../private" }),
    /INVALID_PATH/,
  );
  assert.throws(
    () => validatePath({ name: "..\\private" }),
    /contains disallowed characters/,
  );
});

test("validateQuizPayload accepts quizzes larger than the former 50 KB limit", () => {
  const question = "س".repeat(60_000);
  assert.doesNotThrow(() => validateQuizPayload({
    meta: { id: "AAAAAAAA", title: "Large quiz" },
    stats: { questionCount: 1, questionTypes: ["Essay"] },
    questions: [{ q: question, answer: "نموذج" }],
  }));
});

test("validateQuizPayload reports a clear error above the 1 MB limit", () => {
  const question = "س".repeat(1_000_000);
  assert.throws(
    () => validateQuizPayload({
      meta: { id: "AAAAAAAA", title: "Too large quiz" },
      stats: { questionCount: 1, questionTypes: ["Essay"] },
      questions: [{ q: question }],
    }),
    /حجم بيانات الامتحان كبير جدًا.*1 ميجابايت/,
  );
});
}
