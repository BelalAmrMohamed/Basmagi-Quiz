// =============================================================================
// public/src/components/ai-agent/ai-agent-item-lookup.js
// Pure data-lookup helpers for user-created quizzes/folders/courses
// (`basmagi_library` in localStorage) — split out of
// ai-agent-attach-launcher.js so it has ZERO dependency on ai-agent.js
// (openAIAgentModal/getChatPanelForPageKey). ai-agent-chat.js's own header
// comment explicitly says it stays a self-contained "takes everything via
// options/attachments" component and doesn't import quiz-schema/storage
// helpers directly — but Phase 4's `/`/`@` menu genuinely needs to list
// these items from inside the chat panel itself. Routing that need through
// ai-agent-attach-launcher.js (which imports ai-agent.js, which imports
// createChatPanel from ai-agent-chat.js) would close a real three-file
// import cycle; this module breaks that by holding only the pure lookup
// logic, with no path back to ai-agent.js at all.
//
// ai-agent-attach-launcher.js re-uses these same helpers (see its own
// resolveUserItemAttachment, now a thin wrapper around
// resolveUserItemById here) rather than duplicating the lookup logic.
// =============================================================================

import { LIBRARY_KEY } from "../../shared/library-key.js";
import { getFromStorage } from "../../shared/storage-helpers.js";
import { qz } from "../../features/home/quiz-schema.js";
import { getFolderContentsCount } from "../../features/home/folder-counts.js";
import { normalizeLessonContent } from "../../features/lesson/lesson-schema.js";
import { summarizeNotebook, notebookAttachmentPayload } from "../../shared/notebook-export.js";
import { buildYoutubeAttachment } from "./core/youtube-attachment.js";
import { countAttachmentTree, treeCountFacts, treeCountPayload } from "./core/platform-attachment.js";

const isYoutubeType = (type) => type === "youtube_video" || type === "youtube_playlist";

/** Id of the synthetic «محتواي» root folder attachment (see buildUserRootAttachment). */
export const USER_ROOT_ID = "user-content-root";

/**
 * Reads the flat basmagi_library array from localStorage. Failure-safe (bad
 * JSON, storage unavailable) — callers degrade to an empty list rather
 * than throwing.
 * @returns {object[]}
 */
export function readUserContent() {
  try {
    return JSON.parse(getFromStorage(LIBRARY_KEY, "[]")) || [];
  } catch {
    return [];
  }
}

/**
 * Builds a compact plain-text summary for a single quiz — question count
 * per type, so the assistant has something concrete to reason about
 * without the full question/answer payload inlined into the conversation.
 * @param {object} quiz - a basmagi_library entry (meta/stats/questions shape)
 * @returns {string}
 */
export function summarizeQuiz(quiz) {
  const count = qz(quiz, "count") || quiz.questions?.length || 0;
  const type = qz(quiz, "type");
  const description = qz(quiz, "description");
  const parts = [`عدد الأسئلة: ${count}`];
  if (type) parts.push(`النوع: ${type}`);
  if (description) parts.push(`الوصف: ${description}`);
  return parts.join(" — ");
}

/**
 * Compact plain-text summary for a lesson: section/question counts, and the
 * section titles so the assistant can orient itself without the full body.
 * @param {object} lesson - a basmagi_library entry with meta.type === "lesson"
 * @returns {string}
 */
export function summarizeLesson(lesson) {
  const { sections } = normalizeLessonContent(lesson?.lesson);
  const questions = sections.reduce(
    (n, sec) => n + sec.blocks.filter((b) => b?.type === "question").length,
    0,
  );
  const parts = [`عدد الأقسام: ${sections.length}`];
  if (questions) parts.push(`الأسئلة المدمجة: ${questions}`);
  const titles = sections.map((sec) => sec.title).filter(Boolean);
  if (titles.length) parts.push(`الأقسام: ${titles.join("، ")}`);
  return parts.join(" — ");
}

/**
 * The lesson content the assistant reads. Only the reading material is sent
 * (markdown bodies, media/quiz-ref stubs, question prompts and options) — the
 * per-question `correctIndex`/`explanation` are included too, since the user
 * is the author asking about their own draft; lessons are never scored, so
 * there is no answer-key secrecy to protect here (unlike a live quiz).
 * @param {object} lesson
 */
