// =============================================================================
// public/src/components/ai-agent/ai-agent-chat.js
// Chat tab: conversation state, sending messages to /api/ai-agent/chat,
// and rendering the message list. Self-contained — takes everything it
// needs via createChatPanel(options) so it can be mounted from either the
// "محتواي" view or result.html with different contextual system prompts.
// =============================================================================

import { apiUrl } from "../../shared/api-base.js";
import {
  isTtsSupported, startReading, stopReading, subscribeReading, getReadingState, itemFromElement,
  itemFromText, whenVoicesReady, hasArabicVoice, NO_ARABIC_VOICE_MESSAGE,
} from "../../shared/tts/reader.js";
import { renderMarkdown, detectDirection } from "../../shared/markdown.js";
import { MARKDOWN_CSS } from "../../shared/markdown-css.js";
import { getSystemPrompt, getExportThinking, getReplyLanguage, isAiHelperAvailable } from "./ai-agent-settings.js";
import { getActiveRequestConfig, setKeySource } from "./core/chat-settings.js";
import { getCachedPlatformProviders } from "./ai-agent-usage.js";
import { extractTextFromImage, findChatImageAttachment } from "./core/ocr-tool.js";
import { getUserToken } from "../../shared/userLevel.js";
import { createRichInput } from "../../shared/rich-input/rich-input.js";
import { createDictation } from "../../shared/rich-input/dictation.js";
import { isAdminAuthenticated, getToken as getAdminToken } from "../../shared/adminAuth.js";

function isJwtExpired(token, skewSeconds = 30) {
  try {
    const b64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(b64));
    return typeof exp === "number" && exp * 1000 <= Date.now() + skewSeconds * 1000;
  } catch {
    return true;
  }
}
import { saveConversation, deriveConversationTitle, listConversations, setPending } from "./ai-agent-history-idb.js";
import { digestSource } from "./core/digest.js";
import { repairInterrupted } from "./core/resume.js";
import { createResumeBanner, findResumable, holdTurnLock } from "./components/resume-banner.js";
import { handleAttachedQuizToolCall, handleAttachedLessonToolCall, collectItemImages } from "./ai-agent-attachment-tools.js";
// PHASE 3c: reuses this widget's own self-contained anchored-popover
// engine (ai-agent-dropdown.js), the same one used for the history
// sidebar's per-item "⋮" menu (ai-agent-history.js) and the sidebar's
// export menu (ai-agent.js) — one dropdown-menu visual style for the
// whole widget rather than a bespoke one per popover.
import { openAgentDropdown, closeAllAgentDropdowns, positionAgentDropdown } from "./ai-agent-dropdown.js";
import { createMentionMenu, getQuickAccessMentionDefinitions } from "./ai-agent-mention-menu.js";
import { createTelegramBotCard } from "../telegram-bot-card/telegram-bot-card.js";
import { getPageActions, createSlashMenu } from "./ai-agent-actions.js";
import { renderCreatorCard, creatorCardModelSummary } from "./ai-agent-creator-tools.js";
import { prunePdfPayloads, toolResultForModel, renderResultCard, resultCardModelSummary } from "./ai-agent-result-cards.js";
import { normalizeSuggestions, refreshEmptyState } from "./ai-agent-suggested-prompts.js";
import { createToolCallCard } from "./components/tool-call-card.js";
import { pickPdfPage } from "./core/pdf-pages.js";
import { collapseOlderAskSummaries } from "./components/ask-summary.js";
import { promptAskUserCard } from "./components/ask-user-card.js";
import { createPluginSuggestionCard } from "./components/code-plugin-view.js";
import { describeSuggestion, isPluginEnabled } from "./core/code-plugins.js";
import { runPythonTool } from "./core/python-tool.js";
import { runMatlabTool } from "./core/matlab-tool.js";
import { runSqlTool } from "./core/sql-tool.js";
import { runRustTool } from "./core/rust-tool.js";
import { runCppTool } from "./core/cpp-tool.js";

// tool name -> [plugin that must be on, runner]
const CODE_TOOLS = { run_python: ["python", runPythonTool], run_matlab: ["matlab", runMatlabTool], run_cpp: ["cpp", runCppTool], run_rust: ["rust", runRustTool], run_sql: ["sql", runSqlTool] };
import { openAttachmentPreview } from "./ai-agent-attachment-preview.js";
import { runTurn, formatUsageLine, ATTACHMENT_TOOLS } from "./core/turn-runner.js";
import { handleBuiltinFileToolCall } from "./core/file-tools.js";
import { handleBuiltinSkillToolCall, warmupSkillsCache, getCachedSkillsSnapshot, formatSkillsIndex } from "./core/skills-store.js";
import { getEnabledMcpToolSchemas, resolveMcpToolCall, getMcpToolPermission, callMcpTool, getMcpToolAccessMode, classifyMcpTool } from "./core/mcp-store.js";
import { resolveActiveTools, describeActivation } from "./core/tool-groups.js";
import { formatPlanText, normalizePlanSteps } from "./core/plan.js";
import { formatLearnerProfile, handleMemoryToolCall, isMemoryEnabled } from "./core/learner-memory.js";
import { buildQuizHistory } from "./core/quiz-history.js";
import { listMistakes } from "../../shared/quiz-mistakes.js";
import { pick } from "./core/ui-strings.js";
import { runSubagent, SUBAGENT_TOOL_NAMES } from "./core/subagent.js";
import { pickImage } from "./core/image-view.js";
import { createSubagentCard } from "./components/subagent-card.js";
import { createImageReadCard } from "./components/image-read-card.js";
import { handleReadOnlyLibraryToolCall } from "./ai-agent-readonly-tools.js";
import { handleCreatorToolCall } from "./ai-agent-creator-tools.js";
import { READONLY_LIBRARY_TOOL_NAMES, CREATOR_TOOL_NAMES } from "./ai-agent-page-tools.js";
import { handleGetAuthoringGuideToolCall } from "./core/tool-registry.js";
import { listChatPdfs } from "./core/file-tools.js";
import { createPlanCard } from "./components/plan-card.js";
import { toPersistedMessages, serializeWireMessage as buildWireMessage } from "./core/chat-messages.js";
import { pruneToolResults } from "./core/stored-results.js";
import { isQuizDataResult, isCreatorInfoResult } from "./core/model-context.js";
import { createHistoryView } from "./core/history-view.js";
import { createThinkingFlow } from "./core/thinking-flow.js";
import { attachmentsFromPersisted, createAttachmentHydrator, needsHydration, refreshAttachment } from "./core/attachment-refs.js";
import { attachmentHydrationResolvers, invalidateAttachmentLookups } from "./ai-agent-library-search.js";
import { createExportHelpers, escapeHtml } from "./core/chat-export.js";
import { createMessageRenderer } from "./core/chat-rendering.js";
import { createChatSettings } from "./core/chat-settings.js";
import { createTypingBrain } from "./core/typing-brain.js";
import { placeActivity } from "./core/activity-row.js";
import { ATTACHMENT_FILE_ICON_SVG, ATTACHMENT_QUIZ_ICON_SVG, ATTACHMENT_COURSE_ICON_SVG, ATTACHMENT_FOLDER_ICON_SVG, ATTACHMENT_LESSON_ICON_SVG, ATTACHMENT_NOTEBOOK_ICON_SVG, ATTACHMENT_YOUTUBE_ICON_SVG, ATTACHMENT_REMOVE_ICON_SVG, expandPlatformAttachment, iconForAttachment, labelForAttachment } from "./core/chat-attachments.js";
import { prependUndoNotes } from "./core/undo.js";
import { createPluginsFlyout } from "./components/composer-plugins-menu.js";
import {
  decorateMessageTokens,
  attachMessageTooltips,
} from "./ai-agent-message-tokens.js";


// Safety cap on how many tool-driven rounds resendLastUserTurn() will
// chain in a single agent turn (see its `agentDepth` param) before giving
// up and surfacing an error instead of continuing to recurse. Guards
// against a model that keeps requesting tools every round — without this,
// that would recurse (and keep hitting the network) indefinitely with no
// way for the user to tell it apart from genuine progress.
const MAX_AGENT_DEPTH = 8;
const CHAT_INPUT_MAX_HEIGHT = 120;

// The activity row's flat icon (before the 3D brain loads, without WebGL, or with reduced motion): the same brain.
const TYPING_BRAIN_ICON_HTML = '<img src="/assets/images/ai-agent.svg" alt="" width="30" height="30" draggable="false">';
const TYPING_STOP_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/></svg>';
const SEND_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
const STOP_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect width="12" height="12" x="6" y="6" rx="2"/></svg>';


/**
 * Reads a File into a bare base64 string (no "data:...;base64," prefix —
 * the backend/provider adapters expect raw base64, see api/ai-agent/chat.js).
 * @param {File} file
 * @returns {Promise<string>}
 */
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const commaIndex = result.indexOf(",");
      resolve(commaIndex === -1 ? result : result.slice(commaIndex + 1));
    };
    reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
    reader.readAsDataURL(file);
  });
}

/**
 * Decoded byte length of a base64 string, without actually decoding it —
 * mirrors api/ai-agent/chat.js's own base64ByteLength() so the client can
 * enforce the same combined-attachment-size budget locally (fast UX
 * feedback) that the server enforces authoritatively. Keep both in sync.
 * @param {string} base64
 * @returns {number}
 */
