// =============================================================================
// public/src/features/home/folder-card-model.js
// Pure model of the glass folder card (item-card.js → createFolderCard): turns
// the per-folder counts into what the card draws — the files peeking from the
// pocket, the compact count chips, the Arabic summary and the aria-label.
// No DOM / storage imports: unit-tested in tests/folder-card-model.test.js.
// =============================================================================

import { formatFolderAndQuizCount } from "./folder-counts.js";

/** The kinds of thing a folder can hold, in the order chips are drawn. */
export const FILE_KINDS = ["quiz", "lesson", "notebook", "youtube", "folder"];

/** Most files drawn in the pocket. */
export const MAX_FILES = 3;

/** Shown (as the card's second line) when a folder has nothing in it. */
export const EMPTY_TEXT = "لا يوجد محتوى بعد";

/** Chips show «99+» above this, to stay compact. */
const CHIP_CAP = 99;

const asCount = (n) => {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) && v > 0 ? v : 0;
};

/**
 * Sanitised counts: every field a non-negative integer, missing fields 0. Accepts what
 * `getFolderContentsCount` (user folders) and `getCategoryContentsStats` (platform folders) return.
 * @returns {{quizCount:number, lessonCount:number, notebookCount:number, videoCount:number, playlistCount:number, subfolderCount:number}}
 */
export function normalizeCounts(counts) {
  const c = counts || {};
  return {
    quizCount: asCount(c.quizCount),
    lessonCount: asCount(c.lessonCount),
    notebookCount: asCount(c.notebookCount),
    videoCount: asCount(c.videoCount),
    playlistCount: asCount(c.playlistCount),
    subfolderCount: asCount(c.subfolderCount),
  };
}

/** Counts per file kind. Videos and playlists are both «youtube». */
export function countsByKind(counts) {
  const c = normalizeCounts(counts);
  return {
    quiz: c.quizCount,
    lesson: c.lessonCount,
    notebook: c.notebookCount,
    youtube: c.videoCount + c.playlistCount,
    folder: c.subfolderCount,
  };
}

export function totalItems(counts) {
  const k = countsByKind(counts);
  return FILE_KINDS.reduce((sum, kind) => sum + k[kind], 0);
}

/**
 * The kinds of the files to draw in the pocket, front-most first (at most `max`, never more than
 * the folder holds). Every kind present gets a file before any kind gets a second one, and the
 * biggest groups come first, so a folder of 5 exams and 1 lesson shows exam, lesson, exam.
 * @returns {Array<"quiz"|"lesson"|"notebook"|"youtube"|"folder">}
 */
export function pocketFiles(counts, max = MAX_FILES) {
  const k = countsByKind(counts);
  const limit = Math.min(Math.max(0, Math.floor(max)), totalItems(counts));
  const rank = (a, b) => k[b] - k[a] || FILE_KINDS.indexOf(a) - FILE_KINDS.indexOf(b);
  const present = FILE_KINDS.filter((kind) => k[kind] > 0).sort(rank);
  const files = present.slice(0, limit);
  const left = { ...k };
  for (const kind of files) left[kind] -= 1;
  while (files.length < limit) {
    const next = FILE_KINDS.filter((kind) => left[kind] > 0).sort((a, b) => left[b] - left[a] || FILE_KINDS.indexOf(a) - FILE_KINDS.indexOf(b))[0];
    files.push(next);
    left[next] -= 1;
  }
  return files;
}

/** The kind that holds the most, or "empty". Ties go to the earlier kind in FILE_KINDS. */
export function dominantKind(counts) {
  const k = countsByKind(counts);
  let best = "empty";
  let top = 0;
  for (const kind of FILE_KINDS) {
    if (k[kind] > top) { top = k[kind]; best = kind; }
  }
  return best;
}

