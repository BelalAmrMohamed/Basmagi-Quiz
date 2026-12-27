// =============================================================================
// public/src/components/ai-agent/ai-agent-attach-launcher.js
// PHASE 2c: shared "اسأل الباشـمبصمج" entry-point helper. Every card/tooltip
// that wants an "ask the assistant about this" button calls
// openAIAgentWithAttachment() from here rather than each reimplementing its
// own resolve-then-open logic.
//
// Two distinct data sources this resolves against:
//   - User-created quizzes/folders/courses: live entirely in the browser's
//     localStorage (`basmagi_library`, one flat array, see
//     user-content-folders.js). Fully resolvable client-side — this module
//     builds a real summary (question count/types for a quiz, child counts
//     for a folder/course) from data already on hand.
//   - Server-hosted main-page courses/folders (see root-view.js, category-view.js): built from the
//     already-loaded category manifest, so the attachment carries the WHOLE tree — subfolders,
//     quizzes, lessons, notebooks and YouTube videos/playlists (core/platform-attachment.js).
//     The model reads the leaves on demand with fetch_attached_quiz / fetch_attached_lesson
//     (ai-agent-attachment-tools.js).
//
// Deliberately NOT importing quiz-schema/storage helpers into
// ai-agent-chat.js itself (see that file's own header comment on staying
// "takes everything via options/attachments") — all of that lookup work
// happens here instead, and only the resolved
// {kind, id, title, summary, source} shape crosses into the chat panel via
// panel.addPendingAttachment().
// =============================================================================

import { loadAIAgentModule } from "./ai-agent-lazy.js";
import { isYoutubeAttachment } from "./core/youtube-attachment.js";
import { createUnsupportedToolError } from "./ai-agent-panel-options.js";
import { HOME_TOOL_NAMES } from "./ai-agent-page-tools.js";
import { ATTACHMENT_TOOLS } from "./core/turn-runner.js";
import { HOME_PAGE_SUGGESTED_PROMPTS, CONTAINER_ATTACHMENT_SUGGESTED_PROMPTS } from "./ai-agent-suggested-prompts.js";
import {
  resolveUserItemById,
  readUserContent,
  buildUserRootAttachment,
} from "./ai-agent-item-lookup.js";
import { handleAttachmentToolCall } from "./ai-agent-attachment-tools.js";

/**
 * Resolves a user-created quiz/folder/course id (from `basmagi_library`) into
 * the {kind, id, title, summary, source} shape panel.addPendingAttachment
 * expects. Returns null if the id can't be found (e.g. stale reference —
 * deleted since the card was rendered), so callers can no-op rather than
 * attach a broken reference. Thin re-export of
 * ai-agent-item-lookup.js's resolveUserItemById — see that module's own
 * header comment for why the actual lookup logic lives there instead of
 * here (Phase 4's `/`/`@` menu needs the same lookup without pulling in
 * this file's own ai-agent.js dependency).
 * @param {string} id
 * @returns {{kind: "quiz"|"course"|"folder", id: string, title: string, summary: string, source: "local"} | null}
 */
export function resolveUserItemAttachment(id) {
  return resolveUserItemById(id);
}

// The platform attachment builders live in core/platform-attachment.js (pure, no DOM) so the `@` menu
// and the read-only tools can use them without importing this file. Re-exported for the card buttons.
export {
  buildPlatformCourseAttachment,
  buildPlatformFolderAttachment,
  buildPlatformQuizAttachment,
  buildPlatformLessonAttachment,
  buildPlatformYoutubeAttachment,
  buildPlatformNotebookAttachment,
} from "./core/platform-attachment.js";

export function buildUserRootAttachmentForAskAi() {
  return buildUserRootAttachment(readUserContent());
}

