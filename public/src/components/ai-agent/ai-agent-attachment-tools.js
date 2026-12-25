// =============================================================================
// public/src/components/ai-agent/ai-agent-attachment-tools.js
// Client-side handlers for the attachment readers the model can call:
//   fetch_attached_quiz     — questions + answers of one quiz
//   fetch_attached_lesson   — body of one lesson OR notebook (big ones come in parts)
//   search_attached_content — keyword search inside EVERY lesson/notebook of the attachments
// They work for ANY id the model learned from an attachment tree: a quiz /
// lesson / notebook attached directly, one nested inside an attached folder or
// course (platform or «محتواي»), anything attached earlier in the conversation
// (ctx.attachments), and — as a last resort — anything in the user's library or
// the platform catalog. So the handler no longer depends on which button opened
// the panel.
// =============================================================================

import { extractImageRefs } from "./core/image-view.js";
import { getMediaUrlCandidates } from "../../shared/media-resolve.js";
import { resolveUserItemById, readUserContent } from "./ai-agent-item-lookup.js";
import { findPlatformItemById, loadPlatformNotebookAttachment } from "./ai-agent-library-search.js";
import { findNodeInAttachments, collectLeafNodes } from "./core/platform-attachment.js";
import { loadFullQuizData } from "../../features/home/quiz-data-loader.js";
import { unlockRemoteLesson } from "../../features/lesson/lesson-access.js";
import { lintQuizQuestions } from "./core/quiz-lint.js";

export const ATTACHMENT_TOOL_NAMES = ["fetch_attached_quiz", "fetch_attached_lesson", "search_attached_content"];

/** Tool results above this many characters are split into numbered parts (a notebook can be huge). */
export const PART_SIZE = 16000;
const SEARCH_MAX_ITEMS = 40;
const SEARCH_CONCURRENCY = 4;
const SNIPPETS_PER_ITEM = 3;

const sameId = (value, want) => value != null && String(value) === want;
const isNotebook = (x) => x?.itemType === "notebook" || x?.kind === "notebook";
const labelOf = (x) => (isNotebook(x) ? "notebook" : "lesson");
const attachmentList = (attachment, ctx) => [attachment, ...(ctx?.attachments || [])].filter(Boolean);

/** Splits a long tool result into parts; `part` is 1-based. Short results come back untouched. */
export function paginateResult(text, part = 1, size = PART_SIZE) {
  if (text.length <= size) return text;
  const total = Math.ceil(text.length / size);
  const n = Math.min(Math.max(Math.floor(Number(part)) || 1, 1), total);
  const chunk = text.slice((n - 1) * size, n * size);
  const next = n < total ? `Call the same tool again with part=${n + 1} to read the rest.` : "This is the last part.";
  return `[Part ${n} of ${total} — the result is long. ${next}]\n${chunk}`;
}

const protectedReply = (x, title, id) =>
  `The ${labelOf(x)} "${title}" (id: ${id}) is password-protected. The attachment tools cannot bypass the protection or ask for the password. Tell the user to open the item, enter the password, and then try again.`;

/**
 * Loads one lesson or notebook.
 * @returns {Promise<{kind: "payload", title: string, hint: object, payload: object}|{kind: "protected", title: string, hint: object}|{kind: "empty", title: string, hint: object}>}
 */
async function loadLessonOrNotebook(requestedId, attachments) {
  const direct = attachments.find((a) => a.kind === "lesson" && sameId(a.id, requestedId)) || null;
  const node = direct ? null : findNodeInAttachments(attachments, requestedId, ["lesson", "notebook"]);

  // 1. Content already inside an attachment (a card's lesson, a notebook row, a local lesson).
  if (direct?.payload?.content) return { kind: "payload", title: direct.title, hint: direct, payload: direct.payload };
  if (direct?.payload?.passwordProtected) return { kind: "protected", title: direct.title, hint: direct };

  // 2. The user's own library (lessons AND notebooks come back as kind "lesson").
  const local = resolveUserItemById(requestedId, readUserContent());
  if (local?.kind === "lesson") return { kind: "payload", title: local.title, hint: local, payload: local.payload || {} };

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
    return { kind: "payload", title: nb.title || title, hint: nb, payload: nb.payload };
  }
  if (item?.passwordProtected) return { kind: "protected", title, hint };
  try {
    const remote = await unlockRemoteLesson(item?.id || requestedId, "");
    if (remote?.content) return { kind: "payload", title, hint, payload: { description: remote.description || "", content: remote.content } };
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) return { kind: "protected", title, hint };
    throw error;
  }
  return { kind: "empty", title, hint };
}

