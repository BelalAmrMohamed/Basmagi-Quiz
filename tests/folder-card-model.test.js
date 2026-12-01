import test from "node:test";
import assert from "node:assert/strict";
import {
  FILE_KINDS, EMPTY_TEXT, normalizeCounts, countsByKind, totalItems, pocketFiles, dominantKind,
  contentChips, summarizeContents, formatTotalItems, folderAriaLabel, resolveLabelPlacement, buildFolderCardModel,
} from "../public/src/features/home/folder-card-model.js";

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
