// ============================================================================
// public/src/features/home/course-count.js
// COURSE ITEM COUNT — recursive exam-count for category cards
// ============================================================================

import { LIBRARY_KEY } from "../../shared/library-key.js";
import { getCategoryTree } from "./app-state.js";
import { getFromStorage } from "../../shared/storage-helpers.js";
import { isRowReachable } from "./user-content-folders.js";
import { totalItems, contentChips, formatTotalItems, EMPTY_TEXT } from "./folder-card-model.js";
import { createChips } from "./folder-card-parts.js";

let cache = new WeakMap();

/**
 * Clears the memoized counts. Not required for correctness (see above) but
 * available for callers that want an explicit, deterministic reset.
 */
export function resetCourseItemCountCache() {
  cache = new WeakMap();
}

/**
 * Recursively count only the actual quiz/exam leaves under a category node.
 * Subfolders are never counted as quizzes themselves — we recurse into them.
 *
 * Example:
 *   Course (3 exams) + SubA (4 exams) + SubB (4 exams)  →  11  (not 5)
 */
export function getCourseItemCount(category) {
  if (!category) return 0;
  if (cache.has(category)) return cache.get(category);

  // Direct exams on this node
  let count = Array.isArray(category.exams) ? category.exams.length : 0;

  // Recurse into sub-categories — add their quiz counts, NOT +1 per folder
  if (Array.isArray(category.subcategories)) {
    const categoryTree = getCategoryTree();
    for (const subKey of category.subcategories) {
      const sub = categoryTree?.[subKey];
      if (sub) count += getCourseItemCount(sub);
    }
  }

  cache.set(category, count);
  return count;
}

/**
 * Drops "orphaned" rows from a flat basmagi_library array — rows that aren't
 * genuinely reachable from a root (parentId === null) node.
 *
 * @param {Array} userContent - raw entries from the "basmagi_library" key
 * @returns {Array} only the rows genuinely reachable from a root node
 */
function pruneOrphanedRows(userContent) {
  const rows = userContent || [];
  const byId = new Map(
    rows.map((row) => [row?.id || row?.meta?.id, row]).filter(([id]) => id),
  );
  return rows.filter((row) => isRowReachable(row, rows, byId));
}

/**
 * Breaks down the flat "basmagi_library" localStorage array into counts of
 * quizzes, lessons, notebooks, folders, and courses (by meta.type — entries
 * without a meta.type are plain quizzes). Used for the "محتواي" root card, whose subtext
 * previously just used the array's raw .length and labeled everything as
 * "exams", even when the list actually contained folders/courses too.
 *
 * Orphaned rows (see pruneOrphanedRows above) are excluded before counting,
 * so a partially-cascaded delete can't inflate these numbers past what's
 * actually visible in the "محتواي" view.
 *
 * @param {Array} userContent - raw entries from the "basmagi_library" key
 * @returns {{quizCount: number, lessonCount: number, notebookCount: number, videoCount: number, playlistCount: number, folderCount: number, courseCount: number, total: number}}
 */
export function getUserContentBreakdown(userContent) {
  let quizCount = 0;
  let lessonCount = 0;
  let notebookCount = 0;
  let videoCount = 0;
  let playlistCount = 0;
  let folderCount = 0;
  let courseCount = 0;
  for (const row of pruneOrphanedRows(userContent)) {
    if (row?.meta?.type === "course") courseCount += 1;
    else if (row?.meta?.type === "folder") folderCount += 1;
    else if (row?.meta?.type === "lesson") lessonCount += 1;
    else if (row?.meta?.type === "notebook") notebookCount += 1;
    else if (row?.meta?.type === "youtube_video") videoCount += 1;
    else if (row?.meta?.type === "youtube_playlist") playlistCount += 1;
    else quizCount += 1;
  }
  return {
    quizCount,
    lessonCount,
    notebookCount,
    videoCount,
    playlistCount,
    folderCount,
    courseCount,
    total: quizCount + lessonCount + notebookCount + videoCount + playlistCount + folderCount + courseCount,
  };
}

/** Map a user-content breakdown to the folder-card counts shape (courses + folders → subfolderCount). */
export function userContentToFolderCounts(breakdown) {
  const b = breakdown || {};
  return {
    quizCount: b.quizCount || 0,
    lessonCount: b.lessonCount || 0,
    notebookCount: b.notebookCount || 0,
    videoCount: b.videoCount || 0,
    playlistCount: b.playlistCount || 0,
    subfolderCount: (b.folderCount || 0) + (b.courseCount || 0),
  };
}

/**
 * Compact content counts for the "محتواي" root card.
 *
 * Courses and folders stay out of the visible line so it can remain one
 * line; they still appear in the card tooltip and the ⋮ menu. If the
 * workspace only has courses/folders, those counts become the visible
 * fallback so the card does not look empty.
 */
