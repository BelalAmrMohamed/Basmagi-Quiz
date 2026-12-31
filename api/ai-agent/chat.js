// =============================================================================
// api/ai-agent/chat.js
// POST /api/ai-agent/chat
// Body: {
//   provider: "google" | "deepseek" | "claude",
//   model?: string,            // optional model override (Settings tab's model
//                              // picker); validated server-side against a
//                              // per-provider allowlist (see
//                              // _providerClients.js's ALLOWED_MODELS) and
//                              // falls back to that provider's own
//                              // lightest/cheapest/latest default when
//                              // omitted or unrecognized. ONLY honored on
//                              // the useOwnKey path — on the platform-key
//                              // path (shared free-tier keys) this is
//                              // always ignored and the default is forced,
//                              // so no caller — admin or capped regular
//                              // user alike — can select a heavier model
//                              // and drain shared quota.
//   messages: [{
//     role: "user"|"assistant",
//     content: string,
//     attachments?: [{ mimeType: string, base64: string, name?: string }],
//   }, ...],
//   useOwnKey?: boolean,
//   ownKey?: string,           // required if useOwnKey is true
//   turnId?: string,           // uuid, one per user message; same value on every
//                              // request of that message (quota is per turn)
//   systemPrompt?: string,     // optional system-role instructions
//   enableTools?: boolean,     // if true, offers page-selected tools (see _tools.js)
//   toolNames?: string[],      // which tools to offer when enableTools is true —
//                              // subset of ["create_lesson","add_lesson_section",
//                              // "add_lesson_question","create_quiz","edit_quiz",
//                              // "edit_current_quiz","delete_quiz","reset_quiz_page",
//                              // "create_folder","create_course","move_item",
//                              // "notebook_add_cell","notebook_edit_cell",
//                              // "notebook_delete_cell","notebook_run_cell"] (see TOOLS_BY_NAME
//                              // below — "edit_quiz" and "edit_current_quiz" are two
//                              // different SCHEMAS for the same action, pick one not
//                              // both). Defaults to the original three (create/edit/
//                              // delete) when omitted, so existing callers need no
//                              // changes. The three folder/course tools only make
//                              // sense on a page whose system prompt also includes a
//                              // folder-tree listing (see buildFolderTreeContextPrompt
//                              // in user-content-view.js) — without it the model has
//                              // no titles to reference and every call would fail
//                              // resolution.
// }
//
// ATTACHMENTS: max 1 per message, 4MB decoded (see MAX_ATTACHMENT_BYTES —
// Vercel's own request body cap is the real binding constraint here, not
// any provider's own limit). Images/PDF are sent natively to Google/Claude;
// everything else (currently just .docx) is text-extracted server-side via
// processAttachments() and folded into `content` — this is also what makes
// attachments work at all with DeepSeek, which has no file input in its API.
// Files cost meaningfully more tokens/quota than plain text — routing
// file-bearing requests through the user's own key (useOwnKey) rather than
// the platform pool is recommended when possible; see OWN_KEY_ATTACHMENT_RATE_LIMIT
// below for why the own-key path already treats them differently.
// Success 200: { text: string, toolCalls?: Array<{ name: string, input: object }> }
// Failure 400/401/403/429/500: { error: string }
//
// AUTHORIZATION:
// The platform's rotated free-tier keys (getNextKey in _keyPool.js) are
// available to EVERYONE now, including anonymous/never-logged-in users —
// there is no more level gate. What's required instead:
//   - a valid admin JWT (see _middleware.js::requireAdmin) — "Verified
//     Admin" — uncapped, OR
//   - a valid regular-user JWT (see api/user-profile.js's action=identify,
//     minted for every user including anonymous ones via a client-side
//     device_id — see public/src/shared/userLevel.js) — capped at
//     AI_AGENT_DAILY_LIMIT platform-key USER MESSAGES per UTC day, tracked in
//     user_profiles.ai_agent_usage_count/_date and enforced atomically in
//     Postgres so concurrent requests can't race past the cap. The unit is
//     one user message ("turn"): the client sends the same `turnId` (uuid)
//     with every model round-trip of that message, the first request of a
//     turn is charged and the later ones are free (while the turn is live:
//     under 60 steps and 15 minutes) — see _quota.js::chargeAgentTurn and
//     the increment_ai_agent_usage_turn() migration. A request without a
//     valid turnId is charged per request (the old behaviour), so cached
//     old front-ends keep working.
// Both JWTs are minted server-side with a server-computed claim (admin
// role / user profileId), so neither the identity nor the resulting quota
// row is spoofable by a client.
//
// Everyone can still use the endpoint uncapped by setting useOwnKey: true
// and supplying their own key — that path skips the platform pool and both
// the auth and quota checks entirely, and the key is never persisted
// server-side.
// =============================================================================