async function loadQuiz(requestedId, attachment, ctx) {
  const attachments = attachmentList(attachment, ctx);
  const direct = attachments.find((a) => a.kind === "quiz" && [a.id, a.dbId].some((v) => sameId(v, requestedId))) || null;
  const target = direct || findNodeInAttachments(attachments, requestedId, ["quiz"]);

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
  ctx?.setDetail?.(title || requestedId);

  if (!payload && dbId) {
    const loaded = await loadFullQuizData({ dbId, title }, { whenLocked: "never" });
    if (loaded?.locked) throw new Error("هذا الامتحان محمي بكلمة مرور؛ افتحه وأدخل كلمة المرور أولاً.");
    payload = { meta: loaded.meta || {}, stats: loaded.stats || {}, questions: loaded.questions || [] };
  }
  if (!title && !payload) throw new Error("الامتحان المطلوب غير موجود.");
  return { title, payload };
}

/**
 * fetch_attached_quiz
 * @param {{input?: {quizId?: string, part?: number}}} toolCall
 * @param {object|null} [attachment] - the attachment the panel was opened with (optional hint)
 * @param {{attachments?: object[], setDetail?: Function}} [ctx]
 */
export async function handleAttachedQuizToolCall(toolCall, attachment = null, ctx = null) {
  const requestedId = String(toolCall?.input?.quizId || "");
  const { title, payload } = await loadQuiz(requestedId, attachment, ctx);
  const questions = Array.isArray(payload?.questions) ? payload.questions : [];
  const rawStart = Number(toolCall?.input?.start);
  const rawEnd = Number(toolCall?.input?.end);
  const hasRange = (Number.isInteger(rawStart) && rawStart >= 1) || (Number.isInteger(rawEnd) && rawEnd >= 1);
  let bodyPayload = payload || {};
  let rangeNote = "";
  if (hasRange && questions.length) {
    const start = Math.max(1, Math.min(Number.isInteger(rawStart) ? rawStart : 1, questions.length));
    const end = Math.max(start, Math.min(Number.isInteger(rawEnd) ? rawEnd : questions.length, questions.length));
    bodyPayload = { ...payload, questions: questions.slice(start - 1, end) };
    rangeNote = ` [Questions ${start}-${end} of ${questions.length}]`;
  }
  const lint = questions.length ? lintQuizQuestions(questions).summary : "";
  const lintLine = lint ? `\n${lint}` : "";
  const part = toolCall?.input?.part;
  const header = `Quiz data — "${title || requestedId}" (id: ${requestedId})${rangeNote}:${lintLine && (!part || Number(part) === 1) ? lintLine : ""}`;
  return paginateResult(`${header}\n${JSON.stringify(bodyPayload)}`, part);
}

/** fetch_attached_lesson — lessons and notebooks; long ones are served in parts (input.part). */
export async function handleAttachedLessonToolCall(toolCall, attachment = null, ctx = null) {
  const requestedId = String(toolCall?.input?.lessonId || "");
  const loaded = await loadLessonOrNotebook(requestedId, attachmentList(attachment, ctx));
  ctx?.setDetail?.(loaded.title);
  if (loaded.kind === "protected") return protectedReply(loaded.hint, loaded.title, requestedId);
  if (loaded.kind === "empty") return `The ${labelOf(loaded.hint)} "${loaded.title}" (id: ${requestedId}) has no content available right now.`;
  const text = `${labelOf(loaded.hint) === "notebook" ? "Notebook" : "Lesson"} data — "${loaded.title}" (id: ${requestedId}):\n${JSON.stringify(loaded.payload)}`;
  return paginateResult(text, toolCall?.input?.part);
}

// ── search_attached_content ─────────────────────────────────────────────────

/** Searchable text pieces of a lesson/notebook payload: [{where, text}]. Pure. */
export function extractSearchPieces(payload) {
  const pieces = [];
  const cells = payload?.content?.cells;
  if (Array.isArray(cells)) {
    cells.forEach((c, i) => {
      if (c?.source) pieces.push({ where: `cell ${c.n || i + 1} (${c.type === "code" ? "code" : "text"})`, text: String(c.source) });
    });
    return pieces;
  }
  const sections = payload?.content?.sections || payload?.sections;
  if (Array.isArray(sections)) {
    sections.forEach((sec, i) => {
      const where = `section ${i + 1}${sec?.title ? ` «${sec.title}»` : ""}`;
      if (sec?.title) pieces.push({ where, text: String(sec.title) });
      for (const block of sec?.blocks || []) {
        const text = [block?.body, block?.markdown, block?.text, block?.prompt, ...(Array.isArray(block?.options) ? block.options : []), block?.explanation].filter(Boolean).join("\n");
        if (text) pieces.push({ where, text });
      }
      if (sec?.content) pieces.push({ where, text: String(sec.content) });
    });
    if (pieces.length) return pieces;
  }
  const flat = payload?.content ? JSON.stringify(payload.content) : "";
  return flat ? [{ where: "content", text: flat }] : [];
}

