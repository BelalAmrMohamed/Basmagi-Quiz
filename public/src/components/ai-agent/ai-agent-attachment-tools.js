// =============================================================================
// public/src/components/ai-agent/ai-agent-attachment-tools.js
// Client-side handlers for the two attachment readers the model can call:
//   fetch_attached_quiz   — questions + answers of one quiz
//   fetch_attached_lesson — body of one lesson OR notebook
// They work for ANY id the model learned from an attachment's tree: a quiz /
// lesson / notebook attached directly, one nested inside an attached folder or
// course (platform or «محتواي»), or — as a last resort — anything in the user's
// library or the platform catalog. So the handler no longer depends on which
// button opened the panel: the launcher passes the attachment it opened with
// as a hint, the «محتواي» panel passes none.
// =============================================================================

import { resolveUserItemById, readUserContent } from "./ai-agent-item-lookup.js";
import { findPlatformItemById, loadPlatformNotebookAttachment } from "./ai-agent-library-search.js";
import { findAttachmentNode } from "./core/platform-attachment.js";
import { loadFullQuizData } from "../../features/home/quiz-data-loader.js";
import { unlockRemoteLesson } from "../../features/lesson/lesson-access.js";

export const ATTACHMENT_TOOL_NAMES = ["fetch_attached_quiz", "fetch_attached_lesson"];

const sameId = (value, want) => value != null && String(value) === want;
const isNotebook = (x) => x?.itemType === "notebook" || x?.kind === "notebook";
const labelOf = (x) => (isNotebook(x) ? "الدفتر" : "الدرس");

const lessonReply = (x, title, id, payload) => `بيانات ${labelOf(x)} ${title} (المعرّف ${id}):\n${JSON.stringify(payload)}`;
const protectedReply = (x, title, id) =>
  `${labelOf(x)} ${title} محمي بكلمة مرور. لا يمكن لأداة المرفق تجاوز الحماية أو طلب كلمة المرور. افتح العنصر وأدخِل كلمة المرور أولاً، ثم أعد المحاولة.`
  + ` (المعرّف ${id})`;

/**
 * fetch_attached_quiz
 * @param {{input?: {quizId?: string}}} toolCall
 * @param {object|null} [attachment] - the attachment the panel was opened with (optional hint)
 */
export async function handleAttachedQuizToolCall(toolCall, attachment = null) {
  const requestedId = String(toolCall?.input?.quizId || "");
  const direct = attachment?.kind === "quiz" && [attachment.id, attachment.dbId].some((v) => sameId(v, requestedId)) ? attachment : null;
  const target = direct || findAttachmentNode(attachment, requestedId, ["quiz"]);

  let title = target?.title;
  let payload = target?.payload;
  let dbId = target?.dbId;

  // A tree node carries no questions: read them from the user's library, or load them by database id.
  if (!payload && !dbId) {
    const local = resolveUserItemById(requestedId, readUserContent());
    if (local?.kind === "quiz") {
      title = title || local.title;
      payload = local.payload;
    } else if (!target) {
      const found = await findPlatformItemById(requestedId, ["quiz"]);
      if (found) {
        title = found.item.title;
        dbId = found.item.dbId;
      }
    }
  }

  if (!payload && dbId) {
    const loaded = await loadFullQuizData({ dbId, title }, { whenLocked: "never" });
    if (loaded?.locked) throw new Error("هذا الامتحان محمي بكلمة مرور؛ افتحه وأدخل كلمة المرور أولاً.");
    payload = { meta: loaded.meta || {}, stats: loaded.stats || {}, questions: loaded.questions || [] };
  }
  if (!title && !payload) throw new Error("الامتحان المطلوب غير موجود.");
  return `بيانات الامتحان ${title || requestedId} (المعرّف ${requestedId}):\n${JSON.stringify(payload || {})}`;
}

/**
 * fetch_attached_lesson — lessons and notebooks.
 * @param {{input?: {lessonId?: string}}} toolCall
 * @param {object|null} [attachment]
 */
export async function handleAttachedLessonToolCall(toolCall, attachment = null) {
  const requestedId = String(toolCall?.input?.lessonId || "");
  const direct = attachment?.kind === "lesson" && sameId(attachment.id, requestedId) ? attachment : null;
  const node = direct ? null : findAttachmentNode(attachment, requestedId, ["lesson", "notebook"]);

  // 1. Content already inside the attachment (a card's lesson, a notebook row, a local lesson).
  if (direct?.payload?.content) return lessonReply(direct, direct.title, requestedId, direct.payload);
  if (direct?.payload?.passwordProtected) return protectedReply(direct, direct.title, requestedId);

  // 2. The user's own library (lessons AND notebooks come back as kind "lesson").
  const local = resolveUserItemById(requestedId, readUserContent());
  if (local?.kind === "lesson") return lessonReply(local, local.title, requestedId, local.payload || {});

  // 3. Platform content: the node tells us what it is; otherwise ask the catalog.
  let hint = direct || node;
  let item = node;
  if (!hint) {
    const found = await findPlatformItemById(requestedId, ["lesson", "notebook"]);
    if (!found) throw new Error("الدرس أو الدفتر المطلوب غير موجود.");
    item = found.item;
    hint = { kind: found.type, itemType: found.type === "notebook" ? "notebook" : undefined };
  }
  const title = direct?.title || item?.title || requestedId;

  if (isNotebook(hint)) {
    const nb = await loadPlatformNotebookAttachment(item?.id || requestedId);
    return lessonReply(nb, nb.title || title, requestedId, nb.payload);
  }

  if (item?.passwordProtected) return protectedReply(hint, title, requestedId);
  try {
    const remote = await unlockRemoteLesson(item?.id || requestedId, "");
    if (remote?.content) {
      return lessonReply(hint, title, requestedId, { description: remote.description || "", content: remote.content });
    }
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) return protectedReply(hint, title, requestedId);
    throw error;
  }
  return `معلومات ${labelOf(hint)} ${title} (المعرّف ${requestedId}): لا يتوفر محتوى العنصر حاليًا.`;
}

/** Dispatches fetch_attached_quiz / fetch_attached_lesson. */
export function handleAttachmentToolCall(toolCall, attachment = null) {
  if (toolCall?.name === "fetch_attached_quiz") return handleAttachedQuizToolCall(toolCall, attachment);
  if (toolCall?.name === "fetch_attached_lesson") return handleAttachedLessonToolCall(toolCall, attachment);
  const err = new Error(`Unknown attachment tool: ${toolCall?.name}`);
  err.userMessage = "أداة غير معروفة.";
  throw err;
}