import { applyCors, requireAdminLive, handleAuthError } from "../_middleware.js";
import { getNextKey, hasPlatformKeys } from "./_keyPool.js";
import handleUsage from "./_usageHandler.js";
import { recordPlatformUsage } from "./_usage.js";
import { chargeAgentTurn } from "./_quota.js";
import { callProvider, openProviderStream, isSupportedProvider } from "./_providerClients.js";
import { OWN_KEY_DEFAULT_MODELS, resolveModelId, resolvePlatformModelId } from "../../public/src/shared/ai-models.js";
import { describeProviderError, buildDebugInfo } from "./_providerErrors.js";
import { SEARCH_YOUTUBE_TOOL, LIST_YOUTUBE_TOOL, ADD_YOUTUBE_TOOL, SUMMARIZE_YOUTUBE_TOOL, REMOVE_YOUTUBE_TOOL, CREATE_FILE_TOOL, EDIT_PDF_TOOL, CREATE_PDF_TOOL } from "./_tools.js";
import { handleCreatePdfRequest } from "./_pdfMarkdown.js";
import { handleMcpProxyRequest } from "./_mcpProxy.js";
import { CREATE_QUIZ_TOOL, ADD_LESSON_QUESTION_TOOL, CREATE_LESSON_TOOL, ADD_LESSON_SECTION_TOOL, EDIT_QUIZ_TOOL, EDIT_CURRENT_QUIZ_TOOL, DELETE_QUIZ_TOOL, RESET_QUIZ_PAGE_TOOL, CREATE_FOLDER_TOOL, CREATE_COURSE_TOOL, MOVE_ITEM_TOOL, FETCH_ATTACHED_QUIZ_TOOL, FETCH_ATTACHED_LESSON_TOOL, SEARCH_ATTACHED_CONTENT_TOOL, SEARCH_LIBRARY_TOOL, PARSE_ITEM_INFO_TOOL, GET_USER_ACTIVITY_TOOL, CHECK_USAGE_TOOL, LIST_TRASH_TOOL, RESTORE_TRASH_ITEM_TOOL, GET_CREATOR_INFO_TOOL, DISPLAY_CREATOR_CARD_TOOL, CREATE_FLASHCARDS_TOOL, NOTEBOOK_ADD_CELL_TOOL, NOTEBOOK_EDIT_CELL_TOOL, NOTEBOOK_DELETE_CELL_TOOL, NOTEBOOK_RUN_CELL_TOOL, NOTEBOOK_SET_CELLS_TOOL, NOTEBOOK_RUN_ALL_TOOL, NOTEBOOK_CLEAR_OUTPUTS_TOOL, NOTEBOOK_LIST_FILES_TOOL, NOTEBOOK_READ_FILE_TOOL, NOTEBOOK_WRITE_FILE_TOOL, NOTEBOOK_DELETE_FILE_TOOL, NOTEBOOK_RENAME_FILE_TOOL, NOTEBOOK_LIST_SAMPLES_TOOL, NOTEBOOK_ADD_FROM_SAMPLES_TOOL, NOTEBOOK_SEARCH_CELLS_TOOL, CREATE_NOTEBOOK_TOOL, EDIT_ITEM_TOOL, GET_AUTHORING_GUIDE_TOOL, LOAD_SKILL_TOOL, READ_SKILL_RESOURCE_TOOL, CREATE_SKILL_TOOL, EDIT_SKILL_TOOL, ASK_USER_TOOL, SUGGEST_PLUGIN_TOOL, RUN_PYTHON_TOOL, RUN_MATLAB_TOOL, RUN_CPP_TOOL, RUN_RUST_TOOL, RUN_SQL_TOOL, ACTIVATE_TOOLS_TOOL, UPDATE_PLAN_TOOL, SAVE_MEMORY_TOOL, DELETE_MEMORY_TOOL, GET_QUIZ_HISTORY_TOOL, RUN_SUBAGENT_TOOL, VIEW_IMAGE_TOOL, OCR_IMAGE_TOOL, DIGEST_SOURCE_TOOL } from "./_tools.js";
import jwt from "jsonwebtoken";
import mammoth from "mammoth";
import { makeClient } from "../_supabase.js";

// ── File attachments (Task 3) ──────────────────────────────────────────────
// Deliberately handled inside this single endpoint rather than a new
// serverless function — the project is close to Vercel Hobby's 12-function
// cap (see public-config.js's comment re: the removed /api/env route), so
// every new capability here needs to fold into an existing route.
//
// Vercel's default request body limit (4.5MB on Hobby) is well below
// Gemini's own ~20MB inline-file limit, so *that* is the real binding
// constraint — enforce a conservative cap here so oversized uploads fail
// with a clear message instead of an opaque 413 from the platform.
//
// MAX_ATTACHMENT_BYTES is a per-file ceiling (still needed so one runaway
// file can't dominate the budget on its own), but the real gate for
// "how many files can ride in one message" is MAX_TOTAL_ATTACHMENT_BYTES,
// checked against the SUM of every attachment's decoded size — files don't
// each get an equal slice of the budget, one attachment can be 4MB and
// another can be 50KB, as long as the total fits. Budget math: base64
// inflates decoded bytes by ~4/3 on the wire, and the JSON envelope
// (message text, conversation history, system prompt) needs its own room
// under the 4.5MB body cap, so the total decoded-attachment budget is set
// well below what 4.5MB / (4/3) alone would suggest.
const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024; // per-file ceiling, base64-decoded size
const MAX_TOTAL_ATTACHMENT_BYTES = 3 * 1024 * 1024; // combined ceiling across all attachments on one message, base64-decoded
const MAX_ATTACHMENTS_PER_MESSAGE = 10; // v2: multiple files, gated by MAX_TOTAL_ATTACHMENT_BYTES above, not an equal per-file split