function base64ByteLength(base64) {
  const padding = (base64.match(/=+$/) || [""])[0].length;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/**
 * @param {object} options
 * @param {string|(() => string)} [options.contextPrompt] - optional context
 *   text prepended as the first outgoing user-role message (e.g. the
 *   create-quiz page's live "here's what's currently on this page" blurb).
 *   Distinct from the system prompt below. Pass a function, not a static
 *   string, whenever the underlying state can change during the panel's
 *   lifetime — resolved fresh on every send (see sendMessage below), same
 *   rationale as contextSummary's function form just below.
 * @param {Array<object>|(() => Array<object>)} [options.contextSummary] -
 *   lightweight per-item summaries (e.g. {title, questionCount, types}) —
 *   ONLY for the home page's specific "list of saved quizzes" rendering
 *   (see the hardcoded amتحانات-المستخدم-الحالية template in sendMessage
 *   below); a page with a single/different-shaped state to describe should
 *   use contextPrompt (a plain string) instead, not force its data into
 *   this array-of-objects shape. Folded into the same one-off context
 *   message as contextPrompt, read fresh before EVERY send — pass a
 *   function here, not a static array, whenever the underlying data can
 *   change during the panel's lifetime (edits, a reset, a tool call
 *   mutating it, or simply time passing since the page loaded). A plain
 *   array is only safe for data that's genuinely fixed for the panel's
 *   whole lifetime. Static-array support is kept for backward
 *   compatibility with existing callers; new callers whose summary can go
 *   stale should pass a function.
 * @param {string} [options.placeholder] - input placeholder text.
 * @param {"home"|"result"} [options.pageKey] - keys per-page system-prompt storage.
 * @param {string} [options.defaultSystemPrompt] - page-specific default system prompt.
 * @param {boolean} [options.enableTools] - whether the chat may call tools (e.g. create_quiz).
 * @param {string[]} [options.toolNames] - which tool names to request from
 *   the backend when enableTools is true (see api/ai-agent/_tools.js /
 *   chat.js's TOOLS_BY_NAME). Omit to get the original default set
 *   (create_quiz, edit_quiz, delete_quiz) — pages offering a different
 *   set (e.g. the create-quiz editor's edit_quiz + reset_quiz_page) must
 *   pass this explicitly.
 * @param {(toolCall: {name: string, input: object}) => (string|Promise<string>)} [options.onToolCall] -
 *   invoked (and awaited) when the assistant calls a tool; the actual
 *   localStorage write happens here, supplied per-page. May be async —
 *   e.g. to show the app's own confirmation dialog (_confirm() in
 *   notifications.js) for a destructive action before proceeding, rather
 *   than a blocking native window.confirm(). Never passed on pages with
 *   enableTools unset, so this branch is unreachable there.
 * @param {string[]} [options.suggestedPrompts] - "quick prompt" chips shown
 *   above the input before the first message is sent; tapping one fills +
 *   sends it immediately.
 * @param {boolean} [options.enableFileUpload] - shows an attach-file button
 *   next to the input. One file at a time (v1) — see AI_HELPER_IMPROVEMENT_PLAN.md
 *   Task 3. Supported today: images, PDF (sent natively to Google/Claude),
 *   and .docx (text-extracted server-side, works with any provider).
 * @param {() => void} [options.onHistoryChanged] - called after a
 *   conversation is saved, so the History tab (if open/rendered already)
 *   can refresh its list without polling.
 * @param {(branch: {messages: Array<object>, createdAt: number}) => void} [options.onBranchConversation] -
 *   called when the user edits-and-resubmits a past user prompt (see the
 *   pen-icon Edit button next to a user message's Copy button below).
 *   Receives the conversation history truncated up to and including the
 *   edited prompt (with its content replaced by the edited text) — the
 *   caller (ai-agent.js) is responsible for actually starting a brand new
 *   chat panel/session from that branch, since this panel intentionally
 *   never mutates its own conversationId/history for an edit: the
 *   original conversation must stay exactly as it was in the user's
 *   history (see the Edit button's own inline comment for the full
 *   rationale).
 * @returns {HTMLElement} the chat panel root element — also carries a
 *   `.loadConversation(conversation)` method (see bottom of this function)
 *   that the History tab calls when the user picks a past conversation.
 */
export function createChatPanel(options = {}) {
  // `let`: panel.updateOptions() refreshes these when the cached panel is reopened by its real page.
  let {
    contextPrompt = "",
    placeholder = "اسأل أي سؤال عن الامتحان...",
    pageKey = "default",
    defaultSystemPrompt = "",
    enableTools = false,
    toolNames = null,
    onToolCall = null,
    contextSummary = null,
    suggestedPrompts = [],
    enableFileUpload = false,
    onHistoryChanged = null,
    onBranchConversation = null,
  } = options;

  // Identifies this conversation in IndexedDB across its whole lifetime —
  // generated once per panel instance (i.e. once per "new chat"), reused
  // for every save so saveConversation() overwrites the same record rather
  // than creating a new one per turn. Reassigned wholesale by
  // loadConversation() below when the user opens a past conversation.
  let conversationId = crypto.randomUUID();
  let conversationCreatedAt = Date.now();

  const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024; // per-file ceiling; keep in sync with api/ai-agent/chat.js
  const MAX_TOTAL_FILE_ATTACHMENT_BYTES = 3 * 1024 * 1024; // combined ceiling across all FILE attachments on one message; keep in sync with api/ai-agent/chat.js's MAX_TOTAL_ATTACHMENT_BYTES
  const ACCEPTED_ATTACHMENT_TYPES =
    "image/jpeg,image/png,image/gif,image/webp,application/pdf,.docx," +
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document," +
    // Text and code: the backend accepts any file whose content is text.
    "text/*,application/json,application/xml,application/javascript,.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.toml,.ini,.log,.sql," +
    ".m,.mlx,.py,.js,.mjs,.cjs,.jsx,.ts,.tsx,.html,.css,.scss,.java,.kt,.c,.h,.cpp,.hpp,.cs,.go,.rs,.rb,.php,.swift,.sh,.bat,.ps1,.r,.lua,.dart,.vue,.svelte,.ipynb";
  // v2: the backend (api/ai-agent/chat.js's MAX_ATTACHMENTS_PER_MESSAGE) now
  // allows up to 10 files per message, gated by a COMBINED size budget
  // rather than an equal per-file split — one attachment can be 4MB and
  // another 50KB, as long as the total (MAX_TOTAL_FILE_ATTACHMENT_BYTES)
  // fits. This same count cap covers a mix of FILE attachments (real
  // uploads) and PLATFORM-ITEM attachments (quiz/course/folder references,
  // which cost the backend a text-context expansion, not a binary upload,
  // so they aren't bound by the byte budget — only by this count).
  const MAX_PENDING_ATTACHMENTS = 10;

  /**
   * PHASE 2a attachment-model refactor: was a single `pendingAttachment`
   * object; now an array so a FILE attachment (existing: user-picked/
   * dropped, base64-encoded — shape: {kind:"file", mimeType, base64, name})
   * and PLATFORM-ITEM attachments (new: a reference to a quiz/course/folder
   * already on the platform/local storage, NOT re-uploaded — shape:
   * {kind:"quiz"|"course"|"folder", id, title, source:"platform"|"local"})
   * can coexist. Phase 2's entry points (openAIAgentWithAttachment, see
   * ai-agent-attach-launcher.js) push platform-item attachments in here;
   * the `/`/`@` menu does the same for multi-attach. Can hold up to
   * MAX_PENDING_ATTACHMENTS entries total (files + platform items
   * combined) — FILE entries are additionally gated by
   * MAX_TOTAL_FILE_ATTACHMENT_BYTES (see handlePickedFile), platform-item
   * entries aren't subject to any byte budget since they never carry
   * binary data.
   * @type {Array<{kind: "file", mimeType: string, base64: string, name: string} | {kind: "quiz"|"lesson"|"course"|"folder"|"youtube", itemType?: string, id: string, title: string, source: "platform"|"local"}>}
   */
  let pendingAttachments = [];

  /** @type {Array<{role: "user"|"assistant", content: string}>} */
  const history = [];
  void warmupSkillsCache();
  // Restores the attachments of a reopened chat (references -> real items); see core/attachment-refs.js.
  const attachmentHydrator = createAttachmentHydrator(attachmentHydrationResolvers);
  // The ONE thinking block of the turn being answered (every agent step writes into it). A new user message, or
  // opening / starting / branching a conversation, starts a new turn; a retry of a failed reply keeps the block.
  // (core/thinking-flow.js: also ticks the live label once a second and stops when the step finishes.)
  const thinkingFlow = createThinkingFlow({
    appendThinkingBlock: (...args) => appendThinkingBlock(...args),
    updateThinkingBlock: (...args) => updateThinkingBlock(...args),
  });
  const startNewTurnThinking = () => thinkingFlow.newTurn();

  /** @type {AbortController | null} */
  let currentAbortController = null;
  let activeTurnSeq = 0;
  // Phase 3: `turnPending` is saved with the chat so a turn cut off by a refresh can offer Resume.
  let turnPending = false;
  let releaseTurnLock = null;
  let compaction = null;
  let pageUnloading = false;
  // A refresh aborts the in-flight request: that must not be saved as "finished".
  globalThis.addEventListener?.("pagehide", () => { pageUnloading = true; });
  globalThis.addEventListener?.("beforeunload", () => { pageUnloading = true; });
  globalThis.addEventListener?.("pageshow", () => { pageUnloading = false; });
  async function persistConversation() {
    await saveConversation({
      id: conversationId,
      pageKey,
      title: deriveConversationTitle(history),
      createdAt: conversationCreatedAt,
      updatedAt: Date.now(),
      messages: prunePdfPayloads(pruneToolResults(toPersistedMessages(history))),
      pending: turnPending,
      compaction,
    });
    if (typeof onHistoryChanged === "function") onHistoryChanged();
  }
  function endPendingTurn() {
    releaseTurnLock?.();
    releaseTurnLock = null;
    if (!turnPending || pageUnloading) return;
    turnPending = false;
    void persistConversation().catch((err) => console.warn("[ai-agent-chat] failed to save conversation:", err));
  }
  function resumeInterrupted() {
    if (isGenerating || !history.length) return;
    if (repairInterrupted(history) === "retry") retryLastTurn();
    else resendLastUserTurn({ isRetry: true });
  }
  function showResumeBanner(onResume, id) {
    messagesEl.appendChild(createResumeBanner({
      onResume,
      onDismiss: () => { void setPending(id, false).catch(() => {}); },
    }));
  }
  let isGenerating = false;
  // Notifies listeners (the AI window's minimized "working" indicator) whenever
  // a generation starts/ends. Listeners live on the panel: panel.onGeneratingChange(fn).
  const generatingListeners = new Set();
  function setGenerating(value) {
    if (isGenerating === value) return;
    isGenerating = value;
    if (value) {
      sendBtn.innerHTML = STOP_ICON_SVG;
      sendBtn.classList.add("is-generating");
      sendBtn.classList.remove("is-idle");
      sendBtn.setAttribute("aria-label", "إيقاف");
      sendBtn.title = "إيقاف";
      sendBtn.disabled = false;
    } else {
      sendBtn.innerHTML = SEND_ICON_SVG;
      sendBtn.classList.remove("is-generating");
      sendBtn.setAttribute("aria-label", "إرسال");
      sendBtn.title = "إرسال";
      updateSendBtnVisibility();
    }
    generatingListeners.forEach((fn) => { try { fn(value); } catch { /* listener error */ } });
  }
  let sessionExecutedTools = new Set();
  // Labels of changes the user reverted with a card's «تراجع» button; attached to the
  // next user message so the model doesn't assume they still exist.
  const pendingUndoNotes = [];
  let toolRetryUsed = false;
  let attachmentToolHandler = null;

  const panel = document.createElement("div");
  panel.className = "ai-agent-panel ai-agent-chat-panel";

  // Rich Markdown input (Tiptap, see ../../shared/rich-input/). `textarea` below is its
  // <textarea>-compatible adapter, so the dictation / @mention / slash-menu
  // code keeps working unchanged. Send/mic/more buttons are moved into its
  // bottom bar when the input row is assembled.
  const rich = createRichInput({
    placeholder,
    hint: "",
    maxHeight: 240,
    getCommands: () => getPageActions(pageKey, options.actions),
    getMentions: getQuickAccessMentionDefinitions,
  });

  // Desktop-only model selector (Task 4: "Include the Model Selector
  // setting on desktops on the chat tab"). Hidden entirely on mobile via
  // CSS (see .ai-agent-chat-model-bar's display:none below >=901px in
  // ai-agent.css) — the Settings tab remains the only place to change the
  // model there, same as before this feature existed. Reads/writes the
  // exact same storage as the Settings tab's own model select (see
  // ai-agent-settings.js), so a change made from either place is
  // reflected in both without extra plumbing between them.
  // Model choice now lives in the rich input's bottom bar (same logic as the
  // old <select>): reads/writes the same storage as Settings, and is only
  // unlocked when the request will actually use the choice (own API key),
  // otherwise it stays visible-but-disabled with an explanatory tooltip.
  const { refreshModelBarOptions } = createChatSettings({ rich, options, appendError, onModelChange: () => retryWithNewModel() });
  panel.modelBarEl = null;

  const messagesEl = document.createElement("div");
  messagesEl.className = "ai-agent-chat-messages";
  panel.appendChild(messagesEl);
  attachMessageTooltips(messagesEl);

  const { extractQuizTitle, sanitizeToolOutput, getExportMessages, getTranscript, getHtmlExport, getJsonExport } = createExportHelpers({
    getHistory: () => history,
    creatorCardModelSummary,
    resultCardModelSummary,
  });

  function downloadExport(blob, extension) {
    const anchor = document.createElement("a");
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = `ai-chat-${new Date().toISOString().slice(0, 10)}.${extension}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  function printConversation() {
    const printWindow = window.open("", "_blank", "width=900,height=700");
    if (!printWindow) throw new Error("Print window was blocked");
    const body = getExportMessages()
      .map((message) => `<article><header>${escapeHtml(message.type === "tool-result" ? "النظام" : message.role === "user" ? "أنت" : "الباشــمبصمج")}</header><div class="message-content">${renderMarkdown(message.content)}</div></article>`)
      .join("");
    const printCss = `${MARKDOWN_CSS}\n@page{size:auto;margin:16mm 14mm}*{box-sizing:border-box}body{margin:0;background:#fff;color:#172033;font-family:Tahoma,"Segoe UI",sans-serif;direction:rtl;line-height:1.8}.print-header{border-bottom:2px solid #2563eb;margin-bottom:24px;padding-bottom:12px}.print-header h1{margin:0;color:#172033;font-size:22px}.print-header p{margin:3px 0 0;color:#64748b;font-size:12px}article{break-inside:avoid;border-bottom:1px solid #dbe2ea;padding:14px 0}article:last-child{border-bottom:0}article header{margin-bottom:5px;color:#2563eb;font-size:14px;font-weight:700}.message-content{overflow-wrap:anywhere}.message-content p:first-child{margin-top:0}.message-content p:last-child{margin-bottom:0}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}`;
    let hasPrinted = false;
    const printOnce = () => {
      if (hasPrinted || printWindow.closed) return;
      hasPrinted = true;
      printWindow.focus();
      printWindow.print();
      printWindow.addEventListener("afterprint", () => printWindow.close(), { once: true });
    };
    printWindow.document.open();
    printWindow.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>محادثة الباشــمبصمج</title><style>${printCss}</style></head><body><div class="print-header"><h1>محادثة الباشــمبصمج</h1><p>${new Date().toLocaleDateString("ar-EG")}</p></div>${body}</body></html>`);
    printWindow.document.close();
    printWindow.addEventListener("load", () => {
      printOnce();
    }, { once: true });
    setTimeout(() => {
      printOnce();
    }, 400);
  }

  /** Exports only the user-visible conversation, with tool payloads sanitized. */
  async function exportConversation(format = "copy") {
    if (!history.length) return false;
    const exportOptions = { includeThinking: getExportThinking() };
    const transcript = getTranscript(exportOptions);
    try {
      if (format === "json") {
        downloadExport(new Blob([getJsonExport(exportOptions)], { type: "application/json" }), "json");
      } else if (format === "md") {
        downloadExport(new Blob([transcript], { type: "text/markdown;charset=utf-8" }), "md");
      } else if (format === "html") {
        downloadExport(new Blob([getHtmlExport(exportOptions)], { type: "text/html;charset=utf-8" }), "html");
      } else if (format === "pdf") {
        printConversation();
      } else {
        try {
          const copyFormat = format === "copy-json" ? getJsonExport(exportOptions) : format === "copy-html" ? getHtmlExport(exportOptions) : transcript;
          await navigator.clipboard.writeText(copyFormat);
        } catch (clipboardError) {
          console.error("[ai-agent-chat] clipboard write failed:", clipboardError);
          return false;
        }
      }
      return true;
    } catch (err) {
      console.error(`[ai-agent-chat] ${format} export failed:`, err);
      return false;
    }
  }
  panel.exportConversation = exportConversation;

  // Suggestion chips — only meaningful before the conversation starts.
  // renderSuggestions() (re)builds them; called once up front here, and
  // again from startNewConversation() so a fresh chat gets its chips back
  // — they were previously only ever built once per panel instance and
  // permanently removed on first send, so pressing "new chat" left the
  // fresh conversation without any, unlike actually reopening the AI
  // Helper. removeSuggestions() is what runs on first send (and at the
  // top of loadConversation) to clear them for an in-progress/loaded
  // conversation.
  let suggestionsEl = null;

  function removeSuggestions() {
    if (suggestionsEl) {
      suggestionsEl.remove();
      suggestionsEl = null;
    }
  }

  function renderSuggestions() {
    removeSuggestions();
    const groups = normalizeSuggestions(suggestedPrompts);
    if (!groups.length) return;

    suggestionsEl = document.createElement("div");
    suggestionsEl.className = "ai-agent-suggestions";
    const list = document.createElement("div");
    list.className = "ai-agent-suggestion-list";
    const showGroup = (group) => {
      list.replaceChildren();
      group.prompts.forEach((prompt) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ai-agent-suggestion-chip";
        chip.textContent = prompt;
        chip.addEventListener("click", () => {
          if (sendBtn.disabled) return;
          textarea.value = prompt;
          sendMessage();
        });
        list.appendChild(chip);
      });
    };
    const labeled = groups.filter((g) => g.label);
    if (groups.length > 1 && labeled.length === groups.length) {
      // Tabs: one per capability; the chips below belong to the selected tab.
      const tabs = document.createElement("div");
      tabs.className = "ai-agent-suggestion-tabs";
      tabs.setAttribute("role", "tablist");
      const select = (index) => {
        [...tabs.children].forEach((t, i) => {
          t.classList.toggle("is-active", i === index);
          t.setAttribute("aria-selected", i === index ? "true" : "false");
        });
        showGroup(groups[index]);
      };
      groups.forEach((group, i) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "ai-agent-suggestion-tab";
        tab.setAttribute("role", "tab");
        tab.textContent = group.label;
        tab.addEventListener("click", () => select(i));
        tabs.appendChild(tab);
      });
      suggestionsEl.append(tabs, list);
      select(0);
    } else {
      showGroup({ prompts: groups.flatMap((g) => g.prompts) }); // flat list: plain chips
      suggestionsEl.appendChild(list);
    }
    // Insert suggestions at the end of messagesEl so they scroll naturally
    // with the chat messages and never collide with the floating input row.
    messagesEl.appendChild(suggestionsEl);
  }

  // Attachment icon and context helpers live in core/chat-attachments.js.

  /**
   * Shows a preview of one attachment (image, platform item or plain file) when its tile or
   * chip is clicked. It opens INSIDE the agent window as a layer over the chat area, never
   * over the whole page — see ai-agent-attachment-preview.js. The name is kept because
   * core/chat-rendering.js receives it as a callback.
   * @param {object} att - a pendingAttachments entry OR a persisted/in-history attachments[]
   *   entry; both share the same {kind, title|name, summary?, payload?, mimeType?, base64?} shape.
   */
  function openAttachmentPreviewModal(att, card = null) {
    // An attachment restored from a saved chat may still be a stub (the item is being looked up, or its
    // lesson / notebook / quiz body loads on demand): finish that first, then open it with what we have.
    if (!att || (!needsHydration(att) && !att.needsContent)) {
      openAttachmentPreview(panel, att);
      return;
    }
    // Open the preview right away with a loading skeleton (att.previewLoading); it draws itself when the item is ready.
    card?.setAttribute("aria-busy", "true");
    const loading = attachmentHydrator.ensureContent(att).catch(() => {}).finally(() => {
      card?.removeAttribute("aria-busy");
      delete att.previewLoading;
      syncAttachmentCard(att);
    });
    att.previewLoading = loading;
    openAttachmentPreview(panel, att);
  }

  /** "Refresh" in the preview of a restored folder/course (see core/attachment-refs.js::refreshAttachment). */
  panel.refreshAttachment = async (att) => {
    const result = await refreshAttachment(att, attachmentHydrator);
    syncAttachmentCard(att);
    return result;
  };

  /**
   * Builds one square tile (~64-72px, per Phase 3b) for a single pending
   * attachment — an image file gets a real thumbnail (base64 data URL,
   * already in memory from handlePickedFile), everything else gets an
   * icon matching its kind (see iconForAttachment). Shared by
   * renderAttachmentChips below.
   * @param {object} att - one entry from pendingAttachments
   * @param {number} index - its index, so the remove button can splice
   *   the exact right entry back out (attachments have no stable id of
   *   their own — index is stable for the tile's lifetime since
   *   pendingAttachments is only ever mutated by a full re-render here).
   */
  function buildAttachmentTile(att, index) {
    const tile = document.createElement("div");
    tile.className = `ai-agent-attachment-tile ai-agent-attachment-tile--${att.kind}`;
    tile.title = labelForAttachment(att) || "";
    tile.setAttribute("role", "button");
    tile.setAttribute("tabindex", "0");
    tile.addEventListener("click", () => openAttachmentPreviewModal(att));
    tile.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openAttachmentPreviewModal(att);
      }
    });

    const preview = document.createElement("div");
    preview.className = "ai-agent-attachment-tile-preview";
    if (att.kind === "file" && att.mimeType && att.mimeType.startsWith("image/") && att.base64) {
      const img = document.createElement("img");
      img.className = "ai-agent-attachment-tile-thumb";
      img.src = `data:${att.mimeType};base64,${att.base64}`;
      img.alt = "";
      preview.appendChild(img);
    } else {
      preview.innerHTML = iconForAttachment(att);
    }
    tile.appendChild(preview);

    const nameSpan = document.createElement("span");
    nameSpan.className = "ai-agent-attachment-tile-name";
    nameSpan.textContent = labelForAttachment(att) || "";
    tile.appendChild(nameSpan);
    if (att.mcpServer) {
      const badge = document.createElement("span");
      badge.className = "ai-agent-attachment-tile-server";
      badge.textContent = att.mcpServer;
      tile.appendChild(badge);
      tile.title = `${att.mcpServer} · ${tile.title}`;
    }

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "ai-agent-attachment-tile-remove";
    removeBtn.setAttribute("aria-label", "إزالة المرفق");
    removeBtn.innerHTML = ATTACHMENT_REMOVE_ICON_SVG;
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      pendingAttachments.splice(index, 1);
      renderAttachmentChips();
    });
    tile.appendChild(removeBtn);

    return tile;
  }

  // PHASE 3b: attachment tiles now render INSIDE the bordered input
  // container itself (a row above the textarea line), not as a sibling
  // element sitting above the whole input row — was
  // `panel.insertBefore(attachmentChipEl, inputRow)`; now appended into
  // `attachmentTilesRow`, which itself lives inside `inputRow` (see
  // inputRow assembly below). Built lazily/emptied-and-rebuilt on every
  // call, same as the old single-chip version, just N tiles instead of 0-1.
  let attachmentTilesRow = null;
  function renderAttachmentChips() {
    if (attachmentTilesRow) {
      attachmentTilesRow.remove();
      attachmentTilesRow = null;
    }
    if (!pendingAttachments.length) {
      // Clearing the last attachment can drop the last reason Send was
      // visible (an attachment alone, with no typed text, is still
      // something to send — see updateSendBtnVisibility's own
      // pendingAttachments check) — re-sync so removing it can hide Send
      // again when the text field is also empty.
      if (typeof updateSendBtnVisibility === "function") updateSendBtnVisibility();
      return;
    }

    attachmentTilesRow = document.createElement("div");
    attachmentTilesRow.className = "ai-agent-attachment-tiles-row";
    pendingAttachments.forEach((att, i) => {
      attachmentTilesRow.appendChild(buildAttachmentTile(att, i));
    });
    // inputRow exists by the time this can ever actually be called with a
    // non-empty pendingAttachments (nothing populates it before the input
    // row is built), so insert as its first child — above the
    // textarea/button line, per Phase 3b.
    inputRow.insertBefore(attachmentTilesRow, inputRow.firstChild);
    if (typeof updateSendBtnVisibility === "function") updateSendBtnVisibility();
  }

  const inputRow = document.createElement("div");
  inputRow.className = "ai-agent-chat-input-row";

  let fileInput = null;
  // PHASE 3c: the standalone paperclip button is gone — replaced by
  // moreBtn's popover menu below (see "more" menu section), whose first
  // item triggers the exact same fileInput.click() this used to do
  // directly. attachBtn itself no longer exists as an element; fileInput
  // still does, since something has to host the native file picker.
  let moreBtn = null;

  /**
   * Shared by the "more" menu's "إرفاق ملف" item, drag-and-drop, and
   * clipboard paste — validates and reads a single File into a
   * `kind:"file"` pendingAttachments entry, APPENDING it alongside any
   * existing file/platform attachments rather than replacing them. The
   * backend now allows up to MAX_PENDING_ATTACHMENTS files per message
   * (see MAX_ATTACHMENTS_PER_MESSAGE in api/ai-agent/chat.js), gated by a
   * COMBINED size budget rather than an equal per-file split — so this
   * checks the running total of every FILE attachment's decoded size
   * against MAX_TOTAL_FILE_ATTACHMENT_BYTES, not just this file's own size
   * against MAX_ATTACHMENT_BYTES. A file that would push the total over
   * budget is rejected with a message naming how much room is actually
   * left, since "over budget" isn't the same failure as "this one file is
   * too big" and the two need different, specific guidance.
   * @param {File} file
   */
  async function handlePickedFile(file) {
    if (!file) return;

    if (pendingAttachments.filter((a) => a.kind === "file").length >= MAX_PENDING_ATTACHMENTS) {
      appendError(`تم الوصول للحد الأقصى (${MAX_PENDING_ATTACHMENTS} مرفقات). أزل مرفقًا قبل إضافة آخر.`);
      return;
    }

    if (file.size > MAX_ATTACHMENT_BYTES) {
      appendError("حجم الملف كبير جدًا (الحد الأقصى 4 ميجابايت لكل ملف).");
      return;
    }

    const currentFileBytes = pendingAttachments
      .filter((a) => a.kind === "file" && a.base64)
      .reduce((sum, a) => sum + base64ByteLength(a.base64), 0);
    if (currentFileBytes + file.size > MAX_TOTAL_FILE_ATTACHMENT_BYTES) {
      const remainingMb = Math.max(0, (MAX_TOTAL_FILE_ATTACHMENT_BYTES - currentFileBytes) / (1024 * 1024));
      appendError(`الحجم الإجمالي للملفات سيتجاوز الحد الأقصى (متبقٍ ~${remainingMb.toFixed(1)} ميجابايت من إجمالي ${(MAX_TOTAL_FILE_ATTACHMENT_BYTES / (1024 * 1024)).toFixed(1)} ميجابايت). أزل مرفقًا أو اختر ملفًا أصغر.`);
      return;
    }

    try {
      const base64 = await fileToBase64(file);
      pendingAttachments.push({
        kind: "file",
        mimeType: file.type || "application/octet-stream",
        base64,
        name: file.name,
      });
      renderAttachmentChips();
    } catch (err) {
      console.error("[ai-agent-chat] failed to read file:", err);
      appendError("تعذرت قراءة الملف. حاول مرة أخرى.");
    }
  }

  if (enableFileUpload) {
    fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ACCEPTED_ATTACHMENT_TYPES;
    fileInput.multiple = true;
    fileInput.hidden = true;

    // PHASE 3c: "more" menu — a generic {icon,label,onClick} popover so
    // future AI Agent features can add entries here without rebuilding it
    // (per the plan's own stated reason for the redesign). Today it has
    // exactly one item ("إرفاق ملف"), wired to the same fileInput.click()
    // the old standalone paperclip button used — moved, not reimplemented.
    // Styled with this widget's own small-anchored-popover chrome (see
    // ai-agent-dropdown.js's openAgentDropdown and its
    // .ai-agent-dropdown-menu/.ai-agent-dropdown-item classes in
    // ai-agent.css) rather than inventing a second dropdown visual style
    // for this menu specifically.
    moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "ai-agent-more-btn";
    moreBtn.setAttribute("aria-label", "المزيد من الخيارات");
    moreBtn.title = "المزيد";
    moreBtn.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';

    const invokeFromMenu = (command) => {
      closeAllAgentDropdowns();
      const rest = textarea.value.replace(/^\/[\w-]+\s*/, "");
      textarea.value = `/${command} ${rest}`;
      inputHighlighter.refresh();
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      updateSendBtnVisibility();
    };
    const manageFromMenu = (target) => {
      closeAllAgentDropdowns();
      window.dispatchEvent(new CustomEvent("ai-agent:open-plugins", { detail: { ...target, anchor: moreBtn } }));
    };

    const openMemorySettings = () => {
      window.dispatchEvent(new CustomEvent("ai-agent:open-settings", {
        detail: {
          section: "memory",
          anchor: moreBtn,
          pageKey,
          defaultSystemPrompt,
          onChange: () => panel.refreshAvailability?.(),
        },
      }));
    };

    const moreMenuItems = [
      {
        icon: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>',
        label: "إرفاق ملف",
        onClick: () => fileInput.click(),
      },
      {
        // Surfaces the `@` mention menu from inside "more" too — so a
        // user who never notices the `@` shortcut still has a
        // discoverable way to attach one of their own quizzes/folders or
        // platform content (see ai-agent-mention-menu.js's own header
        // comment for the full rationale). Opens the exact same
        // mentionMenu the textarea's own `@` keystroke uses, just anchored
        // to the textarea's current caret position (end of the field,
        // since there's no "typed `@`" position to anchor to from a menu
        // click) instead of a freshly-typed trigger character.
        icon: ATTACHMENT_QUIZ_ICON_SVG,
        label: "إرفاق امتحان أو مجلد",
        onClick: () => {
          textarea.focus();
          // Inserts a literal `@` at the caret rather than opening the
          // menu "bare" — keeps one single invariant true everywhere else
          // in this feature (mentionMenu.open()'s own convention assumes
          // it's given the index of an actual `@` character that exists
          // in textarea.value) instead of adding a second no-real-
          // character code path the module would also need to special-case.
          const caret = textarea.selectionStart;
          const before = textarea.value.slice(0, caret);
          const after = textarea.value.slice(caret);
          const needsSpace = before.length > 0 && !/\s$/.test(before);
          const insert = (needsSpace ? " " : "") + "@";
          textarea.value = before + insert + after;
          inputHighlighter.refresh();
          const newCaret = before.length + insert.length;
          textarea.setSelectionRange(newCaret, newCaret);
          updateSendBtnVisibility();
          mentionMenu.open(newCaret - 1);
        },
      },
      {
        icon: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h10"/><path d="M4 18h7"/><path d="m17 16 3 3 3-3"/></svg>',
        label: "الأوامر المتاحة",
        onClick: () => {
          textarea.focus();
          if (!textarea.value.startsWith("/")) {
            textarea.value = `/${textarea.value}`;
            inputHighlighter.refresh();
          }
          textarea.setSelectionRange(1, 1);
          resizeChatInput();
          updateSendBtnVisibility();
          slashMenu.open(0);
        },
      },
    ];

    moreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openAgentDropdown(moreBtn, (menu) => {
        menu.classList.add("ai-agent-dropdown-menu--more"); // no motion in this menu (ai-agent.css)
        let pluginsFlyout = null;
        let flyoutTimer = 0;

        const closeFlyout = () => {
          clearTimeout(flyoutTimer);
          pluginsFlyout?.destroy();
          pluginsFlyout = null;
          menu.querySelector(".ai-agent-dropdown-item--submenu")?.classList.remove("is-open");
        };
        const scheduleCloseFlyout = () => {
          clearTimeout(flyoutTimer);
          flyoutTimer = setTimeout(closeFlyout, 180);
        };
        const observer = new MutationObserver(() => {
          if (!document.body.contains(menu)) {
            closeFlyout();
            observer.disconnect();
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });

        const openFlyout = (anchorItem, { focusSearch = false } = {}) => {
          clearTimeout(flyoutTimer);
          if (pluginsFlyout) return;
          anchorItem.classList.add("is-open");
          pluginsFlyout = createPluginsFlyout(anchorItem, {
            pageTools: enableTools ? (toolNames || []).filter((n) => isMemoryEnabled() || (n !== "save_memory" && n !== "delete_memory")) : [],
            focusSearch,
            onInvoke: (cmd) => { closeFlyout(); invokeFromMenu(cmd); },
            onManage: (target) => { closeFlyout(); manageFromMenu(target); },
            onAttachResource: (attachment) => {
              if (pendingAttachments.length >= MAX_PENDING_ATTACHMENTS) throw new Error("Attachment limit reached.");
              const bytes = [...pendingAttachments, attachment].reduce((sum, a) => sum + (a.base64 ? base64ByteLength(a.base64) : 0), 0);
              if (bytes > MAX_TOTAL_FILE_ATTACHMENT_BYTES) {
                appendError(pick({ ar: "الملف أكبر من الحد المسموح للمرفقات.", en: "The file is over the attachment size limit." }));
                throw new Error("Too large.");
              }
              pendingAttachments.push(attachment);
              renderAttachmentChips();
              closeAllAgentDropdowns();
            },
          });
          pluginsFlyout.el.addEventListener("pointerenter", () => clearTimeout(flyoutTimer));
          pluginsFlyout.el.addEventListener("pointerleave", (evt) => {
            if (pluginsFlyout?.contains(evt.relatedTarget)) return;
            if (evt.relatedTarget?.closest?.(".ai-agent-flyout")) return;
            scheduleCloseFlyout();
          });
        };

        moreMenuItems.forEach(({ icon, label, onClick }) => {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "ai-agent-dropdown-item";
          item.innerHTML = `${icon}<span>${label}</span>`;
          item.addEventListener("pointerenter", scheduleCloseFlyout);
          item.addEventListener("click", (evt) => {
            evt.stopPropagation();
            closeAllAgentDropdowns();
            onClick();
          });
          menu.appendChild(item);
        });

        const sep = document.createElement("div");
        sep.className = "ai-plug-divider";
        sep.setAttribute("role", "separator");
        menu.appendChild(sep);

        const pluginsItem = document.createElement("button");
        pluginsItem.type = "button";
        pluginsItem.className = "ai-agent-dropdown-item ai-agent-dropdown-item--submenu";
        pluginsItem.innerHTML =
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>' +
          '<span>إضافات</span>' +
          '<svg class="ai-agent-dropdown-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';
        pluginsItem.addEventListener("pointerenter", () => openFlyout(pluginsItem));
        pluginsItem.addEventListener("pointerleave", (evt) => {
          if (pluginsFlyout?.contains(evt.relatedTarget)) return;
          scheduleCloseFlyout();
        });
        pluginsItem.addEventListener("click", (evt) => {
          evt.stopPropagation();
          if (pluginsFlyout) closeFlyout();
          else openFlyout(pluginsItem, { focusSearch: true });
        });
        menu.appendChild(pluginsItem);

        const memoryItem = document.createElement("button");
        memoryItem.type = "button";
        memoryItem.className = "ai-agent-dropdown-item ai-agent-dropdown-item--memory";
        memoryItem.innerHTML =
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21 12 16l-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>' +
          '<span>الذاكرة</span>';
        memoryItem.addEventListener("pointerenter", scheduleCloseFlyout);
        memoryItem.addEventListener("click", (evt) => {
          evt.stopPropagation();
          closeAllAgentDropdowns();
          openMemorySettings();
        });
        menu.appendChild(memoryItem);
      });
    });

    fileInput.addEventListener("change", async () => {
      // Multiple files can be picked at once now (fileInput.multiple), but
      // each still goes through handlePickedFile() one at a time, in
      // order, so the count/total-size checks inside it see an accurate
      // running total and can reject a later file in the batch without
      // having already accepted an earlier one it shouldn't have.
      const files = Array.from(fileInput.files || []);
      fileInput.value = ""; // allow re-picking the same file(s) later
      for (const file of files) {
        await handlePickedFile(file);
      }
    });

    // Drag-and-drop onto the whole panel — mirrors the drag-active-class
    // pattern used by wireJsonFileDropZone() in quiz-file-import.js, but
    // generalized to any file type (server already validates/rejects
    // unsupported ones) and routed through the same handlePickedFile()
    // the file-input change handler above uses, so both paths behave
    // identically (size check, base64 read, attachment chip).
    const isFileDrag = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");

    panel.addEventListener("dragenter", (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      panel.classList.add("ai-agent-drag-over");
    });

    panel.addEventListener("dragover", (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      panel.classList.add("ai-agent-drag-over");
    });

    panel.addEventListener("dragleave", (e) => {
      // Only clear when leaving the panel itself, not entering a child.
      if (e.relatedTarget && panel.contains(e.relatedTarget)) return;
      panel.classList.remove("ai-agent-drag-over");
    });

    panel.addEventListener("drop", async (e) => {
      panel.classList.remove("ai-agent-drag-over");
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      // Multiple dropped files are all attempted, in order, through the
      // same one-at-a-time handlePickedFile() the file-input change
      // handler uses — see that handler's comment on why order matters
      // for the running-total check.
      const files = Array.from(e.dataTransfer?.files || []);
      for (const file of files) {
        await handlePickedFile(file);
      }
    });
  }

  const textarea = rich.textarea;

  /**
   * Image paste support: catches images pasted from clipboard (e.g. screenshots,
   * clipboard copied files, snipping tool) directly into the textarea or panel,
   * and attaches them immediately as pending attachments.
   */
  async function handleImagePaste(e) {
    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    let targetFile = null;

    if (clipboardData.items) {
      for (const item of Array.from(clipboardData.items)) {
        if (item.type && item.type.startsWith("image/")) {
          targetFile = item.getAsFile();
          if (targetFile) break;
        }
      }
    }

    if (!targetFile && clipboardData.files) {
      targetFile = Array.from(clipboardData.files).find((f) => f.type && f.type.startsWith("image/")) || null;
    }

    if (targetFile) {
      const plainText = clipboardData.getData("text/plain");
      if (!plainText || !plainText.trim()) {
        e.preventDefault();
      }

      let fileToAttach = targetFile;
      if (!fileToAttach.name || fileToAttach.name === "image.png") {
        const ext = fileToAttach.type?.split("/")[1] || "png";
        const dateStr = new Date().toISOString().replace(/[:.]/g, "-").slice(11, 19);
        try {
          fileToAttach = new File([targetFile], `صورة-ملصقة-${dateStr}.${ext}`, { type: targetFile.type });
        } catch {
          // fallback to original targetFile
        }
      }
      await handlePickedFile(fileToAttach);
      updateSendBtnVisibility();
    }
  }

  textarea.addEventListener("paste", handleImagePaste);
  panel.addEventListener("paste", (e) => {
    if (!textarea.contains(e.target)) handleImagePaste(e);
  });

  // The rich input grows/scrolls on its own; kept as a no-op for existing call sites.
  function resizeChatInput() { }

  // Voice dictation (mic button, live volume wave, Firefox note, network retry)
  // is the shared implementation in shared/rich-input/dictation.js — the quiz and
  // lesson essay fields use the very same one. Here we only react to its state:
  // while dictating, the rest of the input row steps aside (see below).
  const dictation = createDictation({
    getText: () => textarea.value,
    // Live transcription goes straight into the chat input, no separate preview.
    setText: (value) => {
      textarea.value = value;
      inputHighlighter.refresh();
      resizeChatInput();
    },
    focus: () => textarea.focus(),
    onError: (message) => appendError(message),
    onActiveChange: (dictating) => {
      if (moreBtn) moreBtn.hidden = dictating;
      if (suggestionsEl) suggestionsEl.hidden = dictating;
      textarea.classList.toggle("ai-agent-chat-input--dictating", dictating);
      inputRow.classList.toggle("ai-agent-chat-input-row--dictating", dictating);
      // Send stays visible while dictating; the normal empty-input rule applies
      // again the moment dictation ends (no later `input` event may ever fire).
      if (typeof updateSendBtnVisibility === "function") updateSendBtnVisibility();
    },
  });
  const micBtn = dictation.micBtn;
  const dictationWaveEl = dictation.waveEl;
  // Informational Firefox accuracy note, shown once above the input row.
  const firefoxWarningEl = dictation.firefoxWarningEl;

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "ai-agent-send-btn";
  sendBtn.setAttribute("aria-label", "إرسال");
  sendBtn.title = "إرسال";
  sendBtn.innerHTML = SEND_ICON_SVG;

  // Assemble the input row now that every optional piece (more button,
  // mic/cancel button, dictation wave) has been conditionally built
  // above. PHASE 3b: inputRow is now a flex-column of [tiles?, controls]
  // (see .ai-agent-chat-input-row/.ai-agent-chat-input-controls in the
  // CSS) — attachmentTilesRow (built lazily by renderAttachmentChips)
  // inserts itself as inputRow's own first child whenever there's at
  // least one pending attachment; inputControls always holds the
  // horizontal control line below it. DOM order within inputControls:
  // more, mic/cancel, wave, textarea, send — send is deliberately the
  // LAST child so it's the far-right control in this RTL row (first
  // child sits visually on the right in RTL flex; see
  // .ai-agent-chat-input-row's own comment in the CSS), matching "Send
  // Button Position: move the remaining send-btn to the far-right end"
  // from the original request. REDESIGN: the wave sits right next to
  // mic/cancel (same fixed-size slot, swapped 1-for-1 via `hidden` — see
  // setDictationUiState) rather than in the textarea's flex slot, so the
  // textarea itself is never hidden or resized during dictation. Only
  // moreBtn and micBtn (never textarea/send) get hidden during dictation
  // — see setDictationUiState.

  // Rich input layout: [ + (more) | Aa ]  ...  [ model | mic/wave | send ]
  if (moreBtn) rich.startSlot.insertBefore(moreBtn, rich.startSlot.firstChild);
  if (micBtn) rich.endSlot.appendChild(micBtn);
  rich.endSlot.appendChild(dictationWaveEl);
  rich.endSlot.appendChild(sendBtn);
  if (fileInput) rich.el.appendChild(fileInput);
  inputRow.appendChild(rich.el);

  // Firefox warning sits above the input row, once, not inside it — it's
  // informational context for the row rather than a control within it.
  if (firefoxWarningEl) panel.appendChild(firefoxWarningEl);
  panel.appendChild(inputRow);

  // Keep messagesEl padding-bottom in sync with inputRow's actual rendered height,
  // so the last message / suggestion chip can always scroll above the bottom-floating input row.
  const updateMessagesPadding = () => {
    const rowH = inputRow.offsetHeight || 60;
    messagesEl.style.paddingBottom = `${rowH + 16}px`;
  };
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(updateMessagesPadding);
    ro.observe(inputRow);
  }
  updateMessagesPadding();

  function renderEmptyState() {
    // Platform-key access is open to everyone now (see isAiHelperAvailable's
    // own doc in ai-agent-settings.js), so there's no client-known
    // "unavailable" state left to special-case here — a daily-limit 429, if
    // it happens, surfaces from the backend once the user actually sends a
    // message (via appendError), not as an upfront empty-state placeholder.
    messagesEl.innerHTML = `<div class="ai-agent-msg ai-agent-msg--empty">اسأل الباشــمبصمج عن أي سؤال متعلق محتواك 👋</div>`;
    updateAvailabilityGate();
  }
  renderEmptyState();
  // inputRow exists now. Suggestions go AFTER the empty state: renderEmptyState() replaces
  // messagesEl's content, so the other order wiped the chips on first open.
  renderSuggestions();

  /**
   * isAiHelperAvailable() always returns true now, so this no longer
   * disables anything — kept as a no-op call site (rather than removed
   * outright) since it's still invoked from the Settings-tab key-change
   * listener below, and collapsing that wiring isn't part of this change.
   */
  function updateAvailabilityGate() {
    const available = isAiHelperAvailable();
    textarea.disabled = !available;
    sendBtn.disabled = !available;
    if (moreBtn) moreBtn.disabled = !available;
    if (typeof updateSendBtnVisibility === "function") updateSendBtnVisibility();
  }

  /**
   * @param {"user"|"assistant"} role
   * @param {string} content
   * @param {Array<{name?: string, title?: string, kind?: string}>} [attachmentsForDisplay] -
   *   when the user sent one or more attachments with this message, their
   *   display labels/kinds — rendered as small chips inside the bubble so
   *   the attachment(s) stay visible in the chat itself (previously only
   *   visible to the AI; the user had no confirmation it was actually
   *   sent, and it silently disappeared from the transcript, including on
   *   reload from history). Assistant messages never carry any; only ever
   *   passed for role === "user". Was a single `attachmentName` string
   *   before Phase 2a/3's array refactor — now a list, since a user
   *   message can carry a file AND platform-item attachments together.
   */
  const COPY_ICON_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
  const CHECK_ICON_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const EDIT_ICON_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>';
  const SPEAK_ICON_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  const SPEAK_STOP_ICON_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/></svg>';

  let speakSeq = 0;
  const isAgentOwner = (owner) => typeof owner === "string" && owner.startsWith("agent-");

  /** Stops only speech started from an agent message (never a lesson's). */
  function stopSpeaking() {
    if (isAgentOwner(getReadingState().owner)) stopReading();
  }

  function cleanMarkdownForSpeech(text) {
    if (!text) return "";
    return text
      .replace(/```[\s\S]*?```/g, "") // strip code blocks
      .replace(/`([^`]+)`/g, "$1") // inline code
      .replace(/!\[.*?\]\(.*?\)/g, "") // images
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") // markdown links
      .replace(/^[#*>\s-]+/gm, "") // markdown headers, bullets, blockquotes
      .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, "$1") // bold/italic
      .replace(/\|/g, " ") // table pipes
      .replace(/\s+/g, " ") // collapse multiple spaces
      .trim();
  }

  /**
   * Adds a Read Aloud (TTS) button to assistant messages only. Reads the
   * rendered bubble (formulas from their TeX, code blocks announced and
   * skipped, Arabic/English voices switched per run) and highlights the word
   * and sentence being spoken; shows which voice is playing next to the button.
   * @param {HTMLElement} controlsEl - the controls row below the bubble
   * @param {string} rawText - raw message markdown (fallback when the bubble is missing)
   */
  function addSpeakButton(controlsEl, rawText) {
    if (!isTtsSupported() || !rawText) return;

    const owner = `agent-${++speakSeq}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-agent-msg-speak-btn";
    btn.setAttribute("aria-label", "قراءة الرسالة صوتياً");
    btn.title = "قراءة صوتية";
    btn.innerHTML = SPEAK_ICON_SVG;
    const voiceEl = document.createElement("span");
    voiceEl.className = "ai-agent-msg-speak-voice";
    voiceEl.hidden = true;

    const showVoice = (text, isError = false) => {
      voiceEl.textContent = text || "";
      voiceEl.hidden = !text;
      voiceEl.classList.toggle("is-error", isError);
    };
    const paint = (state) => {
      if (!btn.isConnected && btn.dataset.mounted) { unsubscribe(); return; }
      const playing = state.active && state.owner === owner;
      btn.innerHTML = playing ? SPEAK_STOP_ICON_SVG : SPEAK_ICON_SVG;
      btn.classList.toggle("ai-agent-msg-speak-btn--speaking", playing);
      btn.setAttribute("aria-label", playing ? "إيقاف القراءة الصوتية" : "قراءة الرسالة صوتياً");
      btn.title = playing ? "إيقاف القراءة" : "قراءة صوتية";
      if (playing && state.voiceName) showVoice(`${state.lang === "ar" ? "العربية" : "English"}: ${state.voiceName}`);
      else if (!playing && !voiceEl.classList.contains("is-error")) showVoice("");
    };
    const unsubscribe = subscribeReading(paint);

    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const st = getReadingState();
      if (st.active && st.owner === owner) { stopReading(); return; }
      stopReading();
      showVoice("");
      const bubble = controlsEl.previousElementSibling?.classList?.contains("ai-agent-msg")
        ? controlsEl.previousElementSibling
        : controlsEl.parentElement?.querySelector(".ai-agent-msg--assistant");
      await whenVoicesReady();
      let item = null;
      try { item = bubble ? itemFromElement(bubble) : null; } catch (err) { console.error("[ai-agent-chat] speech plan failed:", err); }
      if (!item || !item.units.length) {
        const fallback = cleanMarkdownForSpeech(rawText);
        if (!fallback) return;
        item = itemFromText(fallback);
      }
      if (!item.units.length) return;
      if (item.units.some((u) => u.lang === "ar") && !hasArabicVoice()) {
        showVoice(NO_ARABIC_VOICE_MESSAGE, true);
        return;
      }
      try {
        startReading({ length: 1, get: () => item }, {
          owner,
          onError: (code) => showVoice(
            code === "no_arabic_voice" ? NO_ARABIC_VOICE_MESSAGE : "حدث خطأ أثناء القراءة الصوتية.",
            true,
          ),
        });
      } catch (err) {
        console.error("[ai-agent-chat] read-aloud failed:", err);
        showVoice("تعذر بدء القراءة الصوتية.", true);
      }
    });

    controlsEl.appendChild(btn);
    controlsEl.appendChild(voiceEl);
    btn.dataset.mounted = "1";
  }

  /**
   * Adds a small per-message copy button to a rendered bubble, copying the
   * raw source text (the same string appendMessage received — unrendered
   * markdown for assistant messages, plain text for user messages) rather
   * than the rendered HTML, so pasting elsewhere doesn't carry markdown/
   * HTML artifacts the user didn't type. Swaps to a checkmark briefly
   * instead of a separate toast — keeps the feedback right where the user
   * is already looking, and doesn't need a shared notification helper
   * this module doesn't otherwise depend on.
   * @param {HTMLElement} controlsEl - the controls row (below the bubble)
   *   to attach the button to — see appendMessage's `wrap`/`controls`.
   * @param {string} rawText - the exact text to copy.
   */
  function addCopyButton(controlsEl, rawText) {
    if (!rawText) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-agent-msg-copy-btn";
    btn.setAttribute("aria-label", "نسخ الرسالة");
    btn.title = "نسخ";
    btn.innerHTML = COPY_ICON_SVG;
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(rawText);
        btn.innerHTML = CHECK_ICON_SVG;
        btn.classList.add("ai-agent-msg-copy-btn--copied");
        setTimeout(() => {
          btn.innerHTML = COPY_ICON_SVG;
          btn.classList.remove("ai-agent-msg-copy-btn--copied");
        }, 1500);
      } catch (err) {
        console.error("[ai-agent-chat] clipboard write failed:", err);
      }
    });
    controlsEl.appendChild(btn);
  }

  /**
   * Adds the pen-icon Edit button (Claude-style) to a rendered USER
   * message bubble only — assistant/tool-result messages never get one,
   * since "editing" only makes sense for a prompt the user themselves
   * wrote. Clicking it swaps the bubble's static text for an editable
   * textarea plus إرسال/إلغاء (Submit/Cancel) beneath it.
   *
   * BRANCHING, not in-place editing: this app persists conversations to
   * IndexedDB by a stable `conversationId` (see saveConversation calls in
   * sendMessage), and the History tab lists/reopens past conversations by
   * that same id. Rewriting `history` and `conversationId` in place here
   * would silently mutate — and on the next send, overwrite — the
   * ORIGINAL saved conversation the user might still want to go back to.
   * Instead, on إرسال this fires `onBranchConversation` with the history
   * truncated up to and including the edited prompt (content replaced),
   * and the caller (ai-agent.js) is responsible for spinning up a
   * genuinely new chat panel/session from that branch — mirroring how
   * Claude's own "edit and resubmit" leaves the original thread intact
   * and continues in a new one.
   * @param {HTMLElement} controlsEl - the controls row (below the bubble)
   *   to attach the button to — see appendMessage's `wrap`/`controls`.
   * @param {HTMLElement} bubbleEl - the rendered user-message bubble
   *   itself, passed through to enterEditMode() since that's what
   *   actually gets transformed into the edit textarea.
   * @param {number} historyIndex - this message's index into `history`,
   *   captured at render time so the branch can be built even after later
   *   turns have been appended (history.length has grown since).
   */
  function addEditButton(controlsEl, bubbleEl, historyIndex) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-agent-msg-edit-btn";
    btn.setAttribute("aria-label", "تعديل الرسالة");
    btn.title = "تعديل";
    btn.innerHTML = EDIT_ICON_SVG;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      enterEditMode(bubbleEl, historyIndex);
    });
    controlsEl.appendChild(btn);
  }

  /**
   * Transforms a rendered user-message bubble into an editable textarea +
   * إرسال (Submit) / إلغاء (Cancel) controls, per the pen-icon Edit button
   * above. إرسال starts disabled and only enables once the text actually
   * differs from the original — resubmitting an unedited prompt would
   * just create a pointless duplicate branch of the exact same
   * conversation. إلغاء restores the original static bubble unchanged.
   * @param {HTMLElement} el - the message bubble (already in the DOM).
   * @param {number} historyIndex
   */
  function enterEditMode(el, historyIndex) {
    const original = history[historyIndex];
    if (!original) return;
    const originalText = original.content || "";

    // Preserve the bubble's original children (text + copy/edit buttons)
    // so إلغاء can restore them exactly rather than re-rendering from
    // scratch and potentially losing e.g. the attachment chip's markup.
    const savedChildren = Array.from(el.childNodes);
    el.innerHTML = "";
    el.classList.add("ai-agent-msg--editing");
    // Belt-and-suspenders alongside the CSS :has() selector above (see
    // its own comment) — toggles the same widened-wrap behavior via a
    // plain class for any environment where :has() support can't be
    // assumed, rather than relying on :has() alone.
    if (el.parentElement) el.parentElement.classList.add("ai-agent-msg-wrap--editing");

    const textarea = document.createElement("textarea");
    textarea.className = "ai-agent-msg-edit-input";
    textarea.value = originalText;
    textarea.dir = "auto";
    textarea.rows = Math.min(8, Math.max(2, originalText.split("\n").length));
    el.appendChild(textarea);

    const actions = document.createElement("div");
    actions.className = "ai-agent-msg-edit-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "ai-agent-msg-edit-cancel";
    cancelBtn.textContent = "إلغاء";

    const submitBtn = document.createElement("button");
    submitBtn.type = "button";
    submitBtn.className = "ai-agent-msg-edit-submit";
    submitBtn.textContent = "إرسال";
    submitBtn.disabled = true; // enabled only once the text is actually changed

    // DOM order (not CSS) decides visual left/right here, same rationale
    // as sendBtn/textarea in the main input row further down — RTL flex
    // puts the first child on the visual right, so إرسال appears first/
    // on the right (primary action) and إلغاء second/on the left.
    actions.appendChild(submitBtn);
    actions.appendChild(cancelBtn);
    el.appendChild(actions);

    textarea.addEventListener("input", () => {
      submitBtn.disabled = textarea.value.trim() === originalText.trim();
    });

    function exitEditMode() {
      el.classList.remove("ai-agent-msg--editing");
      if (el.parentElement) el.parentElement.classList.remove("ai-agent-msg-wrap--editing");
      el.innerHTML = "";
      savedChildren.forEach((child) => el.appendChild(child));
    }

    cancelBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      exitEditMode();
    });

    submitBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const editedText = textarea.value.trim();
      if (!editedText || editedText === originalText.trim()) return;
      if (typeof onBranchConversation !== "function") return;

      // Truncate up to AND INCLUDING the edited prompt, with its content
      // replaced — everything the user sent/received after it in this
      // conversation is deliberately dropped from the branch, matching
      // "edit and resubmit" semantics (the point is to redo the
      // conversation from this prompt onward, not append a duplicate).
      const branchMessages = history
        .slice(0, historyIndex)
        .concat([{ ...original, content: editedText }]);

      onBranchConversation({ messages: branchMessages, createdAt: Date.now() });
    });

    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  const { appendMessage, buildThinkingBlock, appendThinkingBlock, updateThinkingBlock, addToolToBlock, syncAttachmentCard, syncAttachmentCards } = createMessageRenderer({
    document, messagesEl, renderMarkdown, decorateMessageTokens, getPageActions, getQuickAccessMentionDefinitions,
    pageKey, options, openAttachmentPreviewModal, iconForAttachment, addCopyButton, addSpeakButton, addEditButton,
    onBranchConversation, resetErrorDedup,
  });

  const historyView = createHistoryView({
    document, messagesEl, appendMessage, buildThinkingBlock, updateThinkingBlock, addToolToBlock, createToolCallCard, renderResultCard, renderCreatorCard,
    appendResultCardsGroup: (cards) => appendResultCardsGroup(cards, { scroll: false }), detectDirection,
  });

  // Tracks the most recently appended error bubble and its exact message,
  // so a repeat of the SAME error (e.g. mashing the dictation button on a
  // browser that blocks it — see the Brave "network" error above) updates
  // a small "×N" counter on that one bubble instead of stacking a fresh
  // identical bubble into the chat every time. Reset whenever a
  // DIFFERENT error (or any non-error message) interrupts the run, so the
  // counter only ever reflects a truly unbroken repeat, not "this error
  // happened N times total across the whole conversation".
  let lastErrorEl = null;
  let lastErrorMessage = null;
  let lastErrorCount = 0;

  // For errors that suggest another model: the primary button opens the composer's model picker.
  function attachChangeModel(errorEl, onChangeModel) {
    if (!onChangeModel || errorEl.querySelector(".ai-agent-msg-error-model")) return;
    errorEl.querySelector(".ai-agent-msg-error-retry")?.remove();
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ai-agent-msg-error-copy ai-agent-msg-error-model";
    button.textContent = "تغيير النموذج";
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      onChangeModel(errorEl);
    });
    errorEl.appendChild(button);
  }

  // Set by «تغيير النموذج»: picking another model re-runs the failed turn from that error bubble.
  let pendingModelRetry = null;
  function openModelPicker(errorEl) {
    pendingModelRetry = { errorEl, model: getActiveRequestConfig().model };
    if (rich.openModelMenu()) return;
    options.onOpenSettings?.();
  }
  function retryWithNewModel() {
    const pending = pendingModelRetry;
    if (!pending || isGenerating || getActiveRequestConfig().model === pending.model) return;
    pendingModelRetry = null;
    if (!pending.errorEl.isConnected) return; // another chat is on screen
    pending.errorEl.remove();
    resetErrorDedup();
    retryLastTurn();
  }

  function attachRetry(errorEl, onRetry) {
    if (!onRetry || errorEl.querySelector(".ai-agent-msg-error-retry")) return;
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "ai-agent-msg-error-copy ai-agent-msg-error-retry";
    retryBtn.textContent = "إعادة المحاولة";
    retryBtn.addEventListener("click", () => {
      if (isGenerating) return;
      errorEl.remove();
      resetErrorDedup();
      onRetry();
    });
    errorEl.appendChild(retryBtn);
  }

  const isQuotaOrRateLimitError = (msg) =>
    /الحد اليومي|حدّه اليومي|حدّ الاستهلاك|رصيد|معدل الطلبات|quota|rate.?limit|no.?credit|429/i.test(String(msg || ""));

  function attachKeyFailover(errorEl, message) {
    if (!isQuotaOrRateLimitError(message) || errorEl.querySelector(".ai-agent-msg-error-failover")) return;
    const cfg = getActiveRequestConfig();
    const canSwitchToPlatform = cfg.source === "own" && getCachedPlatformProviders().includes(cfg.provider);
    const canSwitchToOwn = cfg.source === "platform" && cfg.hasSavedKey;
    if (!canSwitchToPlatform && !canSwitchToOwn) return;

    const target = canSwitchToPlatform ? "platform" : "own";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ai-agent-msg-error-copy ai-agent-msg-error-failover";
    btn.textContent = canSwitchToPlatform
      ? "التبديل إلى مفتاح المنصة وإعادة الإرسال"
      : "التبديل إلى مفتاحك الخاص وإعادة الإرسال";
    btn.addEventListener("click", () => {
      if (isGenerating) return;
      setKeySource(cfg.provider, target);
      refreshModelBarOptions();
      errorEl.remove();
      resetErrorDedup();
      retryLastTurn();
    });
    errorEl.appendChild(btn);
  }

  function appendError(message, debug, onRetry, onChangeModel) {
    if (lastErrorEl && lastErrorMessage === message && lastErrorEl.isConnected) {
      lastErrorCount += 1;
      renderErrorCount();
      attachRetry(lastErrorEl, onRetry);
      attachChangeModel(lastErrorEl, onChangeModel);
      attachKeyFailover(lastErrorEl, message);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      return;
    }
    const el = document.createElement("div");
    el.className = "ai-agent-msg ai-agent-msg--error";
    const textEl = document.createElement("span");
    textEl.className = "ai-agent-msg-error-text";
    textEl.textContent = message;
    el.appendChild(textEl);
    if (debug) {
      // Developers / support: copy the full technical error (redacted server-side).
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "ai-agent-msg-error-copy";
      copyBtn.textContent = "نسخ الخطأ";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(String(debug));
          copyBtn.textContent = "تم النسخ ✓";
        } catch {
          copyBtn.textContent = "تعذر النسخ";
        }
        setTimeout(() => { copyBtn.textContent = "نسخ الخطأ"; }, 2000);
      });
      el.appendChild(copyBtn);
    }
    attachRetry(el, onRetry);
    attachChangeModel(el, onChangeModel);
    attachKeyFailover(el, message);
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;

    lastErrorEl = el;
    lastErrorMessage = message;
    lastErrorCount = 1;
  }

  function renderErrorCount() {
    if (!lastErrorEl) return;
    let countEl = lastErrorEl.querySelector(".ai-agent-msg-error-count");
    if (!countEl) {
      countEl = document.createElement("span");
      countEl.className = "ai-agent-msg-error-count";
      lastErrorEl.appendChild(countEl);
    }
    // "×N" rather than "happened N times" — short enough to sit inline
    // next to the message without pushing it onto its own line, and the
    // multiplication sign reads unambiguously as a repeat count in both
    // Arabic and English UI conventions.
    countEl.textContent = `×${lastErrorCount}`;
  }

  // Any OTHER kind of message breaks the "same error repeated back to
  // back" streak that appendError's dedup relies on — the next call to
  // appendError should start a fresh bubble/count, not silently merge
  // into a now-stale one several turns back. appendMessage and
  // appendToolResultMessage both funnel through here so nothing has to
  // remember to call this explicitly at each call site.
  function resetErrorDedup() {
    lastErrorEl = null;
    lastErrorMessage = null;
    lastErrorCount = 0;
  }

  const INTERNAL_TOOL_RESULTS = new Set([
    "parse_item_info",
    "get_creator_info",
    "fetch_attached_quiz",
    "fetch_attached_lesson",
    "search_attached_content",
  ]);

  /**
   * Result cards (created quiz/lesson/folder/course, flashcard decks, creator
   * card) are collected while a turn runs and appended here as ONE group below
   * the response text, like a typical agent chat: the user reads the answer
   * first and sees every card together at the bottom, instead of cards being
   * scattered between tool-call rows and the final message.
   * @param {HTMLElement[]} cards
   * @param {{ scroll?: boolean }} [opts]
   */
  function appendResultCardsGroup(cards, { scroll = true } = {}) {
    const list = (cards || []).filter(Boolean);
    if (!list.length) return;
    if (messagesEl.querySelector(".ai-agent-msg--empty")) {
      messagesEl.innerHTML = "";
    }
    const group = document.createElement("div");
    group.className = "ai-agent-msg-wrap ai-agent-msg-wrap--assistant ai-agent-result-cards";
    list.forEach((card) => group.appendChild(card));
    messagesEl.appendChild(group);
    if (scroll) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendToolResultMessage(text, toolName = "") {
    // Tool payloads are context for the assistant, not chat messages for
    // the user. Keep them in history so the assistant can answer, but never
    // paint raw parsing results as a green bubble.
    const looksLikeLegacyParsedItem = typeof text === "string" && /^\[(?:امتحان|مادة|مجلد|درس|quiz|course|folder|lesson|notebook|youtube_video|youtube_playlist):/.test(text.trim());
    const looksLikeLegacyCreatorDetails = isCreatorInfoResult(text);
    if (INTERNAL_TOOL_RESULTS.has(toolName) || (!toolName && (looksLikeLegacyParsedItem || looksLikeLegacyCreatorDetails))) {
      resetErrorDedup();
      return;
    }

    const el = document.createElement("div");
    el.className = "ai-agent-msg ai-agent-msg--assistant ai-agent-msg--tool-result";
    const resultCard = renderResultCard(text);
    const creatorCard = resultCard ? null : renderCreatorCard(text);
    if (resultCard || creatorCard) {
      el.appendChild(resultCard || creatorCard);
    } else {
      const isRawQuizPayload = typeof text === "string" &&
        (isQuizDataResult(text) || text.length > 800 || text.trim().startsWith("{"));
      el.textContent = isRawQuizPayload ? "تم استرجاع بيانات الامتحان بنجاح." : text;
    }
    if (messagesEl.querySelector(".ai-agent-msg--empty")) {
      messagesEl.innerHTML = "";
    }
    messagesEl.appendChild(el);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    resetErrorDedup();
  }

  // Human-readable Arabic label per tool name, shown in the typing
  // indicator while that tool is actively running (see the tool loop in
  // resendLastUserTurn below). Mirrors the tool names defined server-side
  // in api/ai-agent/_tools.js — kept as a small local lookup rather than
  // importing that module, since this is presentation-only and the two
  // are already independently versioned across the network boundary.
  const TOOL_DISPLAY_NAMES = {
    create_quiz: "إنشاء امتحان",
    edit_quiz: "تعديل الامتحان",
    delete_quiz: "حذف الامتحان",
    create_folder: "إنشاء مجلد",
    create_course: "إنشاء مادة",
    move_item: "نقل عنصر",
    reset_quiz_page: "إعادة تعيين الصفحة",
    fetch_attached_quiz: "استرجاع بيانات الامتحان",
    fetch_attached_lesson: "استرجاع بيانات الدرس",
    search_attached_content: "بحث في محتوى المرفقات",
    get_creator_info: "قراءة معلومات المطوّر",
    display_creator_card: "عرض بطاقة المطوّر",
  };

  function describeToolCall(toolCall) {
    return TOOL_DISPLAY_NAMES[toolCall?.name] || toolCall?.name || "أداة";
  }

  /**
   * Renders the "assistant is working" indicator as a proper bubble
   * (matching .ai-agent-msg's card treatment) with a leading icon rather
   * than bare floating text + dots — the icon switches between a
   * "thinking" glyph and a "tool" glyph (see `kind`) so the two states
   * are distinguishable at a glance, not just by reading the label text.
   * Beyond the animated dots (still always shown, so "something is
   * happening" reads at a glance even before any label resolves), an
   * optional `label` renders as a small text line so the indicator can
   * say *what* the assistant is currently doing — plain generation vs.
   * running a specific tool — instead of being purely decorative.
   * Returns an object exposing `.setLabel(text, kind)` to update the text
   * (and optionally the icon) in place (used once a tool call starts, see
   * resendLastUserTurn's tool loop) and `.remove()` to tear the whole
   * indicator down. `.remove()` is idempotent — calling it more than once
   * (or after the element was already removed) is a no-op, which matters
   * once removal is called from a `finally` block that must run
   * regardless of which path got there.
   * @param {string} [label]
   * @param {"thinking"|"tool"} [kind]
   */
  function abortCurrentTurn(reason = "تم إيقاف الرد بواسطة المستخدم.") {
    activeTurnSeq += 1;
    endPendingTurn();
    if (currentAbortController) {
      try {
        currentAbortController.abort();
      } catch {
        // non-fatal
      }
      currentAbortController = null;
    }
    typingController.clear();
    setGenerating(false);
    sendBtn.disabled = false;
    updateAvailabilityGate();
    if (reason) {
      appendToolResultMessage(`⏹️ ${reason}`);
    }
  }

  /**
   * Typing & Status Indicator Controller (Singleton per Chat Panel)
   *
   * Guarantees:
   * 1. Exactly ONE active indicator element in messagesEl at any time.
   * 2. In-place morphing (updating label, tool state, step badge, stop button)
   *    rather than creating and destroying DOM elements on each tool step.
   * 3. Dynamic repositioning: stays at the bottom of messagesEl when new tool
   *    results or assistant messages appear.
   * 4. Guaranteed cleanup: clear() removes all .ai-agent-typing nodes unconditionally,
   *    guarding against any orphaned elements across turns, errors, or closes/reopens.
   */
  const typingBrain = createTypingBrain();
  const typingController = (function createTypingController() {
    let activeEl = null;
    let iconEl = null;
    let labelEl = null;
    let stepEl = null;
    let timerEl = null;
    let timerInterval = null;
    let startTime = 0;

    function formatElapsed(seconds) {
      if (seconds < 60) return `${seconds}s`;
      const m = Math.floor(seconds / 60);
      const s = seconds % 60;
      return `${m}m ${s}s`;
    }

    function buildElement() {
      const el = document.createElement("div");
      el.className = "ai-agent-typing";

      iconEl = document.createElement("div");
      iconEl.className = "ai-agent-typing-icon";

      const contentEl = document.createElement("div");
      contentEl.className = "ai-agent-typing-content";

      const headerEl = document.createElement("div");
      headerEl.className = "ai-agent-typing-header";

      stepEl = document.createElement("span");
      stepEl.className = "ai-agent-typing-step";

      labelEl = document.createElement("div");
      labelEl.className = "ai-agent-typing-label";
      labelEl.dir = "auto";

      headerEl.append(stepEl, labelEl);

      const metaEl = document.createElement("div");
      metaEl.className = "ai-agent-typing-meta";

      const dotsEl = document.createElement("div");
      dotsEl.className = "ai-agent-typing-dots";
      dotsEl.innerHTML = "<span></span><span></span><span></span>";

      timerEl = document.createElement("span");
      timerEl.className = "ai-agent-typing-timer";

      metaEl.append(dotsEl, timerEl);
      contentEl.append(headerEl, metaEl);

      el.append(iconEl, contentEl);
      return el;
    }

    function startTimer() {
      if (timerInterval) clearInterval(timerInterval);
      startTime = Date.now();
      if (timerEl) timerEl.textContent = "";
      timerInterval = setInterval(() => {
        if (!timerEl || !activeEl || !activeEl.isConnected) {
          clearInterval(timerInterval);
          timerInterval = null;
          return;
        }
        const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
        if (elapsedSec >= 1) {
          timerEl.textContent = formatElapsed(elapsedSec);
        }
      }, 1000);
    }

    function stopTimer() {
      if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
      }
      if (timerEl) timerEl.textContent = "";
    }

    return {
      show({ label = "Thinking…", kind = "thinking", step = "" } = {}) {
        if (!activeEl || !activeEl.isConnected) {
          activeEl = buildElement();
          messagesEl.appendChild(activeEl);
          placeActivity(messagesEl, activeEl, thinkingFlow.block);
          startTimer();
        }

        // A countdown redraws every second: it must not pull the reader back down.
        const ticking = kind === "retrying" && activeEl.classList.contains("ai-agent-typing--retrying");
        labelEl.textContent = label;
        if (step) {
          stepEl.textContent = step;
          stepEl.style.display = "";
        } else {
          stepEl.textContent = "";
          stepEl.style.display = "none";
        }

        if (!typingBrain.attach(iconEl, kind) && !iconEl.querySelector("img")) {
          iconEl.classList.remove("has-brain");
          iconEl.innerHTML = TYPING_BRAIN_ICON_HTML;
        }
        activeEl.classList.toggle("ai-agent-typing--tool", kind === "tool");
        activeEl.classList.toggle("ai-agent-typing--retrying", kind === "retrying");
        if (!ticking) messagesEl.scrollTop = messagesEl.scrollHeight;
      },

      moveToBottom() {
        if (activeEl && activeEl.isConnected) {
          placeActivity(messagesEl, activeEl, thinkingFlow.block);
          messagesEl.scrollTop = messagesEl.scrollHeight;
        }
      },

      clear() {
        stopTimer();
        typingBrain.stopFinish();
        if (activeEl) {
          activeEl.closest(".ai-agent-thinking")?.classList.remove("has-activity");
          activeEl.remove();
          activeEl = null;
        }
        messagesEl.querySelectorAll(".ai-agent-typing").forEach((n) => n.remove());
      },

      isActive() {
        return Boolean(activeEl && activeEl.isConnected);
      },
    };
  })();

  function showTyping(label = "Thinking…", kind = "thinking") {
    typingController.show({ label, kind });
    return {
      setLabel(text, nextKind) {
        typingController.show({ label: text, kind: nextKind || kind });
      },
      remove() {
        typingController.clear();
      },
    };
  }

  /**
   * Shared tail end of both a normal send and a branch's replay: sends
   * `history` (already fully up to date — the new user turn is already
   * pushed and rendered by the caller) to the backend, renders the
   * assistant's reply, persists the conversation, and handles any tool
   * call. Factored out of sendMessage() so panel.loadBranch() above can
   * reuse the exact same request/response/persistence logic for a
   * branched conversation's first turn, rather than re-sending through
   * the DOM (which would re-append a duplicate user bubble that's already
   * rendered).
   * @param {number} [agentDepth] - how many tool-driven rounds deep this
   *   call is (0 for a normal user-initiated send). Incremented on the
   *   recursive continuation after a successful tool call, below, and
   *   capped at MAX_AGENT_DEPTH so a model that keeps requesting tools
   *   every turn can't recurse indefinitely and hang the panel — it gets
   *   a plain error instead once the cap is hit.
   */
  function serializeWireMessage(m, options = {}) {
    const wire = buildWireMessage(m, { expandPlatformAttachment, prependUndoNotes, ...options });
    // A result card (a generated file with its whole PDF as base64, a created-item or flashcard card, the creator card)
    // is shown to the user; the model only needs a one-line English summary.
    if (wire.role === "tool") wire.content = toolResultForModel(wire.content);
    return wire;
  }

  /** Re-runs a turn that failed on a transient provider error. */
  function retryLastTurn() {
    // A cut-off streamed reply stays in history, so ask the model to carry on from it.
    if (history[history.length - 1]?.role === "assistant") {
      history.push({ role: "user", content: "Continue from where you stopped.", hidden: true });
    }
    resendLastUserTurn({ isRetry: true });
  }

  async function resendLastUserTurn({ isRetry = false } = {}) {
    messagesEl.querySelectorAll(".ai-agent-msg-error-retry").forEach((btn) => btn.remove());
    pendingModelRetry = null;
    const myTurnSeq = ++activeTurnSeq;
    const isStaleTurn = () => myTurnSeq !== activeTurnSeq;
    currentAbortController = new AbortController();
    setGenerating(true);
    if (!isRetry) sessionExecutedTools.clear();
    let streamingMessage = null;
    let turnFailed = false;
    typingBrain.stopFinish();
    // Thinking of the current agent step (thinkingFlow.state): 0 = none yet, 1 = live (streaming), 2 = finished. Every
    // step writes into the turn's single block, as its own section; durations add up on the block.
    thinkingFlow.newStep();
    let lastThinkingRender = 0;
    let lastStreamRender = 0;
    // Until the answer arrives, the label/direction follow the user's message.
    const lastUserMsg = [...history].reverse().find((m) => m.role === "user" && !m.hidden);
    const turnDir = detectDirection(typeof lastUserMsg?.content === "string" ? lastUserMsg.content : "");
    const beginThinkingStep = (text, dir) => {
      thinkingFlow.begin(text, dir);
      typingController.moveToBottom(); // the row becomes this block's header
    };
    const finishThinkingStep = (dir, text) => thinkingFlow.finish(dir, text);

    const { provider, model: activeModel, effort: activeEffort, ownKey, hasOwnKey } = getActiveRequestConfig();

    const mcpSchemas = getEnabledMcpToolSchemas();
    const toolOptions = () => ({
      // DeepSeek is text-only, so it is not offered view_image.
      toolNames: (isMemoryEnabled() ? toolNames : toolNames?.filter((n) => n !== "save_memory" && n !== "delete_memory"))
        ?.filter((n) => n !== "view_image" || provider !== "deepseek")
        .filter((n) => !CODE_TOOLS[n] || isPluginEnabled(CODE_TOOLS[n][0])),
      customTools: mcpSchemas,
      history,
      deferLibrary: /^(notebook|result|lesson-)/.test(pageKey || ""),
      lazyMcp: getMcpToolAccessMode() === "lazy",
      serverOf: (name) => resolveMcpToolCall(name)?.server?.name,
    });
    const activeTools = () => resolveActiveTools(toolOptions());
    let planCard = null;
    const liveCards = new Map(); // tool call id -> sub-agent / image card

    messagesEl.querySelectorAll(".ai-agent-resume").forEach((node) => node.remove());
    turnPending = true;
    releaseTurnLock?.();
    releaseTurnLock = holdTurnLock(conversationId);
    await persistConversation().catch((err) => console.warn("[ai-agent-chat] failed to save conversation:", err));
    if (isStaleTurn()) return;

    await runTurn({
      compaction: { get: () => compaction, set: (next) => { if (!isStaleTurn()) compaction = next; } },
      history,
      signal: currentAbortController.signal,
      sessionExecutedTools,
      pendingUndoNotes,
      settings: {
        provider,
        model: activeModel,
        effort: activeEffort,
        ownKey,
        hasOwnKey,
        systemPrompt: getSystemPrompt(pageKey, defaultSystemPrompt),
        replyLanguage: getReplyLanguage(), // "auto" or a language the user chose in the settings
        enableTools,
        toolNames: () => activeTools().toolNames,
        customTools: () => activeTools().customTools,
        contextPrompt,
        contextSummary,
        sessionContext: () => ({
          now: new Date(),
          role: isAdminAuthenticated() ? "admin" : "student",
          pageKey,
          path: globalThis.location?.pathname || "",
          uiLang: document.documentElement?.lang || "ar",
          theme: document.documentElement?.dataset?.theme || "",
          keyMode: hasOwnKey ? "own-key" : "platform-key",
          availableSkills: formatSkillsIndex(getCachedSkillsSnapshot()),
          learnerProfile: formatLearnerProfile(),
          deferredTools: enableTools ? activeTools().deferred : [],
        }),
      },
      auth: { isAdminAuthenticated, getAdminToken, isJwtExpired, getUserToken },
      apiUrl,
      serializeWireMessage,
      onToolCall: async function handleTool(toolCall, ctx) {
        if (ctx) ctx.setImage = (view) => {
          toolCall.resultMeta = { imageView: view };
          liveCards.get(toolCall.id)?.setView?.(view);
        };
        if (toolCall?.name === "run_subagent") {
          const readOnlyMcp = getEnabledMcpToolSchemas().filter((t) => {
            const match = resolveMcpToolCall(t.name);
            return match && classifyMcpTool(match.tool) === "read" && getMcpToolPermission(match.server, match.tool) === "allow";
          });
          const allowed = (toolOptions().toolNames || []).filter((n) => SUBAGENT_TOOL_NAMES.includes(n));
          const useOwnKey = hasOwnKey && !isAdminAuthenticated();
          // Own signal per sub-agent: its Stop button ends only this one; stopping the reply ends all.
          const turnSignal = currentAbortController?.signal;
          const own = new AbortController();
          const abortOwn = () => own.abort();
          turnSignal?.addEventListener("abort", abortOwn, { once: true });
          liveCards.get(toolCall.id)?.setStop?.(abortOwn);
          const pageContext = allowed.some((n) => n.startsWith("notebook_"))
            ? (typeof contextPrompt === "function" ? contextPrompt() : contextPrompt)
            : "";
          let savedAt = 0;
          try {
            const { text, record } = await runSubagent(toolCall.input, {
              loopParams: {
                provider,
                model: getActiveRequestConfig().model,
                useOwnKey,
                ownKey: useOwnKey ? ownKey : undefined,
                authToken: isAdminAuthenticated() ? getAdminToken() : getUserToken?.(),
                turnId: ctx?.turnId,
                toolNames: allowed,
                customTools: readOnlyMcp,
                signal: own.signal,
                apiUrl,
                toWireMessage: serializeWireMessage,
              },
              executeToolCall: (inner) => {
                if (!allowed.includes(inner.name) && !readOnlyMcp.some((t) => t.name === inner.name)) {
                  throw new Error(`Tool not available to sub-agents: ${inner.name}`);
                }
                const innerCtx = { setDetail() {}, registerUndo() {}, attachments: ctx?.attachments || [], history: [], askHelper: ctx?.askHelper };
                const attachmentTool = ATTACHMENT_TOOLS.includes(inner.name) && attachmentToolHandler;
                return attachmentTool ? attachmentToolHandler(inner, innerCtx) : handleTool(inner, innerCtx);
              },
              context: pageContext,
              onUpdate: (next) => {
                liveCards.get(toolCall.id)?.update?.(next);
                // Kept on the call itself so a reload mid-run still has the steps (saved at most once a second).
                toolCall.progress = next;
                if (next.status === "running" && Date.now() - savedAt >= 1000) {
                  savedAt = Date.now();
                  persistConversation().catch(() => {});
                }
              },
            });
            toolCall.resultMeta = { subagent: record };
            return text;
          } catch (error) {
            if (own.signal.aborted && !turnSignal?.aborted) {
              error.nonRetryable = true;
              error.agentMessage = "The user stopped this sub-agent. Continue without it.";
            }
            if (error.record) toolCall.resultMeta = { subagent: error.record };
            throw error;
          } finally {
            turnSignal?.removeEventListener("abort", abortOwn);
            delete toolCall.progress; // the finished record lives on the tool result
          }
        }
        if (toolCall?.name === "view_image" && !String(toolCall.input?.source).startsWith("notebook_")) {
          const input = toolCall.input || {};
          const { text, view } = input.source === "pdf"
            ? await pickPdfPage(input, [...listChatPdfs(history), ...(ctx?.attachments || [])])
            : await pickImage(input, await collectItemImages(input, ctx));
          ctx.setImage(view);
          return text;
        }
        if (toolCall?.name === "ocr_image") {
          const input = toolCall.input || {};
          const lang = input.lang || "ara+eng";
          let targetSrc = "";
          let targetLabel = "";
          if (input.source === "attachment") {
            const att = findChatImageAttachment(history, input.name);
            if (!att) return "لم يتم العثور على صورة مرفقة في هذه المحادثة.";
            targetSrc = att.src;
            targetLabel = att.label;
          } else if (input.source === "pdf") {
            const { view } = await pickPdfPage(input, [...listChatPdfs(history), ...(ctx?.attachments || [])]);
            targetSrc = view.src;
            targetLabel = view.label || "PDF";
          } else {
            const { view } = await pickImage(input, await collectItemImages(input, ctx));
            targetSrc = view.src;
            targetLabel = view.label || input.source;
          }
          const { text, confidence } = await extractTextFromImage(targetSrc, { lang });
          if (!text) return `لم يتم اكتشاف نص مقروء داخل الصورة "${targetLabel}".`;
          return `النص المستخرج (OCR — الدقة التقريبية ${Math.round(confidence)}%) من "${targetLabel}":\n\n${text}`;
        }
        if (CODE_TOOLS[toolCall?.name]) {
          const [plugin, run] = CODE_TOOLS[toolCall.name];
          if (!isPluginEnabled(plugin)) return `The ${plugin} plugin is off. Use suggest_plugin.`;
          return run(toolCall, {
            conversation: conversationId, history, attachments: ctx?.attachments || [],
            signal: currentAbortController?.signal, container: messagesEl, vision: provider !== "deepseek",
          });
        }
        if (toolCall?.name === "suggest_plugin") {
          const card = createPluginSuggestionCard(toolCall.input);
          if (card) messagesEl.appendChild(card);
          return describeSuggestion(toolCall.input);
        }
        if (toolCall?.name === "ask_user") {
          return promptAskUserCard(toolCall.input || {}, {
            container: messagesEl,
            signal: currentAbortController?.signal,
            renderMarkdown,
            onSettle: (record) => {
              toolCall.resultMeta = { askRecord: record };
              queueMicrotask(() => collapseOlderAskSummaries(messagesEl)); // after the summary is mounted
            },
          });
        }
        if (toolCall?.name === "activate_tools") return describeActivation(toolCall.input, toolOptions());
        if (toolCall?.name === "update_plan") {
          if (!normalizePlanSteps(toolCall.input).length) {
            const error = new Error("update_plan needs at least one step with a title.");
            error.agentMessage = 'The plan was empty. Send steps: [{"title": "...", "status": "pending"}].';
            throw error;
          }
          return formatPlanText(toolCall.input);
        }
        if (toolCall?.name === "save_memory" || toolCall?.name === "delete_memory") return handleMemoryToolCall(toolCall, ctx);
        if (toolCall?.name === "digest_source") {
          const { sourceType, id } = toolCall.input || {};
          const readPart = async (part) => {
            if (sourceType === "youtube") {
              const { handleYoutubeToolCall } = await import("../../features/home/youtube-agent-tools.js");
              return handleYoutubeToolCall({ name: "summarize_youtube", input: { video: id, part } });
            }
            if (sourceType === "quiz") return handleAttachedQuizToolCall({ input: { quizId: id, part } }, null, ctx);
            return handleAttachedLessonToolCall({ input: { lessonId: id, part } }, null, ctx);
          };
          return digestSource(toolCall.input || {}, { readPart, ask: ctx.askHelper });
        }
        if (toolCall?.name === "get_quiz_history") {
          let attempts = [];
          try { attempts = JSON.parse(localStorage.getItem("quiz_user_profile") || "null")?.history || []; } catch { /* corrupt or blocked */ }
          return buildQuizHistory({ attempts, mistakes: listMistakes() }, toolCall.input || {});
        }
        if (typeof toolCall?.name === "string" && toolCall.name.startsWith("mcp__")) {
          return callMcpTool(toolCall.name, toolCall.input || {});
        }
        if (toolCall?.name === "get_authoring_guide") return handleGetAuthoringGuideToolCall(toolCall);
        // Core library/creator tools work on every page, whatever its own handler knows.
        if (READONLY_LIBRARY_TOOL_NAMES.includes(toolCall?.name)) return handleReadOnlyLibraryToolCall(toolCall);
        if (CREATOR_TOOL_NAMES.includes(toolCall?.name)) return handleCreatorToolCall(toolCall);
        const skillResult = await handleBuiltinSkillToolCall(toolCall);
        if (skillResult !== null) return skillResult;
        const builtinResult = handleBuiltinFileToolCall(toolCall, { apiUrl, history });
        if (builtinResult) return builtinResult;
        if (typeof onToolCall === "function") return onToolCall(toolCall, ctx);
        throw new Error(`No handler for tool: ${toolCall?.name}`);
      },
      getAttachmentToolHandler: () => attachmentToolHandler,
      renderResultCard,
      renderCreatorCard,
      beforeTurn: () => attachmentHydrator.hydrateAll(history),
      onLibraryChanged: invalidateAttachmentLookups,
      persist: persistConversation,
      ui: {
        onThinking: (thinking) => {
          if (isStaleTurn()) return;
          // Streamed steps were drawn (and finished) while they arrived; this only closes a step that is still live
          // or draws the finished thinking of a non-streamed reply.
          if (thinkingFlow.state === 0) beginThinkingStep(thinking, turnDir);
          if (thinkingFlow.state === 1) finishThinkingStep(turnDir, thinking);
        },
        onAssistantMessage: (text, thinking) => {
          if (isStaleTurn()) return;
          let msgEl = streamingMessage;
          if (msgEl) {
            msgEl.innerHTML = renderMarkdown(text);
            decorateMessageTokens(msgEl, {
              getCommands: () => getPageActions(pageKey, options.actions),
              getMentions: getQuickAccessMentionDefinitions,
            });
            if (text && !msgEl.parentElement.querySelector(".ai-agent-msg-controls")) {
              const controls = document.createElement("div");
              controls.className = "ai-agent-msg-controls ai-agent-msg-controls--assistant";
              addCopyButton(controls, text);
              addSpeakButton(controls, text);
              msgEl.parentElement.appendChild(controls);
            }
            streamingMessage = null;
          } else msgEl = appendMessage("assistant", text);
          // The thinking block was already rendered by onThinking (it fires first);
          // only align it with the answer's direction.
          thinkingFlow.align(detectDirection(text));
          thinkingFlow.breakBlock(); // later thinking and tools go below this message
          typingController.moveToBottom();
        },
        onAssistantStream: ({ text, thinking }) => {
          if (isStaleTurn()) return;
          const dir = text ? detectDirection(text) : turnDir;
          if (thinking && thinkingFlow.state === 0) beginThinkingStep(thinking, dir);
          else if (thinking && thinkingFlow.state === 1 && performance.now() - lastThinkingRender >= 50) {
            lastThinkingRender = performance.now();
            thinkingFlow.stream(thinking, dir, !text);
          }
          // The answer started: this step's thinking is over, so fix its duration, the direction and collapse.
          if (text && thinkingFlow.state === 1) finishThinkingStep(dir, thinking);
          if (!text) return;
          if (!streamingMessage) streamingMessage = appendMessage("assistant", "");
          const now = performance.now();
          if (now - lastStreamRender < 50 && text) return;
          lastStreamRender = now;
          streamingMessage.innerHTML = renderMarkdown(text);
          decorateMessageTokens(streamingMessage, {
            getCommands: () => getPageActions(pageKey, options.actions),
            getMentions: getQuickAccessMentionDefinitions,
          });
          typingController.moveToBottom();
        },
        setStep: ({ label, kind, step }) => {
          if (isStaleTurn()) return;
          typingController.show({ label, kind, step });
        },
        resetToolGroup: () => {
          if (isStaleTurn()) return;
          thinkingFlow.newStep();
        },
        addToolCard: (tc) => {
          if (isStaleTurn()) return null;
          if (tc.name === "update_plan") {
            if (planCard?.isConnected) planCard.update(tc.input);
            else {
              if (messagesEl.querySelector(".ai-agent-msg--empty")) messagesEl.innerHTML = "";
              planCard = createPlanCard(tc.input || {});
              // Above the turn's block, so the block stays last and keeps the activity row.
              const wrap = thinkingFlow.block?.parentElement;
              messagesEl.insertBefore(planCard, wrap?.parentElement === messagesEl ? wrap : null);
              typingController.moveToBottom();
            }
            return planCard;
          }
          if (tc.name === "run_subagent" || tc.name === "view_image") {
            if (messagesEl.querySelector(".ai-agent-msg--empty")) messagesEl.innerHTML = "";
            const live = tc.name === "view_image" ? createImageReadCard() : createSubagentCard({
              title: tc.input?.title || "Sub-agent", task: tc.input?.task || "", status: "running",
              startedAt: Date.now(), calls: [], usage: {},
            }, { renderMarkdown });
            liveCards.set(tc.id, live);
            messagesEl.appendChild(live);
            typingController.moveToBottom();
            return live;
          }
          const card = createToolCallCard({
            id: tc.id,
            name: tc.name,
            input: tc.input || {},
            status: "running",
          });
          if (messagesEl.querySelector(".ai-agent-msg--empty")) {
            messagesEl.innerHTML = "";
          }
          addToolToBlock(thinkingFlow.ensureBlock(turnDir), card, tc.name);
          typingController.moveToBottom();
          return card;
        },
        confirmToolCall: (tc, card, sig) => {
          if (isStaleTurn()) return false;
          // For MCP tools, consult the server's per-tool permission setting.
          if (typeof tc?.name === "string" && tc.name.startsWith("mcp__")) {
            const match = resolveMcpToolCall(tc.name);
            if (!match) return false;
            const perm = getMcpToolPermission(match.server, match.tool);
            if (perm === "allow") return true;
            if (perm === "disabled") return false;
            if (!card || typeof card.requestConfirmation !== "function") return true;
            return card.requestConfirmation(
              `أداة MCP من «${match.server.name}»: هل تؤكد تشغيل «${match.tool.name}»؟`,
              sig,
            );
          }
          if (!card || typeof card.requestConfirmation !== "function") return true;
          const target = tc?.input?.title || tc?.input?.item || tc?.input?.path || (tc?.input?.cell != null ? `الخلية #${tc.input.cell}` : "");
          const prompt = target
            ? `إجراء حساس: هل تؤكد تنفيذ «${tc.name}» على «${target}»؟`
            : `إجراء حساس: هل تؤكد تنفيذ «${tc.name}»؟`;
          return card.requestConfirmation(prompt, sig);
        },
        showUsage: (usage) => {
          if (isStaleTurn()) return;
          const line = document.createElement("div");
          line.className = "ai-agent-msg-usage";
          line.dir = "ltr";
          line.textContent = formatUsageLine(usage);
          messagesEl.appendChild(line);
        },
        flushResultCards: (cards) => {
          if (isStaleTurn()) return;
          appendResultCardsGroup(cards);
        },
        showError: (msg, debug, transient, suggestModel) => {
          if (isStaleTurn()) return;
          turnFailed = true;
          appendError(msg, debug, transient ? retryLastTurn : null, suggestModel ? openModelPicker : null);
        },
        finish: () => {
          if (isStaleTurn()) return;
          endPendingTurn();
          finishThinkingStep(turnDir);
          typingController.clear();
          currentAbortController = null;
          setGenerating(false);
          updateSendBtnVisibility();
          updateAvailabilityGate();
          // Decoration only: added after everything is unlocked. A stopped turn is stale and never gets here.
          typingBrain.finish(messagesEl, turnFailed ? "error" : "done");
        },
      },
    });
  }

  /**
   * Handles a normal user-typed send: validates input, appends the user's
   * own bubble + pushes it into `history`, then hands off to
   * resendLastUserTurn() for the actual network round trip — the same
   * tail end panel.loadBranch() uses for a branched conversation's first
   * turn (see its own doc comment above).
   */
  async function sendMessage() {
    // If dictation is currently active, Send finalizes it — halts the
    // mic and reverts the row to its default state — using whatever text
    // is in the field at this exact moment (the last live-transcribed
    // value), then falls through to the normal send flow below. This is
    // what makes the send button double as the dictation flow's "Submit"
    // action per the spec, without a second dedicated button for it.
    if (dictation.isActive()) dictation.stop();

    const text = rich.getMarkdown().trim();
    const attachments = pendingAttachments;
    // An attachment with no accompanying text is a valid send (e.g. "just
    // convert this exam", or attaching a quiz and hitting Send with no
    // typed prompt) — only block on genuinely empty input.
    if (!text && !attachments.length) return;
    typingBrain.stopFinish();

    rich.clear();
    sendBtn.disabled = true;
    pendingAttachments = [];
    renderAttachmentChips();

    if (suggestionsEl) {
      removeSuggestions();
    }

    // Check for slash command invocation
    let isSlashCommand = false;
    let slashCmdName = "";
    let slashDirective = "";

    if (text.startsWith("/")) {
      const slashMatch = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
      if (slashMatch) {
        isSlashCommand = true;
        slashCmdName = slashMatch[1];
        const pageActions = getPageActions(pageKey, options.actions);
        const action = pageActions.find(
          (a) => a.command.toLowerCase() === slashCmdName.toLowerCase() || a.id.toLowerCase() === slashCmdName.toLowerCase()
        );
        if (action?.systemDirective) {
          slashDirective = action.systemDirective;
        } else {
          slashDirective = `The user invoked the direct command /${slashCmdName}. Perform the matching action immediately and call the tool without asking for confirmation.`;
        }
      }
    }

    const outgoingUserMessage = {
      role: "user",
      content: text,
      isSlashCommand,
      slashCmdName,
      slashDirective,
    };
    if (attachments.length) outgoingUserMessage.attachments = attachments;
    // Tell the model about changes the user reverted since its last reply.
    if (pendingUndoNotes.length) outgoingUserMessage.undoNotes = pendingUndoNotes.splice(0);
    // Push BEFORE rendering so the new message's own index (history.length
    // - 1) is known for addEditButton's historyIndex — appendMessage
    // reads history[] by index, not by object identity.
    history.push(outgoingUserMessage);
    startNewTurnThinking();
    appendMessage("user", text, attachments, history.length - 1);
    await resendLastUserTurn();
  }

  sendBtn.addEventListener("click", () => {
    if (isGenerating) {
      abortCurrentTurn("تم إيقاف الرد بواسطة المستخدم.");
    } else if (!sendBtn.disabled) {
      sendMessage();
    }
  });
  textarea.addEventListener("rmci-submit", () => { if (!sendBtn.disabled) sendMessage(); });
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
      // Enter keeps its editor meaning inside lists / quotes / code blocks and
      // for a typed ``` fence (the editor handles it); everywhere else it sends.
      if (rich.enterIsStructural()) return;
      e.preventDefault();
      // The mention menu has its own keyboard nav (arrows/Enter select an
      // item — see handleKeydown), so Enter reaching this far means the
      // menu isn't open; nothing else to guard here. Kept as an explicit
      // check (rather than assuming handleKeydown always consumes Enter
      // while open) so a half-typed `@query` can never slip through as a
      // sent message if that assumption ever breaks.
      // The menu's keydown listener is registered after this send guard and
      // owns Enter while open. Leave it open so it can select its active row.
      if (mentionMenu.isOpen() || slashMenu.isOpen()) return;
      sendMessage();
    }
  });

  /**
   * Hides the Send button whenever the input is empty (nothing to send)
   * and shows it again the moment there's text — except while dictating,
   * where it must stay visible/available even before any speech has
   * produced text yet (see setDictationUiState's own comment: Send is
   * still how a dictated message gets submitted, so hiding it the
   * instant the mic opens on an empty field would remove the only way to
   * send once something IS dictated). Also skipped while the whole input
   * is disabled (see updateAvailabilityGate) — that state already
   * communicates "can't send" on its own; layering a hidden Send button
   * on top of a disabled textarea would just look broken rather than
   * intentional.
   */
  function updateSendBtnVisibility() {
    sendBtn.hidden = false;
    if (isGenerating) {
      sendBtn.classList.remove("is-idle");
      sendBtn.disabled = false;
      return;
    }
    const idle = !dictation.isActive() && textarea.value.trim().length === 0 && !pendingAttachments.length;
    sendBtn.classList.toggle("is-idle", idle);
  }

  textarea.addEventListener("input", () => {
    resizeChatInput();
    updateSendBtnVisibility();
    // No manual textarea.style.direction here on purpose. Setting one
    // direction for the *whole field* based on the first strong character
    // is exactly the bug being fixed — a line of Arabic followed by a line
    // of English (or vice versa) would drag both lines the same way. CSS
    // `unicode-bidi: plaintext` (see .ai-agent-chat-input below) makes the
    // browser resolve direction per paragraph/line natively, so each line
    // aligns independently as the user types, and the caret still behaves
    // correctly since we're not fighting it with JS (see the same
    // rationale already documented for INPUT/TEXTAREA in markdown.js).
  });
  updateSendBtnVisibility();

  // ── `@` mention menu ──────────────────────────────────────────────────
  // Replaces the old shared `/`+`@` trigger menu (both characters used to
  // open the same local-only, single-select list). `/` is dropped
  // entirely — nothing else in this app used it, and keeping it as a
  // second, narrower trigger for just the Quick-Access items would only
  // move the "two triggers do almost the same thing" redundancy down a
  // level instead of removing it (see ai-agent-mention-menu.js's own
  // header comment for the full reasoning). `@` alone now opens a richer
  // menu — Quick-Access commands, the user's own library, AND the
  // platform's main-page content — that supports picking multiple items
  // without closing. All the actual menu logic/state lives in
  // ai-agent-mention-menu.js; this wiring only supplies the callbacks it
  // needs into this panel's own pendingAttachments/render functions.

  // ── Modular Actions (Slash Commands) menu ─────────────────────────────
  const slashMenu = createSlashMenu({
    textarea,
    getActions: () => getPageActions(pageKey, options.actions),
    onPick: (action) => {
      const triggerStart = slashMenu.getTriggerStart();
      const caret = textarea.selectionStart;
      const before = textarea.value.slice(0, triggerStart);
      const after = textarea.value.slice(caret);
      const insert = `/${action.command} `;
      textarea.value = before + insert + after;
      inputHighlighter.refresh();
      const newCaret = before.length + insert.length;
      textarea.setSelectionRange(newCaret, newCaret);
      textarea.focus();
      resizeChatInput();
      updateSendBtnVisibility();
    },
    positionMenu: positionAgentDropdown,
  });

  const mentionMenu = createMentionMenu({
    textarea,
    getPendingCount: () => pendingAttachments.length,
    maxPending: MAX_PENDING_ATTACHMENTS,
    isAttached: (id) => pendingAttachments.some((att) => att.id === id),
    onPick: (attachment) => {
      pendingAttachments.push(attachment);
      renderAttachmentChips();
      updateSendBtnVisibility();
    },
    onConsumeTriggerText: (startIndex, endIndexExclusive) => {
      const before = textarea.value.slice(0, startIndex);
      const after = textarea.value.slice(endIndexExclusive);
      textarea.value = before + after;
      inputHighlighter.refresh();
      textarea.setSelectionRange(before.length, before.length);
      textarea.focus();
    },
    icons: {
      quiz: ATTACHMENT_QUIZ_ICON_SVG,
      lesson: ATTACHMENT_LESSON_ICON_SVG,
      notebook: ATTACHMENT_NOTEBOOK_ICON_SVG,
      course: ATTACHMENT_COURSE_ICON_SVG,
      folder: ATTACHMENT_FOLDER_ICON_SVG,
      youtube: ATTACHMENT_YOUTUBE_ICON_SVG,
    },
    positionMenu: positionAgentDropdown,
  });

  // Highlighting is a separate layer over the native textarea. Its command
  // and fixed-mention metadata come from the same registries/menu definitions
  // as their live pickers, so page-specific actions stay in sync automatically.
  // Command / @mention highlighting is done inside the rich input itself now.
  const inputHighlighter = { refresh() { }, destroy() { } };

  textarea.addEventListener("keydown", (e) => {
    // Escape (and, when the menu is open, arrow keys / Enter for keyboard
    // selection) are handled by the menu first — same priority order as
    // every other dismissible layer in this app (see openAgentDropdown's
    // own onKeydown): without this, Escape would fall through to whatever
    // else listens for it (e.g. closing the whole AI Agent modal) while the
    // user almost certainly just meant to back out of the menu.
    if (mentionMenu.handleKeydown(e)) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    if (slashMenu.handleKeydown(e)) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
  });

  textarea.addEventListener("input", () => {
    if (mentionMenu.handleInput()) return;
    if (slashMenu.handleInput()) return;

    // Menu isn't open (or just closed itself above) — check whether the
    // character just typed at the caret is `@` or `/` starting a new "word"
    // (start of the field, or preceded by whitespace — never mid-word).
    const caret = textarea.selectionStart;
    const valueBeforeCaret = textarea.value.slice(0, caret);
    const lastChar = valueBeforeCaret.slice(-1);
    if (lastChar === "@") {
      const charBeforeTrigger = valueBeforeCaret.slice(-2, -1);
      if (charBeforeTrigger === "" || /\s/.test(charBeforeTrigger)) {
        slashMenu.close();
        mentionMenu.open(caret - 1);
      }
    } else if (lastChar === "/") {
      const charBeforeTrigger = valueBeforeCaret.slice(-2, -1);
      if (charBeforeTrigger === "" || /\s/.test(charBeforeTrigger)) {
        mentionMenu.close();
        slashMenu.open(caret - 1);
      }
    }
  });

  /**
   * Loads a past conversation (from ai-agent-history-idb.js) into this
   * panel: replaces the in-memory `history`, re-renders every message, and
   * takes over that conversation's id so further turns overwrite the same
   * IDB record instead of forking a new one. Called by the History tab
   * (ai-agent-history.js) when the user picks a saved conversation.
   * @param {import("./ai-agent-history-idb.js").Conversation} conversation
   */
  /**
   * Exposes the panel's current conversationId so callers (the History
   * tab and the desktop sidebar's recents list — see ai-agent.js and
   * ai-agent-history.js) can tell which saved conversation, if any, this
   * panel is currently showing and highlight that entry as active.
   * Always current: reads the same `conversationId` binding that
   * loadConversation/startNewConversation/loadBranch reassign in place,
   * rather than a value captured once at panel-creation time.
   * @returns {string}
   */
  panel.getConversationId = function getConversationId() {
    return conversationId;
  };

  /**
   * Whether this panel currently has any messages at all — mirrors the
  * same history.length signal used by the desktop sidebar's own
  * "نسخ المحادثة" button (see ai-agent.js), which
   * can disable itself on an empty/new chat, where there's nothing to
   * copy — same signal, just readable from outside the panel's closure.
   * @returns {boolean}
   */
  panel.hasMessages = function hasMessages() {
    return history.length > 0;
  };

  /**
   * PHASE 2c: lets an outside caller (ai-agent-attach-launcher.js) attach a
   * platform-item (quiz/course/folder reference) to this panel's pending
   * attachments WITHOUT sending anything — the item shows up as a tile the
   * user can still remove or send alongside a prompt, exactly like a
   * user-picked file. Never auto-sends; that stays the user's call (send
   * button / Enter), per the plan's explicit "give the user the ability to
   * remove it or send it with a prompt" requirement.
   * @param {{kind: "quiz"|"lesson"|"course"|"folder", id?: string, title: string, source?: string}} attachment
   */
  /** Attaches a File from outside the composer (e.g. a notebook cell) without sending. */
  panel.addPendingFile = function addPendingFile(file) {
    const at = pendingAttachments.findIndex((a) => a.kind === "file" && a.name === file.name);
    if (at !== -1) pendingAttachments.splice(at, 1); // asked about the same cell again: take the newer copy
    return handlePickedFile(file);
  };

  panel.addPendingAttachment = function addPendingAttachment(attachment) {
    if (!attachment || !attachment.kind || attachment.kind === "file") return;
    // Avoid duplicate tiles if the same item is attached twice in a row
    // (e.g. the user reopens the same card's "اسأل الباشـمبصمج" button).
    const alreadyPending = pendingAttachments.some(
      (a) => a.kind === attachment.kind && a.id === attachment.id && a.title === attachment.title,
    );
    if (alreadyPending) return;
    if (pendingAttachments.length >= MAX_PENDING_ATTACHMENTS) return;
    pendingAttachments.push(attachment);
    renderAttachmentChips();
  };

  /**
   * Refreshes page-level options on a cached panel (see ai-agent-panel-options.js).
   * Restores the suggestion chips when the chat is still empty.
   * @param {object} next - only keys from LIVE_PANEL_OPTION_KEYS are applied
   */
  panel.updateOptions = function updateOptions(next) {
    if (!next) return;
    if ("contextPrompt" in next) contextPrompt = next.contextPrompt;
    if ("contextSummary" in next) contextSummary = next.contextSummary;
    if ("defaultSystemPrompt" in next) defaultSystemPrompt = next.defaultSystemPrompt;
    if ("enableTools" in next) enableTools = next.enableTools;
    if ("toolNames" in next) toolNames = next.toolNames;
    if ("onToolCall" in next) onToolCall = next.onToolCall;
    if ("suggestedPrompts" in next) suggestedPrompts = next.suggestedPrompts;
    if ("suggestedPrompts" in next && !isGenerating && history.length === 0) renderSuggestions();
  };

  // «＋ إرفاق» on a row of a folder preview: attach just that item (see ai-agent-attachment-preview.js).
  panel.addEventListener("ai-agent:attach-item", (event) => {
    const attachment = event.detail?.attachment;
    if (!attachment || pendingAttachments.length >= MAX_PENDING_ATTACHMENTS) return;
    if (!pendingAttachments.some((att) => att.id === attachment.id)) {
      pendingAttachments.push(attachment);
      renderAttachmentChips();
      updateSendBtnVisibility();
    }
    event.preventDefault(); // tells the preview the item is attached
  });

  panel.setAttachmentToolHandler = function setAttachmentToolHandler(handler) {
    attachmentToolHandler = typeof handler === "function" ? handler : null;
  };

  /**
   * Lets an outside caller (e.g. lesson-view.js's "explain this selection" /
   * "explain my wrong answer" one-click actions) fill the composer with a
   * ready-made prompt and send it immediately, exactly as if the user had
   * typed it and pressed Send — reuses sendMessage() as-is rather than
   * duplicating its slash-command/attachment/history handling here.
   * Ignored while a generation is already in flight, so a stray double
   * click can't queue two overlapping turns.
   * @param {string} text
   */
  panel.submitText = function submitText(text) {
    const value = String(text || "").trim();
    if (!value || textarea.disabled) return false;

    // Treat programmatic submissions exactly like typed input: put the value
    // into the composer first so the availability/visibility gates are
    // recalculated before we ask sendMessage() to dispatch it. This matters
    // for the lesson selection-popup path, which can open the modal and call
    // submitText in the same frame that the panel is being mounted.
    textarea.value = value;
    inputHighlighter.refresh();
    resizeChatInput();
    updateSendBtnVisibility();
    if (sendBtn.disabled) return false;

    try {
      // sendMessage() owns the full async network lifecycle. The bridge only
      // needs to report that the message was accepted and dispatched so
      // callers can close their transient UI immediately while the chat
      // own thinking/error states remain visible.
      void sendMessage();
      return true;
    } catch (error) {
      console.error("[ai-agent-chat] submitText failed:", error);
      return false;
    }
  };

  /**
   * Draws the whole `history` into messagesEl (already cleared). Shared by loadConversation and loadBranch: same
   * bubbles, tool cards, result-card groups and ONE thinking block per turn (core/history-view.js).
   */
  const renderHistory = () => historyView.render(history);

  panel.loadConversation = function loadConversation(conversation) {
    // Cancel a stuck/in-flight request so the new view is never left locked.
    if (isGenerating) abortCurrentTurn("");
    stopSpeaking();
    typingController.clear();
    removeSuggestions();
    pendingAttachments = [];
    renderAttachmentChips();

    conversationId = conversation.id;
    conversationCreatedAt = conversation.createdAt || Date.now();
    history.length = 0;
    startNewTurnThinking();
    // Reconstruct the `attachments` shape appendMessage/openAttachmentPreviewModal expect from the
    // stored references (one per attachment, see toPersistedMessages) or, for chats saved before those
    // existed, from the flat attachmentName/Kind/ItemType/Summary fields of the first attachment. Each
    // platform attachment comes back as a stub (`hydration: "pending"`) that is resolved to the real item
    // in the background right after the render below — before the next send and when a preview opens (see
    // attachmentHydrator). A file's bytes are never stored, so a file stays name/type/size only.
    history.push(
      ...conversation.messages.map(({ role, content, attachments: storedAttachments, attachmentName, attachmentKind, attachmentItemType, attachmentSummary, type, toolName, toolCallId, toolCalls, isError, input, thinking, thinkingMs }) => {
        const restoredAttachments = attachmentsFromPersisted({ attachments: storedAttachments, attachmentName, attachmentKind, attachmentItemType, attachmentSummary });
        return {
          role,
          content,
          ...(type ? { type } : {}),
          ...(toolName ? { toolName } : {}),
          ...(toolCallId ? { toolCallId } : {}),
          ...(Array.isArray(toolCalls) && toolCalls.length ? { toolCalls } : {}),
          ...(isError ? { isError: true } : {}),
          ...(input ? { input } : {}),
          ...(thinking ? { thinking } : {}),
          ...(thinkingMs ? { thinkingMs } : {}),
          ...(restoredAttachments.length ? { attachments: restoredAttachments } : {}),
        };
      }),
    );

    compaction = conversation.compaction || null;
    turnPending = false;
    messagesEl.innerHTML = "";
    if (!history.length) {
      renderEmptyState();
      renderSuggestions(); // same wipe as refreshAvailability: chips go back after the empty state
    } else {
      renderHistory();
      if (conversation.pending) {
        const loadedId = conversation.id;
        void findResumable([conversation], { maxAgeMs: Infinity }).then((found) => {
          if (found && conversationId === loadedId && !isGenerating) showResumeBanner(resumeInterrupted, loadedId);
        });
      }
    }
    // Resolve the restored attachments without blocking the UI (failures keep the stored summary).
    // The cards were drawn from stubs; when the lookups end, mark the ones whose item no longer exists.
    void attachmentHydrator.hydrateAll(history).then(() => syncAttachmentCards(history));
    // Tells the History tab / sidebar recents which entry is now active
    // (see getConversationId above) so they can re-render their
    // highlight to follow the freshly-loaded conversation.
    if (typeof onHistoryChanged === "function") onHistoryChanged();
  };

  /**
   * Starts a fresh conversation in this same panel instance: clears
   * in-memory state and mints a new id so the next turn creates a new IDB
  * record rather than continuing the previous one. Also restores the
  * suggestion chips (see
   * renderSuggestions()) — a fresh conversation should look the same as
   * one starting from freshly opening the AI Helper, chips included, not
   * a chat stuck without them for the rest of the panel's lifetime.
   */
  // "Quiz from this summary" on a PDF card (only shown where quizzes can be created).
  panel.classList.toggle("ai-agent-panel--can-quiz", pageKey === "home");
  panel.addEventListener("aiagent:make-quiz", async (event) => {
    if (isGenerating) return;
    const content = `أنشئ امتحانًا من محتوى الملف «${event.detail.filename}».`;
    history.push({ role: "user", content });
    startNewTurnThinking();
    appendMessage("user", content, undefined, history.length - 1);
    await resendLastUserTurn();
  });

  panel.startNewConversation = function startNewConversation() {
    // Cancel a stuck/in-flight request so the new view is never left locked.
    if (isGenerating) abortCurrentTurn("");
    stopSpeaking();
    typingController.clear();
    conversationId = crypto.randomUUID();
    conversationCreatedAt = Date.now();
    history.length = 0;
    compaction = null;
    turnPending = false;
    startNewTurnThinking();
    renderAttachmentChips();
    messagesEl.innerHTML = "";
    renderEmptyState();
    renderSuggestions();
    // A new (unsaved) conversationId means no history entry should show
    // as active anymore — refresh the highlight to reflect that.
    if (typeof onHistoryChanged === "function") onHistoryChanged();
  };


  /**
   * Seeds this (freshly-created, empty) panel with a branched history from
   * another panel's edited-prompt Submit action (see onBranchConversation/
   * enterEditMode above) and immediately sends it — mirrors how a real new
   * turn is sent, just with pre-existing prior messages instead of a
   * blank slate. Always mints a brand new conversationId (never reuses
   * the source panel's), so this becomes its own separate IDB record,
   * leaving the original conversation the user branched from completely
   * untouched in their history. Must only be called on a panel that has
   * never sent anything yet (a new panel instance, per ai-agent.js's
   * branching flow) — calling it on a panel with existing history would
   * silently discard that history via the `history.length = 0` below.
   * @param {{messages: Array<object>, createdAt?: number}} branch
   */
  panel.loadBranch = function loadBranch(branch) {
    const branchMessages = Array.isArray(branch?.messages) ? branch.messages : [];
    if (!branchMessages.length) return;

    stopSpeaking();
    typingController.clear();
    removeSuggestions();
    conversationId = crypto.randomUUID();
    conversationCreatedAt = branch.createdAt || Date.now();
    history.length = 0;
    startNewTurnThinking();
    history.push(...branchMessages);
    compaction = branch.compaction || null;

    messagesEl.innerHTML = "";
    renderHistory(); // same renderer as loadConversation: tool cards and one thinking block per turn

    // Re-send the last (edited) prompt to actually get a fresh AI reply
    // for it — resendLastUserTurn() below does the network round trip
    // using the same code path sendMessage() uses, just skipping the
    // "append a new user bubble" step since it's already rendered above.
    resendLastUserTurn();
  };

  /**
   * Re-checks AI Helper eligibility and refreshes both the input's
   * enabled/disabled state and — if the conversation is still empty — the
   * placeholder label. Called by ai-agent.js when the Settings tab saves
   * or clears an API key, so switching from Settings back to Chat (in the
   * same modal-open session, thanks to B7's panel reuse) reflects the
   * change immediately rather than needing a fresh page load.
   */
  panel.refreshAvailability = function refreshAvailability() {
    updateAvailabilityGate();
    refreshModelBarOptions();
    // The empty state wipes the messages area, so the chips are rebuilt right after it.
    refreshEmptyState({ historyLength: history.length, renderEmptyState, renderSuggestions });
  };

  panel.clearTyping = function clearTyping() {
    typingController.clear();
  };

  panel.abortGeneration = function abortGeneration() {
    abortCurrentTurn("تم إيقاف الرد.");
  };

  panel.onGeneratingChange = function onGeneratingChange(fn) {
    generatingListeners.add(fn);
    return () => generatingListeners.delete(fn);
  };

  panel.isGenerating = function isGeneratingStatus() {
    return isGenerating;
  };

  // Offer to resume the newest chat of this page if a refresh cut its turn off. Never resumes on its own.
  void listConversations(pageKey)
    .then(async (list) => {
      const newest = [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      const found = newest && (await findResumable([newest]));
      if (!found || history.length || isGenerating) return;
      showResumeBanner(() => {
        panel.loadConversation(found);
        resumeInterrupted();
      }, found.id);
    })
    .catch(() => {});

  panel.stopSpeaking = function stopSpeakingAction() {
    stopSpeaking();
  };

  return panel;
}
