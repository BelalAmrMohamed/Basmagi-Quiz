import { wrapTag } from "./model-context.js";
import { CHANGED_SINCE_ATTACH_HINT } from "./attachment-refs.js";

// PHASE 3 icons for the attachment tiles — a generic file glyph (used for
// any file attachment that isn't an image; images get a real thumbnail
// instead, built in buildAttachmentTile below) and one glyph per
// platform-item kind, reusing the same shapes the rest of the app already
// uses for quizzes/courses/folders (see user-content-card.js/
// user-content-folders.js's 📝/📚/📁-style conventions) so a tile reads
// as "the same kind of thing" wherever it shows up, not a new icon set
// invented just for this popover.
export const ATTACHMENT_FILE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5z"/><path d="M14 2v6h6"/></svg>';
export const ATTACHMENT_QUIZ_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';
export const ATTACHMENT_COURSE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
export const ATTACHMENT_FOLDER_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
export const ATTACHMENT_LESSON_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>';
export const ATTACHMENT_NOTEBOOK_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v16H4z"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>';
export const ATTACHMENT_YOUTUBE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17"/><path d="m10 15 5-3-5-3z"/></svg>';
export const ATTACHMENT_REMOVE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

/**
 * PHASE 2b (adapted, see toWireMessage's own comment on why this runs
 * client-side rather than server-side): turns one platform-item
 * attachment into a labeled block of context text the model can reason
 * about. Relies on `att.summary` — a plain-text blurb the launcher
 * (ai-agent-attach-launcher.js) already built from the quiz/course/
 * folder data it had on hand at attach time (this module deliberately
 * doesn't import quiz-schema/storage helpers itself, to stay a
 * self-contained "takes everything via options/attachments" component
 * per its own header comment) — falls back to just the title if no
 * summary was supplied (e.g. a server-hosted course whose quiz list
 * isn't loaded client-side at attach time).
 * @param {{kind: "quiz"|"lesson"|"course"|"folder", itemType?: string, title: string, summary?: string}} att
 */
export function expandPlatformAttachment(att, { compact = false } = {}) {
  // The block is an English-labelled tag around the data (summary / JSON stay as they are): the user's own text
  // is the last thing the model reads, and the surrounding labels do not pull the reply towards Arabic.
  const kind = att.itemType === "notebook" ? "notebook" : String(att.itemType || "").startsWith("youtube_") ? att.itemType : att.kind;
  const block = (...lines) => wrapTag("attachment", lines.filter(Boolean).join("\n"), { kind, id: att.id, title: att.title, source: att.source });
  const noDetails = "(no further details are available for this item)";
  // `compact`: the same folder/course is attached again in a LATER message, which carries the full tree —
  // repeating it here would resend it on every turn.
  if (compact && (att.kind === "folder" || att.kind === "course") && Array.isArray(att.payload?.tree)) {
    return block(att.summary, "(The full tree is in the latest message that carries this attachment, or read it with parse_item_info.)");
  }
  // A reopened chat: the item is gone, or an old chat that could not be matched — the model gets title + summary only.
  if (att.hydration === "missing") {
    // No id here: the tools could only fail on it.
    return wrapTag("attachment", [att.summary || noDetails, "(The content is no longer available; only the title and summary are known.)"].join("\n"), { kind, title: att.title, source: att.source });
  }
  if (att.hydration === "unmatched") {
    return block(att.summary || noDetails, "(Attachment from an old chat whose content could not be restored; only the title and summary are known. Ask the user to attach it again if you need its content.)");
  }
  const body = att.payload ? JSON.stringify(att.payload) : att.summary || noDetails;
  let hint = att.itemType === "youtube_video" && att.payload?.youtubeId
    ? `(To answer about what the video actually says, call summarize_youtube with video="${att.payload.youtubeId}"; the description above is not a substitute for the transcript.)`
    : "";
  if ((att.kind === "folder" || att.kind === "course") && Array.isArray(att.payload?.tree)) {
    hint = "(The tree above lists everything in this attachment. Read what you need yourself and never ask the user to paste content or attach files: "
      + "fetch_attached_quiz for any node with kind=quiz, fetch_attached_lesson for any node with kind=lesson or kind=notebook (notebooks hold the code), "
      + "summarize_youtube for a YouTube video. Use the node id exactly as it appears in the tree.)";
  }
  if ((att.kind === "folder" || att.kind === "course") && att.changedSinceAttach === true) hint = `${hint ? `${hint}\n` : ""}${CHANGED_SINCE_ATTACH_HINT}`;
  // A quiz/lesson attached without its content (e.g. picked with `@`, or restored from a saved chat whose body
  // loads on demand) is only readable through its id.
  if (att.needsContent === true && att.id) {
    hint = att.kind === "quiz"
      ? `(The questions of this quiz were not sent with the message; read them with fetch_attached_quiz using id="${att.id}".)`
      : att.kind === "lesson"
        ? `(The content of this item was not sent with the message; read it with fetch_attached_lesson using id="${att.id}".)`
        : hint;
  }
  return block(body, hint);
}