// Gemini and Claude both take these natively (see _providerClients.js);
// anything else goes through extractAttachmentText() below instead.
const NATIVELY_SUPPORTED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function base64ByteLength(base64) {
  // Cheap approximation good enough for a size guard: 4 base64 chars encode
  // 3 raw bytes, minus up to 2 bytes for padding.
  const padding = (base64.match(/=+$/) || [""])[0].length;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/**
 * DeepSeek has no file/image input in its API at all (text-only), and
 * neither Gemini nor Claude take .docx/.pptx natively. For any mime type
 * outside NATIVELY_SUPPORTED_MIME_TYPES, extract plain text server-side and
 * fold it into the message's `content` instead of sending it as a binary
 * attachment — this is also what makes DeepSeek usable when a file is
 * attached (see _providerClients.js's top comment).
 *
 * v1 supports .docx via mammoth. .pptx extraction is a larger lift (no
 * lightweight library on hand) and is intentionally out of scope for now —
 * unsupported types get a clear error back to the user rather than silently
 * doing nothing.
 * @param {{mimeType: string, base64: string, name?: string}} attachment
 * @returns {Promise<string>} extracted plain text
 */
async function extractAttachmentText(attachment) {
  const buffer = Buffer.from(attachment.base64, "base64");
  if (attachment.mimeType === DOCX_MIME_TYPE) {
    const { value } = await mammoth.extractRawText({ buffer });
    return value || "";
  }
  // Any other file is accepted if its CONTENT is text. The browser's mime type
  // is unreliable for code (.ts is reported as video/mp2t, .m/.cs as
  // octet-stream or empty), so content decides, not the type or extension.
  const text = decodeTextBuffer(buffer);
  if (text !== null) return text;
  const err = new Error(`Unsupported attachment type for extraction: ${attachment.mimeType}`);
  err.userFacing = true;
  err.userMessage = UNSUPPORTED_ATTACHMENT_MESSAGE;
  throw err;
}

const UNSUPPORTED_ATTACHMENT_MESSAGE =
  "لا يمكن معالجة نوع هذا الملف حاليًا. الأنواع المدعومة: صور، PDF، Word (.docx)، وكل ملفات النصوص والأكواد.";

/** Decodes a text/code file (UTF-8, or UTF-16 with BOM); returns null for binary data. */
function decodeTextBuffer(buffer) {
  if (!buffer.length) return "";
  try {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer.subarray(2));
    if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer.subarray(2));
    if (buffer.includes(0)) return null; // NUL bytes => binary
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/**
 * Validates and, where needed, converts each message's attachments in
 * place — extracting text for non-natively-supported file types (folded
 * into that message's `content`) and leaving natively-supported types
 * (images/PDF) untouched for the provider adapter to send as binary parts.
 * Mutates and returns the same messages array.
 * @param {Array<object>} messages
 * @returns {Promise<Array<object>>}
 */
async function processAttachments(messages) {
  for (const message of messages) {
    if (!Array.isArray(message.attachments) || !message.attachments.length) continue;

    if (message.attachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      const err = new Error("Too many attachments on one message");
      err.userFacing = true;
      err.userMessage = `يمكن إرفاق ${MAX_ATTACHMENTS_PER_MESSAGE} ملفات كحد أقصى في كل رسالة.`;
      throw err;
    }

    // Sum first, across every attachment on this message, before doing any
    // per-file work below — a message that's already over budget should
    // fail with one clear "too much total" error rather than an unrelated
    // "this specific file is too big" error for whichever file happens to
    // be last in the array.
    let totalBytes = 0;
    for (const att of message.attachments) {
      if (!att?.base64) continue;
      totalBytes += base64ByteLength(att.base64);
    }
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      const err = new Error(`Total attachment size too large: ${totalBytes} bytes`);
      err.userFacing = true;
      err.userMessage = `الحجم الإجمالي للملفات المرفقة كبير جدًا (الحد الأقصى ${(MAX_TOTAL_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(1)} ميجابايت لكل الملفات معًا).`;
      throw err;
    }

    const remainingAttachments = [];
    for (const att of message.attachments) {
      if (!att?.base64 || !att?.mimeType) continue;

      const byteLength = base64ByteLength(att.base64);
      if (byteLength > MAX_ATTACHMENT_BYTES) {
        const err = new Error(`Attachment too large: ${byteLength} bytes`);
        err.userFacing = true;
        err.userMessage = "حجم أحد الملفات كبير جدًا (الحد الأقصى 4 ميجابايت لكل ملف).";
        throw err;
      }

      if (NATIVELY_SUPPORTED_MIME_TYPES.has(att.mimeType)) {
        remainingAttachments.push(att);
        continue;
      }

      try {
        const extractedText = await extractAttachmentText(att);
        const label = att.name ? `\n\n[محتوى الملف المرفق: ${att.name}]\n` : "\n\n[محتوى الملف المرفق]\n";
        message.content = `${message.content || ""}${label}${extractedText}`;
      } catch (extractErr) {
        if (extractErr.userFacing) throw extractErr;
        const err = new Error(`Attachment extraction failed: ${extractErr.message}`);
        err.userFacing = true;
        err.userMessage = UNSUPPORTED_ATTACHMENT_MESSAGE;
        throw err;
      }
    }
    message.attachments = remainingAttachments;
  }
  return messages;
}

