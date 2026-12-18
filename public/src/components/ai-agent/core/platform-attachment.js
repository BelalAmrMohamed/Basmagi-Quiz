// =============================================================================
// public/src/components/ai-agent/core/platform-attachment.js
// PURE (no DOM / network / storage): builds the AI-agent attachments for
// platform (server-hosted) content and the folder/course trees shared by the
// platform AND the «محتواي» attachments.
//
// A folder or course can hold: folders, quizzes, lessons, notebooks, YouTube
// videos and YouTube playlists. Tree node kinds the model sees:
//   folder | course | quiz | lesson | notebook | youtube
// (`youtube` nodes carry itemType youtube_video / youtube_playlist.)
// Lessons and notebooks are read with fetch_attached_lesson, quizzes with
// fetch_attached_quiz, YouTube videos with summarize_youtube.
// =============================================================================

import { summarizeNotebook, notebookAttachmentPayload } from "../../../shared/notebook-export.js";
import { buildYoutubeAttachment, formatDuration } from "./youtube-attachment.js";

const compact = (obj) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== false),
);

const isPlaylistNode = (n) => n?.itemType === "youtube_playlist" || n?.itemType === "playlist" || n?.kind === "playlist";

/**
 * Counts everything below a list of tree nodes. Every non-leaf node (folder or
 * course) counts as one folder; the walk recurses into its children.
 * @param {object[]} nodes
 */
export function countAttachmentTree(nodes) {
  const c = { folders: 0, quizzes: 0, lessons: 0, notebooks: 0, videos: 0, playlists: 0 };
  const walk = (list) => {
    for (const node of list || []) {
      if (node?.kind === "quiz") c.quizzes++;
      else if (node?.kind === "lesson") c.lessons++;
      else if (node?.kind === "notebook") c.notebooks++;
      else if (node?.kind === "youtube") { if (isPlaylistNode(node)) c.playlists++; else c.videos++; }
      else { c.folders++; walk(node?.children); }
    }
  };
  walk(nodes);
  return c;
}

/** "label: value — label: value" (the shape parseFacts() reads); only non-zero counts are listed. */
export function treeCountFacts(c) {
  const parts = [];
  if (c.quizzes) parts.push(`عدد الامتحانات: ${c.quizzes}`);
  if (c.lessons) parts.push(`عدد الدروس: ${c.lessons}`);
  if (c.notebooks) parts.push(`عدد الدفاتر: ${c.notebooks}`);
  if (c.videos) parts.push(`عدد الفيديوهات: ${c.videos}`);
  if (c.playlists) parts.push(`عدد قوائم التشغيل: ${c.playlists}`);
  if (c.folders) parts.push(`عدد المجلدات: ${c.folders}`);
  return parts.length ? parts.join(" — ") : "المحتوى: فارغ";
}

export function treeCountPayload(c) {
  return compact({
    totalQuizCount: c.quizzes,
    totalLessonCount: c.lessons,
    totalNotebookCount: c.notebooks,
    totalVideoCount: c.videos,
    totalPlaylistCount: c.playlists,
    totalFolderCount: c.folders,
  });
}

/** Folder/course payload: zero counts are kept for the two legacy totals so old readers still find them. */
function containerPayload(counts, tree) {
  return { totalQuizCount: 0, totalFolderCount: 0, ...treeCountPayload(counts), tree };
}

// ── platform manifest items -> tree nodes ───────────────────────────────────

function quizNode(exam) {
  return compact({
    kind: "quiz",
    id: exam.id,
    dbId: exam.dbId,
    title: exam.title || exam.id,
    questionCount: exam.questionCount || 0,
    passwordProtected: exam.passwordProtected,
  });
}

function lessonNode(lesson) {
  return compact({
    kind: "lesson",
    id: lesson.id,
    slug: lesson.slug,
    title: lesson.title || lesson.id,
    sectionCount: lesson.sectionCount,
    questionCount: lesson.questionCount,
    passwordProtected: lesson.passwordProtected,
  });
}

function notebookNode(nb) {
  return compact({
    kind: "notebook",
    itemType: "notebook",
    id: nb.id,
    slug: nb.slug,
    title: nb.title || nb.id,
    runtime: nb.runtime,
    cellCount: nb.cellCount,
  });
}

function youtubeNode(item) {
  const playlist = item.itemType === "youtube_playlist" || item.kind === "playlist";
  return compact({
    kind: "youtube",
    itemType: playlist ? "youtube_playlist" : "youtube_video",
    id: item.id,
    title: item.title || (playlist ? "قائمة تشغيل" : "فيديو"),
    channel: item.channelTitle,
    ...(playlist
      ? { playlistId: item.playlistId, videoCount: item.totalCount || item.itemCount }
      : { youtubeId: item.youtubeId, duration: formatDuration(item.durationSeconds) || undefined }),
  });
}

/**
 * One category-tree node (see quizManifest.js: `subcategories` holds child KEYS,
 * `exams`/`lessons`/`notebooks`/`youtube` hold the items placed directly in it)
 * -> an attachment tree node with all of its content, recursively.
 */
export function buildPlatformTreeNode(node, categoryTree = null, kind = "folder", visited = new Set()) {
  const resolved = typeof node === "string" && categoryTree ? categoryTree[node] : node;
  const id = (typeof node === "string" ? node : "") || resolved?.key || resolved?.name || "folder";
  const title = resolved?.name || "بدون عنوان";
  if (!resolved || typeof resolved !== "object" || visited.has(id)) return { kind, id, title, children: [] };
  visited.add(id);
  return {
    kind,
    id: resolved.key || id,
    title,
    children: [
      ...(resolved.subcategories || []).map((child) => buildPlatformTreeNode(child, categoryTree, "folder", visited)),
      ...(resolved.exams || []).map(quizNode),
      ...(resolved.lessons || []).map(lessonNode),
      ...(resolved.notebooks || []).map(notebookNode),
      ...(resolved.youtube || []).map(youtubeNode),
    ],
  };
}