function lessonPayload(lesson) {
  const { sections } = normalizeLessonContent(lesson?.lesson);
  return { meta: lesson?.meta || {}, sections };
}

/**
 * Builds a compact summary for a folder/course — how many quizzes and
 * subfolders it contains, recursively (see getFolderContentsCount).
 * @param {object[]} userContent
 * @param {string} folderId
 * @returns {string}
 */
export function summarizeFolder(userContent, folderId) {
  const { subfolderCount, quizCount, lessonCount, notebookCount, videoCount, playlistCount } = getFolderContentsCount(userContent, folderId);
  const parts = [];
  if (quizCount) parts.push(`${quizCount} امتحان`);
  if (lessonCount) parts.push(`${lessonCount} درس`);
  if (notebookCount) parts.push(`${notebookCount} دفتر`);
  if (videoCount) parts.push(`${videoCount} فيديو`);
  if (playlistCount) parts.push(`${playlistCount} قائمة تشغيل`);
  if (subfolderCount) parts.push(`${subfolderCount} مجلد فرعي`);
  return parts.length ? `يحتوي على: ${parts.join(" و")}` : "مجلد فارغ حاليًا";
}

const DRAFT_TYPES = new Set(["draft", "draft-lesson"]);

function buildItemTree(userContent, parentId, visited = new Set()) {
  return userContent
    // Drafts never show in the folder tree (see getChildren / getFolderContentsCount), so they are not listed here either.
    .filter((item) => (item.meta?.parentId || null) === parentId && !DRAFT_TYPES.has(item.meta?.type))
    .map((item) => {
      const id = item.meta?.id || item.id;
      const type = item.meta?.type;
      const title = qz(item, "title") || item.meta?.title || "بدون عنوان";
      if (type === "course" || type === "folder") {
        // `visited` guards against a corrupt parent cycle.
        if (visited.has(id)) return { kind: type, id, title, children: [] };
        visited.add(id);
        return { kind: type, id, title, children: buildItemTree(userContent, id, visited) };
      }
      if (isYoutubeType(type)) return { kind: "youtube", itemType: type, id, title };
      if (type === "notebook") return { kind: "notebook", itemType: "notebook", id, title, cellCount: item.stats?.cellCount ?? 0 };
      if (type === "lesson") return { kind: "lesson", id, title, sectionCount: item.stats?.sectionCount ?? 0 };
      return { kind: "quiz", id, title, questionCount: qz(item, "count") };
    });
}

/**
 * Resolves a user-created quiz/folder/course id into the
 * {kind, id, title, summary, source} shape panel.addPendingAttachment
 * expects. Returns null if the id can't be found (e.g. a stale reference).
 * @param {string} id
 * @param {object[]} [userContent] - pass a pre-fetched list to avoid a
 *   redundant localStorage read when a caller (see listRecentUserItems)
 *   already has one on hand.
 * @returns {{kind: "quiz"|"lesson"|"course"|"folder", itemType?: "notebook", id: string, title: string, summary: string, source: "local"} | null}
 */
export function resolveUserItemById(id, userContent = readUserContent()) {
  const item = userContent.find((q) => (q.meta?.id || q.id) === id);
  if (!item) return null;

  const title = qz(item, "title") || item.meta?.title || "بدون عنوان";
  const metaType = item.meta?.type;
  if (isYoutubeType(metaType)) return buildYoutubeAttachment({ ...item, id }, "local");
  if (metaType === "lesson") {
    return {
      kind: "lesson",
      id,
      title,
      summary: summarizeLesson(item),
      source: "local",
      payload: lessonPayload(item),
    };
  }
  if (metaType === "notebook") {
    // Attached as a "lesson" so the agent's existing fetch_attached_lesson tool returns the whole notebook.
    return {
      kind: "lesson",
      itemType: "notebook",
      id,
      title,
      summary: summarizeNotebook(item),
      source: "local",
      payload: notebookAttachmentPayload(item),
    };
  }
  const kind = metaType === "folder" || metaType === "course" ? metaType : "quiz";
  if (kind === "quiz") {
    return {
      kind,
      ...(metaType === "notebook" ? { itemType: "notebook" } : {}),
      id,
      title,
      summary: summarizeQuiz(item),
      source: "local",
      payload: { meta: item.meta || {}, stats: item.stats || {}, questions: item.questions || [] },
    };
  }

  const tree = buildItemTree(userContent, id);
  const counts = countAttachmentTree(tree);
  return {
    kind,
    id,
    title,
    summary: treeCountFacts(counts),
    source: "local",
    payload: { totalQuizCount: 0, totalFolderCount: 0, ...treeCountPayload(counts), tree },
  };
}