/** Matches of `terms` (case-insensitive, ANY term) in the pieces, as short snippets. Pure. */
export function findSnippets(pieces, terms, max = SNIPPETS_PER_ITEM) {
  const lowered = terms.map((t) => t.toLowerCase());
  const out = [];
  let total = 0;
  for (const { where, text } of pieces) {
    const hay = text.toLowerCase();
    const idx = lowered.map((t) => hay.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
    if (idx === undefined) continue;
    total++;
    if (out.length < max) {
      const start = Math.max(0, idx - 60);
      const snippet = text.slice(start, idx + 140).replace(/\s+/g, " ").trim();
      out.push(`${where}: …${snippet}…`);
    }
  }
  return { total, snippets: out };
}

/**
 * search_attached_content — which lesson/notebook mentions a word? Reads every lesson and notebook found
 * in the attachments (up to 40) and lists the matches, so the model need not fetch them one by one.
 * @param {{input?: {query?: string}}} toolCall
 */
export async function handleSearchAttachedContentToolCall(toolCall, attachment = null, ctx = null) {
  const query = String(toolCall?.input?.query || "").trim();
  if (!query) throw new Error("حدّد كلمة أو عبارة للبحث عنها.");
  const terms = query.split(/\s+/).filter(Boolean);
  const attachments = attachmentList(attachment, ctx);
  const leaves = collectLeafNodes(attachments, ["lesson", "notebook"]);
  for (const a of attachments) if (a.kind === "lesson" && !leaves.some((l) => sameId(l.id, String(a.id)))) leaves.push({ kind: isNotebook(a) ? "notebook" : "lesson", id: a.id, title: a.title });
  if (!leaves.length) return "There are no lessons or notebooks inside the attachments to search.";

  const list = leaves.slice(0, SEARCH_MAX_ITEMS);
  const results = new Array(list.length);
  let done = 0;
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const i = cursor++;
      const node = list[i];
      try {
        const loaded = await loadLessonOrNotebook(String(node.id), attachments);
        if (loaded.kind === "payload") {
          const { total, snippets } = findSnippets(extractSearchPieces(loaded.payload), terms);
          const titleHit = terms.some((t) => String(node.title || "").toLowerCase().includes(t.toLowerCase()));
          results[i] = { node, total, snippets, titleHit };
        } else results[i] = { node, skipped: loaded.kind === "protected" ? "password-protected" : "no content" };
      } catch {
        results[i] = { node, skipped: "could not be read" };
      }
      ctx?.setDetail?.(`${++done}/${list.length} — ${node.title || node.id}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEARCH_CONCURRENCY, list.length) }, worker));

  const hits = results.filter((r) => r && !r.skipped && (r.total || r.titleHit));
  const skipped = results.filter((r) => r?.skipped);
  const lines = hits.map((r) => {
    const kind = r.node.kind === "notebook" ? "notebook" : "lesson";
    const head = `- [${kind}] ${r.node.title} (id: ${r.node.id}) — ${r.total} match${r.total === 1 ? "" : "es"}${r.titleHit ? " + in the title" : ""}`;
    return [head, ...r.snippets.map((s) => `    ${s}`)].join("\n");
  });
  const header = `Search results for "${query}" in ${list.length} item${list.length === 1 ? "" : "s"}${leaves.length > list.length ? ` (of ${leaves.length}; limited to the first ${SEARCH_MAX_ITEMS})` : ""}:`;
  const footer = skipped.length ? `\n${skipped.length} item${skipped.length === 1 ? "" : "s"} could not be searched: ${skipped.map((r) => `${r.node.title} (${r.skipped})`).join(", ")}` : "";
  return `${header}\n${lines.length ? lines.join("\n") : "No results."}${footer}\n(For details call fetch_attached_lesson with the item id.)`;
}

/** Dispatches the attachment tools. `ctx` is the tool context (attachments of the whole conversation, setDetail). */
export function handleAttachmentToolCall(toolCall, attachment = null, ctx = null) {
  if (toolCall?.name === "fetch_attached_quiz") return handleAttachedQuizToolCall(toolCall, attachment, ctx);
  if (toolCall?.name === "fetch_attached_lesson") return handleAttachedLessonToolCall(toolCall, attachment, ctx);
  if (toolCall?.name === "search_attached_content") return handleSearchAttachedContentToolCall(toolCall, attachment, ctx);
  const err = new Error(`Unknown attachment tool: ${toolCall?.name}`);
  err.userMessage = "أداة غير معروفة.";
  throw err;
}

/** The images of a lesson/notebook or quiz, in reading order, as `view_image` candidates. */
export async function collectItemImages({ source, id }, ctx = null) {
  const requestedId = String(id || "");
  let title;
  let payload;
  if (source === "quiz") {
    ({ title, payload } = await loadQuiz(requestedId, null, ctx));
  } else {
    const loaded = await loadLessonOrNotebook(requestedId, attachmentList(null, ctx));
    if (loaded.kind === "protected") throw new Error(protectedReply(loaded.hint, loaded.title, requestedId));
    ({ title, payload } = loaded);
  }
  const base = payload?.meta?.mediaBaseUrl || payload?.mediaBaseUrl || null;
  const assets = payload?.assets || [];
  return extractImageRefs(payload || {}).map((ref) => {
    const asset = assets.find((a) => a?.path === ref.replace(/^\.?\//, ""));
    return { src: asset?.url || getMediaUrlCandidates(ref, base)[0] || ref, label: title };
  });
}