// Upstream 429 ("too many requests") / 503 ("model overloaded") are
// transient provider-side conditions, not something wrong with the key or
// our code — surface them as a distinct, friendlier message + a real HTTP
// status the frontend can use to suggest "try again" rather than reading
// as a generic broken-integration error.
function isTransientUpstreamStatus(status) {
  return [429, 500, 502, 503, 504, 529].includes(status);
}

/** Structured fields the client reads instead of the Arabic message. */
function errorHints(friendly, err) {
  if (friendly) {
    return { reason: friendly.reason, ...(friendly.suggestModel ? { suggestModel: true } : {}) };
  }
  if (isTransientUpstreamStatus(err.upstreamStatus)) return { reason: err.upstreamStatus === 429 ? "rate_limit" : "overloaded" };
  return isNetworkLevelFailure(err) ? { reason: "network" } : {};
}

function transientMessageFor(status) {
  return status === 429
    ? "تم الوصول للحد الأقصى من الطلبات لدى مزوّد الذكاء الاصطناعي حاليًا. حاول مرة أخرى خلال قليل."
    : "خوادم مزوّد الذكاء الاصطناعي مشغولة حاليًا (overloaded). حاول مرة أخرى خلال لحظات.";
}

// A bare "fetch failed" (no err.upstreamStatus at all) means the runtime's
// fetch() never got an HTTP response to inspect in the first place — DNS
// resolution failed, the connection was refused, or there's no outbound
// network path to the provider host at all (common on a dev machine behind
// a restrictive proxy/firewall, or with no internet access). This is
// distinct from every case above, where the provider *did* respond and we
// have a real status code — so give it its own message instead of the
// same generic "فشل الاتصال" a reader can't act on, and log the specific
// cause code (ENOTFOUND/ECONNREFUSED/etc, available on err.cause on
// undici's fetch) to make this diagnosable from server logs alone.
function isNetworkLevelFailure(err) {
  return !err?.upstreamStatus && (err?.cause?.code || /fetch failed/i.test(err?.message || ""));
}

function networkFailureMessage() {
  return "تعذّر الوصول إلى خادم مزوّد الذكاء الاصطناعي عبر الشبكة. تحقق من اتصال الخادم بالإنترنت (DNS/جدار الحماية) وحاول مرة أخرى.";
}

import { isRateLimitedAsync } from "../_rateLimit.js";

// Per-IP limiter for the own-key proxy path, to keep this endpoint from being
// used as an open relay. Distributed via Upstash Redis when configured, with
// in-memory fallback.
const OWN_KEY_RATE_LIMIT = 20; // requests per minute, plain text
const OWN_KEY_ATTACHMENT_RATE_LIMIT = 6; // requests per minute, file-bearing

// Daily cap on platform-key USER MESSAGES for regular (non-admin) users (one
// message = one agent turn, however many model round-trips it takes). Resets
// at UTC midnight — see increment_ai_agent_usage_turn() in the 20261119120000
// migration and the older increment_ai_agent_usage() (per-request fallback). Chosen as a plain
// constant rather than a per-level scale: the old Level 10+ gate already
// went away, so there's no remaining "tier" to scale a limit by, just a
// single flat allowance shared by every non-admin user, logged in or not.
const AI_AGENT_DAILY_LIMIT = 15;

let cachedSupabaseClient = null;
function getSupabaseClient() {
  if (!cachedSupabaseClient) {
    cachedSupabaseClient = makeClient("service");
  }
  return cachedSupabaseClient;
}

// Verifies a regular-user JWT minted by /api/user-profile.js (action=
// identify or action=sync-progress) and returns its profileId, or null if
// the token is missing/invalid. profileId is server-assigned at mint time
// — never something the client set directly — so it's a safe row key for
// the quota check below (same guarantee as the admin JWT path via
// requireAdmin).
function getRegularUserProfileId(req) {
  const authHeader = req.headers["authorization"] || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
    return payload.role === "user" && payload.profileId ? payload.profileId : null;
  } catch {
    return null;
  }
}

/**
 * Charges today's platform-key quota for a regular user's profile: once per
 * user message (turnId), or once per request when no valid turnId was sent.
 * Fails CLOSED (allowed: false) on any DB error.
 * @param {string} profileId
 * @param {unknown} turnId
 * @returns {Promise<{allowed: boolean, usageCount: number, charged: boolean}>}
 */
function checkAndChargeDailyUsage(profileId, turnId) {
  return chargeAgentTurn({
    rpc: (name, args) => getSupabaseClient().rpc(name, args),
    profileId,
    turnId,
    dailyLimit: AI_AGENT_DAILY_LIMIT,
  });
}