/**
 * PHASE 4 (reduced scope, per the plan's own instruction): lists items for
 * the `/`/`@` attachment menu and the "more" popover's own list — most
 * recently created first, capped, no fuzzy search/entity indexing. Plain
 * substring `query` filter only (case-insensitive), applied when the user
 * has typed something after the trigger character.
 * @param {string} [query] - free-text filter typed after `/`/`@`; matched
 *   against the item's title, case-insensitively. Empty/omitted returns
 *   the most recent items unfiltered.
 * @param {number} [limit=8]
 * @returns {Array<{kind: "quiz"|"lesson"|"course"|"folder", itemType?: "notebook", id: string, title: string, summary: string, source: "local"}>}
 */
export function listRecentUserItems(query = "", limit = 8) {
  const userContent = readUserContent();
  const q = query.trim().toLowerCase();

  const items = userContent
    .map((item) => {
      const id = item.meta?.id || item.id;
      if (!id) return null;
      const title = qz(item, "title") || item.meta?.title || "بدون عنوان";
      if (q && !title.toLowerCase().includes(q)) return null;
      const metaType = item.meta?.type;
      const kind = metaType === "folder" || metaType === "course" || metaType === "lesson" ? metaType : isYoutubeType(metaType) ? "youtube" : metaType === "notebook" ? "lesson" : "quiz";
      return {
        kind,
        id,
        title,
        // Summary built lazily (resolveUserItemById) only for the item
        // actually picked — building it for every item in a possibly
        // large list on every keystroke would be wasted work for a menu
        // that only ever shows 8 of them.
        createdAt: item.meta?.createdAt || 0,
      };
    })
    .filter(Boolean);

  // Most-recently-created first — "recent items" per the plan's reduced
  // scope, not alphabetical or folder-tree order.
  items.sort((a, b) => {
    const at = Date.parse(a.createdAt) || 0;
    const bt = Date.parse(b.createdAt) || 0;
    return bt - at;
  });

  return items.slice(0, limit);
}

/**
 * Every non-draft item of the user's library as a light {kind, itemType?, id, title} reference — the
 * candidate list for matching a chat saved before attachment ids were persisted (kind + title only).
 * Same kind/itemType mapping the attachments themselves use (notebooks are kind "lesson").
 * @param {object[]} [userContent]
 * @returns {Array<{kind: string, itemType?: string, id: string, title: string}>}
 */
export function listUserItemRefs(userContent = readUserContent()) {
  const out = [];
  for (const item of userContent) {
    const id = item?.meta?.id || item?.id;
    const type = item?.meta?.type;
    if (!id || DRAFT_TYPES.has(type)) continue;
    const title = qz(item, "title") || item.meta?.title || "بدون عنوان";
    if (isYoutubeType(type)) out.push({ kind: "youtube", itemType: type, id, title });
    else if (type === "notebook") out.push({ kind: "lesson", itemType: "notebook", id, title });
    else if (type === "lesson" || type === "folder" || type === "course") out.push({ kind: type, id, title });
    else out.push({ kind: "quiz", id, title });
  }
  return out;
}

export function buildUserRootAttachment(userContent = readUserContent()) {
  const tree = buildItemTree(userContent, null);
  const counts = countAttachmentTree(tree);
  return {
    kind: "folder",
    id: USER_ROOT_ID,
    title: "محتواي",
    summary: treeCountFacts(counts),
    source: "local",
    payload: { totalQuizCount: 0, totalFolderCount: 0, ...treeCountPayload(counts), tree },
  };
}