export function iconForAttachment(att) {
  // Also catches chats saved before the dedicated kind existed (kind "lesson" + itemType youtube_*).
  if (att.kind === "youtube" || String(att.itemType || "").startsWith("youtube_")) return ATTACHMENT_YOUTUBE_ICON_SVG;
  if (att.kind === "quiz") return ATTACHMENT_QUIZ_ICON_SVG;
  if (att.itemType === "notebook") return ATTACHMENT_NOTEBOOK_ICON_SVG;
  if (att.kind === "lesson") return ATTACHMENT_LESSON_ICON_SVG;
  if (att.kind === "course") return ATTACHMENT_COURSE_ICON_SVG;
  if (att.kind === "folder") return ATTACHMENT_FOLDER_ICON_SVG;
  return ATTACHMENT_FILE_ICON_SVG;
}

export function labelForAttachment(att) {
  return att.kind === "file" ? att.name : att.title;
}

// The preview badge looks up `itemType` first, so youtube_video / youtube_playlist win over the generic kind.
export const ATTACHMENT_KIND_LABEL_AR = {
  quiz: "امتحان", lesson: "درس", notebook: "دفتر", course: "مادة", folder: "مجلد", file: "ملف",
  youtube: "فيديو", youtube_video: "فيديو", youtube_playlist: "قائمة تشغيل",
};


// ── Sent-message attachment cards ───────────────────────────────────────────
const FILE_ACCENTS = { pdf: "pdf", png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", svg: "image", md: "text", txt: "text", csv: "sheet", xlsx: "sheet", json: "code", js: "code", py: "code", html: "code", css: "code", m: "code", cpp: "code" };

/**
 * Everything the message-attachment card shows, with no DOM: a title, a one-line subtitle, an accent
 * name (CSS picks the colour from it), a short badge ("PDF", "درس"), and an image thumbnail for
 * pictures.
 * @param {object} att
 * @returns {{title: string, subtitle: string, accent: string, badge: string, thumb: string}}
 */
export function describeAttachment(att) {
  const title = labelForAttachment(att) || "بدون عنوان";
  if (att?.kind === "file" || (!att?.kind && (att?.name || att?.base64))) {
    const name = String(att.name || title);
    const ext = (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] || "").toLowerCase();
    const isImage = String(att.mimeType || "").startsWith("image/");
    const bytes = att.base64 ? Math.floor((att.base64.length * 3) / 4) : att.sizeBytes || 0;
    const size = !bytes ? "" : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    const type = (ext || String(att.mimeType || "").split("/")[1] || "FILE").toUpperCase();
    return {
      title,
      subtitle: [type, size].filter(Boolean).join(" · "),
      accent: isImage ? "image" : FILE_ACCENTS[ext] || "file",
      badge: type.slice(0, 4),
      thumb: isImage && att.base64 && att.mimeType ? `data:${att.mimeType};base64,${att.base64}` : "",
    };
  }
  const key = String(att?.itemType || "").startsWith("youtube_") ? att.itemType : att?.itemType === "notebook" ? "notebook" : att?.kind;
  const kindLabel = ATTACHMENT_KIND_LABEL_AR[key] || ATTACHMENT_KIND_LABEL_AR[att?.kind] || "";
  // First fact of "label: value — label: value" summaries ("عدد الدفاتر: 9"), otherwise the summary itself.
  const fact = String(att?.summary || "").split(/\s+—\s+/)[0].trim();
  const accent = key === "youtube_video" || key === "youtube_playlist" || key === "youtube" ? "youtube" : key || "file";
  return { title, subtitle: [kindLabel, fact.length <= 40 ? fact : ""].filter(Boolean).join(" · "), accent, badge: kindLabel, thumb: "" };
}

/**
 * A small chip on an attachment card, visible without opening the preview: set when the restored item no longer
 * exists (or an old chat's attachment could not be matched). Bilingual text; the card picks by UI language.
 * @returns {{kind: "unavailable", label: {ar: string, en: string}}|null}
 */
export function attachmentFlag(att) {
  if (att?.hydration === "missing" || att?.hydration === "unmatched") {
    return { kind: "unavailable", label: { ar: "غير متاح", en: "Unavailable" } };
  }
  return null;
}