// All tools ever offered, keyed by a REQUEST-level name — callers select a
// subset via `toolNames` (see below) rather than this endpoint hardcoding
// one fixed set. Add a new tool here once, then any page can opt in by
// name without touching this file again.
//
// NOTE: "edit_quiz" and "edit_current_quiz" both produce a tool whose own
// `.name` field is "edit_quiz" (that's what the model's function-call
// response and the frontend's onToolCall dispatch both key on) — they're
// two different SCHEMAS for the same underlying action, picked per-page.
// EDIT_QUIZ_TOOL requires a `currentTitle` to disambiguate one quiz among
// many (home page's quiz list); EDIT_CURRENT_QUIZ_TOOL drops that field
// entirely for pages with exactly one quiz in scope (create-quiz editor) —
// its schema-level presence, even as merely optional, invited the model to
// fill in a currentTitle that page's tool handler would ignore anyway. Only
// one of the two should ever appear in a single request's `toolNames`.
export const TOOLS_BY_NAME = {
  create_quiz: CREATE_QUIZ_TOOL,
  add_lesson_question: ADD_LESSON_QUESTION_TOOL,
  create_lesson: CREATE_LESSON_TOOL,
  add_lesson_section: ADD_LESSON_SECTION_TOOL,
  edit_quiz: EDIT_QUIZ_TOOL,
  edit_current_quiz: EDIT_CURRENT_QUIZ_TOOL,
  delete_quiz: DELETE_QUIZ_TOOL,
  reset_quiz_page: RESET_QUIZ_PAGE_TOOL,
  create_folder: CREATE_FOLDER_TOOL,
  create_course: CREATE_COURSE_TOOL,
  move_item: MOVE_ITEM_TOOL,
  notebook_add_cell: NOTEBOOK_ADD_CELL_TOOL,
  notebook_edit_cell: NOTEBOOK_EDIT_CELL_TOOL,
  notebook_delete_cell: NOTEBOOK_DELETE_CELL_TOOL,
  notebook_run_cell: NOTEBOOK_RUN_CELL_TOOL,
  notebook_set_cells: NOTEBOOK_SET_CELLS_TOOL,
  notebook_run_all: NOTEBOOK_RUN_ALL_TOOL,
  notebook_clear_outputs: NOTEBOOK_CLEAR_OUTPUTS_TOOL,
  notebook_list_files: NOTEBOOK_LIST_FILES_TOOL,
  notebook_read_file: NOTEBOOK_READ_FILE_TOOL,
  notebook_write_file: NOTEBOOK_WRITE_FILE_TOOL,
  notebook_delete_file: NOTEBOOK_DELETE_FILE_TOOL,
  notebook_rename_file: NOTEBOOK_RENAME_FILE_TOOL,
  notebook_list_samples: NOTEBOOK_LIST_SAMPLES_TOOL,
  notebook_add_from_samples: NOTEBOOK_ADD_FROM_SAMPLES_TOOL,
  notebook_search_cells: NOTEBOOK_SEARCH_CELLS_TOOL,
  fetch_attached_quiz: FETCH_ATTACHED_QUIZ_TOOL,
  fetch_attached_lesson: FETCH_ATTACHED_LESSON_TOOL,
  search_attached_content: SEARCH_ATTACHED_CONTENT_TOOL,
  // Read-only discovery tools — schemas only. Always resolved client-side
  // (see _tools.js's own comment on these three) — this map exists only so
  // a page can opt in by name; chat.js itself never branches on these
  // names for server-side execution the way it might for a future
  // server-resolved tool.
  search_library: SEARCH_LIBRARY_TOOL,
  parse_item_info: PARSE_ITEM_INFO_TOOL,
  get_user_activity: GET_USER_ACTIVITY_TOOL,
  check_usage: CHECK_USAGE_TOOL,
  list_trash: LIST_TRASH_TOOL,
  restore_trash_item: RESTORE_TRASH_ITEM_TOOL,
  get_creator_info: GET_CREATOR_INFO_TOOL,
  display_creator_card: DISPLAY_CREATOR_CARD_TOOL,
  create_flashcards: CREATE_FLASHCARDS_TOOL,
  create_notebook: CREATE_NOTEBOOK_TOOL,
  edit_item: EDIT_ITEM_TOOL,
  get_authoring_guide: GET_AUTHORING_GUIDE_TOOL,
  search_youtube: SEARCH_YOUTUBE_TOOL,
  list_youtube: LIST_YOUTUBE_TOOL,
  add_youtube: ADD_YOUTUBE_TOOL,
  summarize_youtube: SUMMARIZE_YOUTUBE_TOOL,
  remove_youtube: REMOVE_YOUTUBE_TOOL,
  create_file: CREATE_FILE_TOOL,
  create_pdf: CREATE_PDF_TOOL,
  edit_pdf: EDIT_PDF_TOOL,
  load_skill: LOAD_SKILL_TOOL,
  read_skill_resource: READ_SKILL_RESOURCE_TOOL,
  create_skill: CREATE_SKILL_TOOL,
  edit_skill: EDIT_SKILL_TOOL,
  ask_user: ASK_USER_TOOL,
  suggest_plugin: SUGGEST_PLUGIN_TOOL,
  run_python: RUN_PYTHON_TOOL,
  run_matlab: RUN_MATLAB_TOOL,
  run_cpp: RUN_CPP_TOOL,
  run_rust: RUN_RUST_TOOL,
  run_sql: RUN_SQL_TOOL,
  activate_tools: ACTIVATE_TOOLS_TOOL,
  update_plan: UPDATE_PLAN_TOOL,
  save_memory: SAVE_MEMORY_TOOL,
  delete_memory: DELETE_MEMORY_TOOL,
  get_quiz_history: GET_QUIZ_HISTORY_TOOL,
  digest_source: DIGEST_SOURCE_TOOL,
  run_subagent: RUN_SUBAGENT_TOOL,
  view_image: VIEW_IMAGE_TOOL,
  ocr_image: OCR_IMAGE_TOOL,
};