/** Arabic count phrase of one kind: «3 امتحانات», «دفتران», «قائمة تشغيل»... */
function kindLabel(kind, counts) {
  const c = normalizeCounts(counts);
  switch (kind) {
    case "quiz": return formatFolderAndQuizCount(0, c.quizCount);
    case "lesson": return formatFolderAndQuizCount(0, 0, c.lessonCount);
    case "notebook": return formatFolderAndQuizCount(0, 0, 0, c.notebookCount);
    case "youtube": return formatFolderAndQuizCount(0, 0, 0, 0, c.videoCount, c.playlistCount);
    default: return formatFolderAndQuizCount(c.subfolderCount, 0);
  }
}

/**
 * Compact count chips, one per kind present, in FILE_KINDS order.
 * `text` is what is drawn («99+» when large); `label` is the full Arabic phrase (for the aria-label).
 * @returns {Array<{kind:string, count:number, text:string, label:string}>}
 */
export function contentChips(counts) {
  const k = countsByKind(counts);
  return FILE_KINDS.filter((kind) => k[kind] > 0).map((kind) => ({
    kind,
    count: k[kind],
    text: k[kind] > CHIP_CAP ? `${CHIP_CAP}+` : String(k[kind]),
    label: kindLabel(kind, counts),
  }));
}

/** Full Arabic summary («مجلدان · 3 امتحانات · درس واحد»), or «لا يوجد محتوى بعد» for an empty folder. */
export function summarizeContents(counts) {
  const c = normalizeCounts(counts);
  if (!totalItems(c)) return EMPTY_TEXT;
  return formatFolderAndQuizCount(c.subfolderCount, c.quizCount, c.lessonCount, c.notebookCount, c.videoCount, c.playlistCount);
}

/** «عنصر واحد» / «عنصران» / «5 عناصر» / «12 عنصراً»: the short second line of a non-empty folder. */
export function formatTotalItems(total) {
  const n = asCount(total);
  if (n === 1) return "عنصر واحد";
  if (n === 2) return "عنصران";
  if (n >= 3 && n <= 10) return `${n} عناصر`;
  return `${n} عنصراً`;
}

/** The aria-label of the card: «مجلد <title>، <summary>». */
export function folderAriaLabel(title, summary) {
  return `مجلد ${title}${summary ? `، ${summary}` : ""}`;
}

/**
 * Where the label sits on the front panel. The design this ports is left-to-right, so its
 * «left» is the inline START and its «right» the inline END: in Arabic they land on the right
 * and left, and the whole folder is mirrored with them.
 */
const PLACEMENTS = {
  "bottom-start": "bottom-start", "top-start": "top-start", "top-end": "top-end",
  "bottom-left": "bottom-start", "top-left": "top-start", "top-right": "top-end",
};
export const DEFAULT_PLACEMENT = "bottom-start";

export function resolveLabelPlacement(place) {
  return PLACEMENTS[place] || DEFAULT_PLACEMENT;
}

/**
 * Everything createFolderCard needs to draw. `contents` is the counts object; without it (a card
 * whose contents are unknown, e.g. a search hit) the pocket stays closed and `subtext` is the second line.
 * @param {{title:string, subtext?:string, contents?:object|null, labelPlacement?:string}} o
 */
export function buildFolderCardModel(o) {
  const title = o.title ?? "";
  const known = o.contents != null;
  if (!known) {
    return {
      known: false, empty: false, dominant: "unknown", files: [], chips: [],
      meta: o.subtext || "", ariaLabel: folderAriaLabel(title, o.subtext || ""),
      placement: resolveLabelPlacement(o.labelPlacement),
    };
  }
  const total = totalItems(o.contents);
  return {
    known: true,
    empty: total === 0,
    dominant: dominantKind(o.contents),
    files: pocketFiles(o.contents),
    chips: contentChips(o.contents),
    meta: total ? formatTotalItems(total) : EMPTY_TEXT,
    ariaLabel: folderAriaLabel(title, summarizeContents(o.contents)),
    placement: resolveLabelPlacement(o.labelPlacement),
  };
}