function buildPlatformContainerAttachment(container, categoryTree, kind) {
  const root = buildPlatformTreeNode(container, categoryTree, kind);
  const counts = countAttachmentTree(root.children);
  return {
    kind,
    id: root.id,
    title: container?.name || root.title,
    source: "platform",
    summary: treeCountFacts(counts),
    payload: containerPayload(counts, [root]),
  };
}

/** @returns {{kind: "course", id: string, title: string, source: "platform", summary: string, payload: object}} */
export function buildPlatformCourseAttachment(course, categoryTree = null) {
  return buildPlatformContainerAttachment(course, categoryTree, "course");
}

export function buildPlatformFolderAttachment(folder, categoryTree = null) {
  return buildPlatformContainerAttachment(folder, categoryTree, "folder");
}

// ── single platform items ───────────────────────────────────────────────────

export function buildPlatformQuizAttachment(exam, payload) {
  return {
    kind: "quiz",
    id: exam.id,
    dbId: exam.dbId,
    title: exam.title || exam.id,
    source: "platform",
    payload,
  };
}

export function buildPlatformLessonAttachment(lesson) {
  const protectedContent = Boolean(lesson?.passwordProtected || lesson?.password_protected);
  return {
    kind: "lesson",
    id: lesson?.id,
    title: lesson?.title || lesson?.id || "درس",
    source: "platform",
    summary: lesson?.description || (protectedContent ? "هذا الدرس محمي بكلمة مرور." : ""),
    payload: {
      description: lesson?.description || "",
      ...(lesson?.content ? { content: lesson.content } : {}),
      passwordProtected: protectedContent,
    },
  };
}

/** A published YouTube video / playlist: basic context only (no transcript yet). */
export function buildPlatformYoutubeAttachment(item) {
  return buildYoutubeAttachment(item, "platform");
}

/** A published (platform) notebook row from notebook_public, attached like a lesson. */
export function buildPlatformNotebookAttachment(nb) {
  const row = { id: nb?.id, meta: { title: nb?.title, description: nb?.description, source: nb?.source }, notebook: { runtime: nb?.runtime, content: nb?.content } };
  return {
    kind: "lesson",
    itemType: "notebook",
    id: nb?.id,
    title: nb?.title || nb?.id || "Notebook",
    source: "platform",
    summary: summarizeNotebook(row),
    payload: notebookAttachmentPayload(row),
  };
}

// ── lookups inside an attachment ────────────────────────────────────────────

/**
 * Finds a node of one of `kinds` anywhere in an attachment's tree by id / dbId / slug.
 * @param {{payload?: {tree?: object[]}}|null} attachment
 * @param {string} id
 * @param {string[]} kinds
 */
export function findAttachmentNode(attachment, id, kinds) {
  return findNodeInAttachments([attachment], id, kinds);
}

/** Same lookup across several attachments (every one attached anywhere in the conversation). */
export function findNodeInAttachments(attachments, id, kinds) {
  const want = String(id ?? "");
  if (!want) return null;
  const matches = (n) => kinds.includes(n?.kind) && [n.id, n.dbId, n.slug].some((v) => v != null && String(v) === want);
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (matches(node)) return node;
      const found = walk(node?.children);
      if (found) return found;
    }
    return null;
  };
  for (const attachment of attachments || []) {
    const found = walk(attachment?.payload?.tree);
    if (found) return found;
  }
  return null;
}

/** Every node of one of `kinds` below the given attachments (de-duplicated by id), in tree order. */
export function collectLeafNodes(attachments, kinds) {
  const out = [];
  const seen = new Set();
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (kinds.includes(node?.kind) && node.id != null && !seen.has(String(node.id))) {
        seen.add(String(node.id));
        out.push(node);
      }
      walk(node?.children);
    }
  };
  for (const attachment of attachments || []) walk(attachment?.payload?.tree);
  return out;
}

/**
 * A tree leaf -> the attachment the chat panel expects, so a row of a folder preview can be attached
 * on its own. Content stays out: the tools load it by id when the model asks.
 * @returns {object|null} null for folders/courses (attach those from their card)
 */
export function nodeToAttachment(node, source = "platform") {
  if (!node || node.id == null) return null;
  const base = { id: node.id, title: node.title || String(node.id), source };
  if (node.kind === "quiz") return { ...base, kind: "quiz", dbId: node.dbId, summary: Number.isFinite(node.questionCount) ? `عدد الأسئلة: ${node.questionCount}` : "" };
  if (node.kind === "lesson") return { ...base, kind: "lesson", summary: node.sectionCount ? `عدد الأقسام: ${node.sectionCount}` : "" };
  if (node.kind === "notebook") return { ...base, kind: "lesson", itemType: "notebook", summary: node.cellCount ? `عدد الخلايا: ${node.cellCount}` : "" };
  if (node.kind === "youtube") {
    const playlist = node.itemType === "youtube_playlist";
    return buildYoutubeAttachment({
      id: node.id, itemType: node.itemType, title: node.title, channelTitle: node.channel,
      youtubeId: node.youtubeId, playlistId: node.playlistId, totalCount: node.videoCount,
      durationSeconds: playlist ? null : undefined,
    }, source);
  }
  return null;
}