export function formatUserContentBreakdown({
  quizCount,
  lessonCount = 0,
  notebookCount = 0,
  videoCount = 0,
  playlistCount = 0,
  folderCount = 0,
  courseCount = 0,
  total,
}, { includeCourses = false, includeFolders = false } = {}) {
  if (total === 0) return "لا يوجد محتوى بعد";
  const countLabel = (count, one, two, plural, plural11Plus = plural) => {
    if (count === 1) return one;
    if (count === 2) return two;
    if (count <= 10) return `${count} ${plural}`;
    return `${count} ${plural11Plus}`;
  };
  const parts = [
    quizCount ? countLabel(quizCount, "امتحان واحد", "امتحانان", "امتحانات", "امتحان") : "",
    lessonCount ? countLabel(lessonCount, "درس واحد", "درسان", "دروس", "درس") : "",
    notebookCount ? countLabel(notebookCount, "دفتر واحد", "دفتران", "دفاتر", "دفتر") : "",
    videoCount ? countLabel(videoCount, "فيديو واحد", "فيديوهان", "فيديوهات", "فيديو") : "",
    playlistCount ? countLabel(playlistCount, "قائمة تشغيل", "قائمتا تشغيل", "قوائم تشغيل", "قائمة تشغيل") : "",
  ].filter(Boolean);
  if ((includeCourses || parts.length === 0) && courseCount) {
    parts.push(countLabel(courseCount, "مادة واحدة", "مادتان", "مواد", "مادة"));
  }
  if ((includeFolders || parts.length === 0) && folderCount) {
    parts.push(countLabel(folderCount, "مجلد واحد", "مجلدان", "مجلدات", "مجلد"));
  }
  return parts.join(" · ") || "لا يوجد محتوى بعد";
}

export function formatArabicQuestionCount(count) {
  if (!count || count === 0) return "لا أسئلة";
  if (count === 1) return "سؤال واحد";
  if (count === 2) return "سؤالين";
  if (count >= 3 && count <= 10) return `${count} أسئلة`;
  return `${count} سؤال`;
}

/**
 * Soft localStorage size ceiling for the "basmagi_library" key, in bytes.
 * localStorage generally caps around 5–10MB total (across every key on the
 * origin, not just this one), so this is deliberately conservative — a
 * warning well before writes actually start failing, not a hard technical
 * limit. See getUserContentStorageWarning() below.
 */
const USER_CONTENT_STORAGE_WARNING_BYTES = 2 * 1024 * 1024; // 2MB

/**
 * Checks the raw serialized size of the "basmagi_library" localStorage value
 * and returns a warning message once it's large enough to be a real risk —
 * either of hitting the browser's storage quota (writes silently start
 * failing past that point) or of just being unusually bloated (accumulated
 * orphan rows from a past bug — see A6 in the restriction/rules plan).
 *
 * Deliberately a *soft* ceiling with no automatic action taken — see
 * deleteAllUserContent()'s doc comment for why an automatic cleanup
 * heuristic is the wrong call for real user data. This just surfaces the
 * number so the user can decide (export via exportUserContentAsJson(),
 * manually delete some items, or reach for "حذف الكل").
 *
 * @param {string} [rawValue] - the raw JSON string as stored; re-reads from
 *   storage if omitted.
 * @returns {{warn: boolean, bytes: number, message?: string}}
 */
export function getUserContentStorageWarning(rawValue) {
  const raw = rawValue ?? getFromStorage(LIBRARY_KEY, "[]");
  const bytes = new Blob([raw]).size;
  if (bytes < USER_CONTENT_STORAGE_WARNING_BYTES) {
    return { warn: false, bytes };
  }
  const mb = (bytes / (1024 * 1024)).toFixed(1);
  return {
    warn: true,
    bytes,
    message: `حجم بيانات "محتواي" أصبح كبيراً (${mb} ميجابايت) وقد يتسبب ذلك في مشاكل عند الحفظ لاحقاً. يمكنك تصدير نسخة احتياطية أو حذف بعض العناصر غير المستخدمة.`,
  };
}

/**
 * Exports the raw "basmagi_library" localStorage value as a downloadable JSON
 * file, named with today's date so repeated exports don't overwrite each
 * other in the user's downloads folder.
 *
 * Added per Part D of the restriction/rules plan: investigating this key
 * previously required opening devtools and manually running
 * `copy(localStorage.getItem('basmagi_library'))` — this gives every user (not
 * just ones comfortable with devtools) a one-click way to get the same data
 * out, both as a debugging aid and as a manual backup before a destructive
 * action like "حذف الكل" (deleteAllUserContent in user-content-folders.js).
 */
export function exportUserContentAsJson() {
  const raw = getFromStorage(LIBRARY_KEY, "[]");
  // Re-serialize with indentation for human readability rather than
  // exporting the raw single-line storage string as-is — this file is meant
  // to be opened and inspected, not just round-tripped back in.
  let pretty = raw;
  try {
    pretty = JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    // If it somehow isn't valid JSON, export the raw string as a fallback
    // rather than throwing away the export entirely.
  }
  const blob = new Blob([pretty], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `my-content-backup-${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Patches the already-rendered "محتواي" card's subtext in place, instead
 * of waiting for the next full renderRootCategories() call (root-view.js).
 *
 * Lives here (rather than in root-view.js, which creates the card) so both
 * category-view.js and item-card.js can call it after their own copy
 * handlers without creating a circular import with root-view.js.
 */
export function refreshUserContentCard() {
  const card = document.querySelector(
    '[data-user-content-card="true"]',
  );
  if (!card) return;
  const face = card.querySelector(".face");
  const subtextEl = card.querySelector(".face s");
  if (!face || !subtextEl) return;
  const userContent = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
  const breakdown = getUserContentBreakdown(userContent);
  const counts = userContentToFolderCounts(breakdown);
  const total = totalItems(counts);
  const chips = contentChips(counts);
  const fullSummary = formatUserContentBreakdown(breakdown, {
    includeCourses: true,
    includeFolders: true,
  });
  subtextEl.textContent = total ? formatTotalItems(total) : EMPTY_TEXT;
  subtextEl.title = fullSummary;
  face.setAttribute("aria-label", `محتواي, ${fullSummary}`);
  face.querySelector(".fc-chips")?.remove();
  if (chips.length) face.appendChild(createChips(chips));
}