// Historical default — the home page's original three tools — kept so
// existing callers that pass `enableTools: true` without `toolNames` (i.e.
// every caller before this field existed) keep working unchanged.
const DEFAULT_TOOL_NAMES = ["create_quiz", "edit_quiz", "delete_quiz"];
export const maxDuration = 60;

function beginEventStream(res) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
}

function writeStreamEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function streamingOptions(req, res, requested) {
  if (!requested) return undefined;
  const controller = new AbortController();
  let opened = false;
  let finished = false;
  res.on?.("close", () => {
    if (!finished) controller.abort(new DOMException("Client disconnected", "AbortError"));
  });
  return {
    signal: controller.signal,
    onOpen() { if (!opened) { opened = true; beginEventStream(res); } },
    onEvent(event) {
      if (!opened) { opened = true; beginEventStream(res); }
      writeStreamEvent(res, event.type, event.type === "toolCall" ? event.toolCall : { delta: event.delta });
    },
    finish(result) {
      if (!opened) { opened = true; beginEventStream(res); }
      writeStreamEvent(res, "done", result);
      finished = true;
      res.end();
    },
    fail(error, extra) {
      if (!opened) return false;
      writeStreamEvent(res, "error", { error: error || "فشل الاتصال بمزوّد الذكاء الاصطناعي", ...(extra || {}) });
      finished = true;
      res.end();
      return true;
    },
    get opened() { return opened; },
  };
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  // /api/ai-agent/usage is rewritten here (Hobby plan: 12 functions max).
  if (req.method === "GET" && req.query?.action === "usage") {
    // Optionally attach the signed-in regular user's daily quota when an Authorization header is present.
    let userQuota = null;
    if (req.headers?.authorization) {
      try {
        await requireAdminLive(req);
        userQuota = { unlimited: true };
      } catch (_) {
        const profileId = getRegularUserProfileId(req);
        if (profileId) {
          try {
            const today = new Date().toISOString().slice(0, 10);
            const { data } = await getSupabaseClient()
              .from("user_profiles")
              .select("ai_agent_usage_count, ai_agent_usage_date")
              .eq("id", profileId)
              .maybeSingle();
            const used = data?.ai_agent_usage_date === today ? Number(data.ai_agent_usage_count || 0) : 0;
            userQuota = { used, limit: AI_AGENT_DAILY_LIMIT };
          } catch (_) { /* omit userQuota on lookup error */ }
        }
      }
    }
    return handleUsage(req, res, { userQuota });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  if (req.body?.action === "test-key") {
    const ip =
      req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
      req.socket?.remoteAddress ||
      "unknown";
    if (await isRateLimitedAsync(`test-key:${ip}`, 10)) {
      return res.status(429).json({ ok: false, error: "محاولات كثيرة لاختبار المفتاح، حاول بعد دقيقة." });
    }
    const { provider: testProvider, apiKey: testKey, model: testModel } = req.body || {};
    if (!isSupportedProvider(testProvider)) {
      return res.status(400).json({ ok: false, error: "مزوّد غير مدعوم." });
    }
    const cleanKey = typeof testKey === "string" ? testKey.trim() : "";
    if (!cleanKey) {
      return res.status(400).json({ ok: false, error: "المفتاح فارغ." });
    }
    try {
      await callProvider(
        testProvider,
        cleanKey,
        [{ role: "user", content: "Reply with OK only." }],
        "",
        [],
        testModel || undefined,
        "",
      );
      return res.status(200).json({ ok: true });
    } catch (err) {
      const friendly = describeProviderError(err, { provider: testProvider, model: testModel, ownKey: true });
      return res.status(200).json({ ok: false, error: friendly?.message || err?.message || "المفتاح غير صالح أو تعذّر الاتصال بالمزوّد." });
    }
  }

  if (req.body?.action === "createPdf") {
    const ip =
      req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
      req.socket?.remoteAddress ||
      "unknown";
    if (await isRateLimitedAsync(`chat-pdf:${ip}`, 15)) {
      return res.status(429).json({ error: "طلبات كثيرة جدًا لإنشاء PDF، حاول لاحقًا" });
    }
    return handleCreatePdfRequest(req, res);
  }

  if (req.body?.action === "mcpProxy") {
    return handleMcpProxyRequest(req, res);
  }

  const { provider, model, effort, messages, useOwnKey, ownKey, systemPrompt, enableTools, toolNames, customTools, turnId, stream } =
    req.body || {};

  if (!isSupportedProvider(provider)) {
    return res.status(400).json({ error: "مزوّد غير مدعوم" });
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: "الرسائل مطلوبة" });
  }

  // `toolNames` lets each page offer only the tools that make sense for it
  // (e.g. the create-quiz editor offers edit/reset but not create/delete —
  // there's no "other quiz" to create or delete from inside the editor of
  // one). Unknown names are silently dropped rather than erroring, so a
  // typo degrades to "fewer tools" instead of a hard failure.
  const requestedNames = Array.isArray(toolNames) && toolNames.length
    ? toolNames
    : DEFAULT_TOOL_NAMES;
  const droppedToolNames = enableTools
    ? requestedNames.filter((name) => !TOOLS_BY_NAME[name])
    : [];
  if (droppedToolNames.length) {
    console.warn("[ai-agent/chat] Dropped unknown toolNames:", droppedToolNames);
  }
  const sanitizedCustomTools = Array.isArray(customTools)
    ? customTools
        .filter((t) => t && typeof t.name === "string" && /^mcp__[a-zA-Z0-9_-]{1,60}$/.test(t.name))
        .slice(0, 64)
        .map((t) => ({
          name: t.name,
          description: String(t.description || "Custom MCP tool").slice(0, 1000),
          input_schema: t.input_schema && typeof t.input_schema === "object" && t.input_schema.type === "object"
            ? t.input_schema
            : { type: "object", properties: {} },
        }))
    : [];
  const baseTools = enableTools
    ? requestedNames.map((name) => TOOLS_BY_NAME[name]).filter(Boolean)
    : [];
  const tools = enableTools && (baseTools.length || sanitizedCustomTools.length)
    ? [...baseTools, ...sanitizedCustomTools]
    : undefined;

  try {
    await processAttachments(messages);
  } catch (err) {
    console.error("[ai-agent/chat] attachment processing error:", err);
    return res.status(400).json({ error: err.userMessage || "تعذر معالجة الملف المرفق" });
  }

  // Attachments cost noticeably more per request (larger payload/context),
  // so requests carrying a still-binary attachment (image/PDF headed to
  // Google or Claude) get a tighter own-key rate limit than plain text.
  const hasBinaryAttachment = messages.some(
    (m) => Array.isArray(m.attachments) && m.attachments.length > 0,
  );

  // ── Own-key path: bypass auth + platform pool entirely ───────────────────
  if (useOwnKey) {
    if (!ownKey || typeof ownKey !== "string") {
      return res.status(400).json({ error: "مفتاح API مطلوب" });
    }

    const ip =
      req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
      req.socket?.remoteAddress ||
      "unknown";
    const limit = hasBinaryAttachment ? OWN_KEY_ATTACHMENT_RATE_LIMIT : OWN_KEY_RATE_LIMIT;
    const rlKey = hasBinaryAttachment ? `chat-own-key-att:${ip}` : `chat-own-key:${ip}`;
    if (await isRateLimitedAsync(rlKey, limit)) {
      return res.status(429).json({ error: "طلبات كثيرة جدًا، حاول لاحقًا", reason: "rate_limit", retryable: true });
    }

    const streamState = streamingOptions(req, res, stream === true);
    // Own key: any catalog model is allowed; unknown/empty -> the own-key default.
    const ownModel = resolveModelId(provider, model, OWN_KEY_DEFAULT_MODELS[provider]);
    try {
      const invoke = streamState ? openProviderStream : callProvider;
      const result = await invoke(provider, ownKey, messages, systemPrompt, tools, ownModel, effort, streamState);
      if (streamState) { streamState.finish(result); return res; }
      return res.status(200).json(result);
    } catch (err) {
      const ctx = { provider, model: ownModel, ownKey: true };
      const friendly = describeProviderError(err, ctx);
      // `debug` = full redacted technical text for the UI's "copy details" button.
      const debug = friendly?.debug || buildDebugInfo(err, ctx);
      if (streamState?.opened) {
        const retryable = friendly ? Boolean(friendly.retryable) : isTransientUpstreamStatus(err.upstreamStatus) || isNetworkLevelFailure(err);
        if (err?.name !== "AbortError") {
          streamState.fail(friendly?.message || err.message, {
            code: friendly?.code,
            ...errorHints(friendly, err),
            debug,
            transient: isTransientUpstreamStatus(friendly?.status ?? err.upstreamStatus) || undefined,
            retryable: retryable || undefined,
            ...(friendly?.retryAfterMs != null ? { retryAfterMs: friendly.retryAfterMs } : {}),
          });
        }
        return res;
      }
      console.error(
        "[ai-agent/chat] own-key provider error:",
        err,
        err?.cause ? `(cause: ${err.cause.code || err.cause})` : "",
      );
      if (friendly) {
        const transient = isTransientUpstreamStatus(friendly.status);
        return res.status(transient ? friendly.status : 502).json({
          error: friendly.message,
          code: friendly.code,
          ...errorHints(friendly, err),
          debug,
          transient: transient || undefined,
          retryable: friendly.retryable || undefined,
          ...(friendly.retryAfterMs != null ? { retryAfterMs: friendly.retryAfterMs } : {}),
        });
      }
      // Unrecognised error: keep the original wording, plus the debug text.
      if (isTransientUpstreamStatus(err.upstreamStatus)) {
        return res.status(err.upstreamStatus).json({
          error: transientMessageFor(err.upstreamStatus),
          debug,
          transient: true,
          retryable: true,
          ...errorHints(null, err),
        });
      }
      if (isNetworkLevelFailure(err)) {
        return res.status(502).json({ error: networkFailureMessage(), debug, networkLevel: true, retryable: true, reason: "network" });
      }
      return res.status(502).json({ error: "فشل الاتصال بمزوّد الذكاء الاصطناعي", debug });
    }
  }

  // ── Platform-key path: open to everyone, capped by a daily quota ────────
  // Verified admins bypass the quota entirely. Everyone else — logged in or
  // fully anonymous — is identified via their user_profiles JWT (minted at
  // /api/user-profile identify/sync-progress; see getRegularUserProfileId)
  // and charged atomically against AI_AGENT_DAILY_LIMIT (once per user message).
  // Checked before charging the daily quota so a user isn't charged a message
  // for a request that can never be served.
  if (!hasPlatformKeys(provider)) {
    return res.status(503).json({ error: "لا توجد مفاتيح منصة متاحة لهذا المزوّد حاليًا", retryable: false });
  }

  let quotaInfo = null;
  const streamState = streamingOptions(req, res, stream === true);
  try {
    await requireAdminLive(req);
  } catch (err) {
    // Only defer to the shared admin-token-expired message when that's
    // literally what happened (a stale admin token) — any other admin-auth
    // failure (no token, malformed token, or simply "not an admin at all")
    // just means this request should be evaluated as a regular user below.
    if (err.message === "TOKEN_EXPIRED" || err.message === "SESSION_REVOKED") {
      handleAuthError(err, res);
      return;
    }

    const profileId = getRegularUserProfileId(req);
    if (!profileId) {
      return res.status(403).json({
        error:
          "تعذّر التحقق من هويتك لاستخدام المساعد الذكي. حاول تحديث الصفحة، أو استخدم مفتاح API الخاص بك بدلاً من ذلك.",
      });
    }

    const { allowed, usageCount } = await checkAndChargeDailyUsage(profileId, turnId);
    if (!allowed) {
      return res.status(429).json({
        error: `لقد استخدمت الحد اليومي للمساعد الذكي (${AI_AGENT_DAILY_LIMIT} رسائل). حاول مرة أخرى غدًا، أو استخدم مفتاح API الخاص بك بدلاً من ذلك.`,
        dailyLimit: AI_AGENT_DAILY_LIMIT,
        usageCount,
        reason: "daily_quota",
        retryable: false,
      });
    }
    quotaInfo = { used: usageCount, limit: AI_AGENT_DAILY_LIMIT };
  }

  const picked = getNextKey(provider);
  if (!picked) {
    return res.status(503).json({ error: "لا توجد مفاتيح منصة متاحة لهذا المزوّد حاليًا", retryable: false });
  }

  // Model selection is only meaningful when the caller supplies their own
  // API key (own-key path above). On the platform-key path every request
  // shares the same rotated Google AI Studio free-tier keys, so honoring a
  // client-requested heavier model here would let any caller — admin or
  // capped regular user alike — drain the shared rate limit for everyone.
  // Only models flagged `platformFree` in the shared catalog (free-tier safe)
  // are honored; anything else is forced to the provider's default.
  const platformModel = resolvePlatformModelId(provider, model);
  try {
    const invoke = streamState ? openProviderStream : callProvider;
    const result = await invoke(provider, picked.key, messages, systemPrompt, tools, platformModel, effort, streamState);
    // Meter the shared pool (feeds the "View Usage" menu). Awaited so the
    // serverless function isn't frozen mid-write; recordPlatformUsage never throws.
    await recordPlatformUsage(provider);
    if (streamState) { streamState.finish(quotaInfo ? { ...result, quota: quotaInfo } : result); return res; }
    return res.status(200).json(quotaInfo ? { ...result, quota: quotaInfo } : result);
  } catch (err) {
    const platformCtx = { provider, model: platformModel, ownKey: false };
    if (streamState?.opened) {
      const friendly = describeProviderError(err, platformCtx);
      const debug = friendly?.debug || buildDebugInfo(err, platformCtx);
      const retryable = friendly ? Boolean(friendly.retryable) : isTransientUpstreamStatus(err.upstreamStatus) || isNetworkLevelFailure(err);
      if (err?.name !== "AbortError") {
        streamState.fail(friendly?.message || "فشل الاتصال بمزوّد الذكاء الاصطناعي", {
          code: friendly?.code,
          ...errorHints(friendly, err),
          debug,
          transient: isTransientUpstreamStatus(friendly?.status ?? err.upstreamStatus) || undefined,
          retryable: retryable || undefined,
          ...(friendly?.retryAfterMs != null ? { retryAfterMs: friendly.retryAfterMs } : {}),
        });
      }
      return res;
    }
    console.error(
      "[ai-agent/chat] platform-key provider error:",
      err,
      err?.cause ? `(cause: ${err.cause.code || err.cause})` : "",
    );
    // `debug` is redacted (API keys masked) by buildDebugInfo, so it is safe to return.
    const friendly = describeProviderError(err, platformCtx);
    const debug = friendly?.debug || buildDebugInfo(err, platformCtx);
    if (friendly) {
      const transient = isTransientUpstreamStatus(friendly.status);
      return res.status(transient ? friendly.status : 502).json({
        error: friendly.message,
        code: friendly.code,
        ...errorHints(friendly, err),
        debug,
        transient: transient || undefined,
        retryable: friendly.retryable || undefined,
        ...(friendly.retryAfterMs != null ? { retryAfterMs: friendly.retryAfterMs } : {}),
      });
    }
    if (isTransientUpstreamStatus(err.upstreamStatus)) {
      return res.status(err.upstreamStatus).json({
        error: transientMessageFor(err.upstreamStatus),
        debug,
        transient: true,
        retryable: true,
        ...errorHints(null, err),
      });
    }
    if (isNetworkLevelFailure(err)) {
      return res.status(502).json({ error: networkFailureMessage(), debug, networkLevel: true, retryable: true, reason: "network" });
    }
    return res.status(502).json({ error: "فشل الاتصال بمزوّد الذكاء الاصطناعي", debug });
  }
}