/**
 * Opens the AI Agent modal (pageKey: "home", matching the home page's own
 * createAIAgentFab configuration — see user-content-view.js) with the
 * given platform-item attachment pre-attached, ready for the user to type
 * a prompt and send. Never auto-sends (see panel.addPendingAttachment's
 * own doc comment) — the user stays in control of when/whether to
 * actually send.
 *
 * Deliberately mirrors "home" pageKey's system prompt but only enables
 * `fetch_attached_quiz` plus the three read-only lookup tools
 * (search_library/parse_item_info/get_user_activity, via
 * ai-agent-readonly-tools.js) — never the write-side actions
 * (create_quiz/edit_quiz/delete_quiz/create_folder/create_course/
 * move_item). Those depend on live folder-tree context
 * (buildFolderTreeContextPrompt) that's private to user-content-view.js
 * and not safely reconstructable from a card/tooltip click handler
 * without real risk of circular imports or stale/wrong tool wiring — see
 * this module's own header comment. The read-only tools have no such
 * dependency (they're pure lookups against already-shared, DOM-free
 * modules), and are needed here because this panel shares pageKey "home"
 * — and therefore HOME_PAGE_SYSTEM_PROMPT, which tells the model these
 * tools exist — with the main home-page panel; the user types free-text
 * search queries into this launcher too, so it must be able to actually
 * answer them rather than throw "Unknown attachment tool".
 * @param {{kind: "quiz"|"course"|"folder", id: string, title: string, summary?: string, source: "local"|"platform"}} attachment
 * @param {{defaultSystemPrompt?: string, placeholder?: string}} [pageOptions] -
 *   HOME_PAGE_SYSTEM_PROMPT/placeholder, passed by the caller (see
 *   ai-agent-default-prompts.js) so this module doesn't need its own
 *   import of page-specific prompt text.
 */
export async function openAIAgentWithAttachment(attachment, pageOptions = {}) {
  if (!attachment) return;
  // The agent UI is downloaded on first use (see ai-agent-lazy.js).
  const { openAIAgentModal, getChatPanelForPageKey } = await loadAIAgentModule();

  // Same tool handlers as the «محتواي» agent; started now so the folder-tree context is ready by the first send.
  let homeTools = null;
  const homeToolsPromise = import("../../features/home/user-content-view.js")
    .then((m) => { homeTools = m; return m; })
    .catch((err) => { console.error("[ai-agent] could not load the home tools", err); return null; });

  const options = {
    pageKey: "home",
    // Transient options: if the real «محتواي» panel already exists (or opens
    // later) its own options win — see ai-agent-panel-options.js.
    launcher: true,
    suggestedPrompts: attachment.kind === "folder" || attachment.kind === "course" ? CONTAINER_ATTACHMENT_SUGGESTED_PROMPTS : HOME_PAGE_SUGGESTED_PROMPTS,
    enableFileUpload: true,
    enableTools: true,
    // This panel shares pageKey "home" with the main home-page panel, so
    // it also shares HOME_PAGE_SYSTEM_PROMPT (see getSystemPrompt in
    // ai-agent-settings.js — the persisted per-pageKey prompt, which every
    // caller of openAIAgentWithAttachment sets to HOME_PAGE_SYSTEM_PROMPT,
    // or falls back to the same stored "home" prompt if unset). That
    // prompt already tells the model search_library/parse_item_info/
    // get_user_activity exist — the user types free-text search queries
    // into this launcher, so it needs to actually be able to answer them,
    // not just fetch_attached_quiz. See ai-agent-readonly-tools.js for the
    // shared handlers (same ones the home-page panel uses).
    // The cached "home" panel is built from whichever launcher opens first and is reused by every
    // later one, so it must NOT be limited to this attachment: it gets the full «محتواي» tool set.
    toolNames: HOME_TOOL_NAMES,
    contextPrompt: () => homeTools?.getHomeFolderTreePrompt?.() || "",
    onToolCall: async (toolCall, ctx) => {
      // Everything except the per-attachment readers goes to the «محتواي» handler (loaded on demand).
      if (!ATTACHMENT_TOOLS.includes(toolCall?.name)) {
        const home = homeTools || await homeToolsPromise;
        if (!home?.handleHomeToolCall) throw createUnsupportedToolError(toolCall?.name);
        return home.handleHomeToolCall(toolCall, ctx);
      }
      if (isYoutubeAttachment(attachment)) throw createUnsupportedToolError(toolCall?.name);
      // Folders/courses: the model reads any quiz, lesson or notebook listed in their tree.
      return handleAttachmentToolCall(toolCall, attachment, ctx);
    },
    ...pageOptions,
  };

  openAIAgentModal(options, null);
  // openAIAgentModal builds (or reuses) the "home" pageKey's cached panel
  // synchronously before returning, so it's available immediately via
  // getChatPanelForPageKey — no need to await/poll for it.
  //
  // The "home" panel is cached and built from whoever opens it first. The
  // `launcher: true` flag above makes these options transient: the page's
  // own FAB options replace them on its next open (ai-agent.js ->
  // resolvePanelOptions), and they never downgrade an existing panel.
  const panel = getChatPanelForPageKey("home");
  if (panel && typeof panel.addPendingAttachment === "function") {
    panel.setAttachmentToolHandler?.(options.onToolCall);
    panel.addPendingAttachment(attachment);
  }
}
