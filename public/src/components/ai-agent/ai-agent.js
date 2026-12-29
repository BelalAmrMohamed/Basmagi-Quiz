// =============================================================================
// public/src/components/ai-agent/ai-agent.js
// Modular "AI Helper" widget, shown inside a modal opened from a floating
// action button (FAB), rather than inlined into the page's DOM.
// Framework-free, self-contained, and page-agnostic: pass everything it
// needs via the `options` object rather than reaching for globals, so the
// same createAIAgentFab() call works from both the "محتواي" view
// (user-content-view.js) and result.html.
//
// Usage:
//   import { createAIAgentFab } from "../../components/ai-agent/ai-agent.js";
//   const fab = createAIAgentFab({
//     contextPrompt: "المستخدم يسأل عن نتيجة امتحان مادة الفيزياء...", // optional
//     placeholder: "اسأل عن نتيجتك...", // optional
//   });
//   someContainer.appendChild(fab);
//
// Requires the host page to link ai-agent.css (see download-quiz-modal.css
// for the existing pattern of a static <link> tag per page). That's the
// ONLY prerequisite import — this component is fully self-contained: its
// own modal overlay/card/header/close-button chrome and its own anchored-
// dropdown popover engine (ai-agent-dropdown.js) both live inside
// ai-agent/, rather than reusing features/home's .modal-overlay/.modal-card
// (index.css) or openItemDropdownMenu (item-dropdown-menu.js) the way this
// component used to. See ai-agent.css's own header comment and
// ai-agent-dropdown.js's header comment for the full rationale — in short,
// the old approach only rendered correctly on pages that happened to also
// load those other stylesheets/modules, which wasn't true of every page
// (lesson.html and create-lesson.html didn't load
// features/home/item-dropdown-menu.css, so the agent's small popovers
// rendered unstyled there).
//
// PHASE 6 (this version): the old three-tab (Chat/History/Settings)
// switcher is gone. The chat panel is now the ONLY panel inside
// .ai-agent-body — there is nothing to switch between anymore. The
// sidebar (previously a desktop-only extra alongside the tabs) is now the
// single navigation surface everywhere:
//   - Desktop (>=901px, DESKTOP_BREAKPOINT_QUERY below): a permanent
//     left-hand column (RTL: sidebar visually on the left, chat on the
//     right) showing New Chat / settings (gear) / the full, scrollable
//     conversation history (createHistoryPanel, reused directly — see its
//     own header comment) — not a short 5-item "recents" list anymore.
//   - Mobile (<901px): the sidebar is an off-canvas side drawer opened by
//     the same collapse control used by the desktop sidebar.
// Settings (previously its own tab, then a stacked modal) now opens from the gear
// button in the sidebar as a view INSIDE the agent window (see openSettingsView below).
// =============================================================================

import { closePreviewPane } from "./ai-agent-preview-pane.js";
import { createChatPanel } from "./ai-agent-chat.js";
import { createSettingsPanel, getExportThinking, setExportThinking } from "./ai-agent-settings.js";
import { createPluginsPanel } from "./ai-agent-plugins.js";
import { pick } from "./core/ui-strings.js";
import { createHistoryPanel } from "./ai-agent-history.js";
import { openAgentDropdown } from "./ai-agent-dropdown.js";
import { createAgentWindow, openWindowLayer } from "./ai-agent-window.js";
import { enterAgentUrl, leaveAgentUrl, consumeMaximizedOpen } from "./ai-agent-route.js";
import { resolvePanelOptions } from "./ai-agent-panel-options.js";
import { openTelegramBotModal, TELEGRAM_PLANE_ICON_SVG } from "../telegram-bot-card/telegram-bot-card.js";
import { ensureStylesheet } from "../../shared/lazy-css.js";

const SPARKLE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/></svg>`;
const NEW_CHAT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M12 7v6" /><path d="M9 10h6" /></svg>`;
const COPY_CONVO_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></svg>`;
const CHECK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const DOWNLOAD_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>`;
const COPY_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
const SETTINGS_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
const PLUGINS_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>`;
// The following three mirror side-menu.js's own collapsed-favicon/
// collapse-button icons exactly (same paths, same lucide icons:
// panel-right-open / panel-left / panel-left-open) — see side-menu.css's
// .sidebar-favicon/.sidebar-collapse-btn hover-crossfade rules, which
// .ai-agent-sidebar-favicon/.ai-agent-sidebar-collapse-btn in ai-agent.css
// replicate for these same three icons.
const SIDEBAR_EXPAND_HOVER_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="ai-agent-sidebar-expand-icon" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/></svg>`;
const SIDEBAR_COLLAPSE_DEFAULT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-default"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg>`;
const SIDEBAR_COLLAPSE_HOVER_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-hover" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/><path d="m10 15-3-3 3-3"/></svg>`;
// (<=900px "expand" toggle icons): 
const SIDEBAR_EXPAND_DEFAULT_ICON_SVG_TOGGLE = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-default"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>`;
const SIDEBAR_EXPAND_HOVER_ICON_SVG_TOGGLE = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-hover" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/></svg>`;

const DESKTOP_BREAKPOINT_QUERY = "(min-width: 901px)";

/**
 * Builds the widget content (just the chat panel + sidebar now — see this
 * file's own top-of-file PHASE 6 comment) — the part that lives inside the
 * modal card. Kept separate from the FAB/modal chrome so it can still be
 * embedded directly if a future page wants that instead.
 * @param {object} [options]
 * @returns {HTMLElement}
 */
function buildWidgetContent(options = {}, existingChatPanel = null, branchHandlerRef = null) {
  const widget = document.createElement("div");
  widget.className = "ai-agent-widget";

  const pageKey = options.pageKey || "default";

  // ── Row wrapper: sidebar + .ai-agent-body ──
  // A flex row on desktop (see .ai-agent-desktop-layout .ai-agent-row in
  // ai-agent.css) so the sidebar and the chat panel sit side by side;
  // stacked on mobile, where the sidebar is off-canvas instead (see
  // .ai-agent-sidebar--mobile-open).
  const row = document.createElement("div");
  row.className = "ai-agent-row";
  widget.appendChild(row);

  const body = document.createElement("div");
  body.className = "ai-agent-body";
  row.appendChild(body);

  // `chatPanelSlot` is a one-element indirection layer so branching (see
  // handleBranch below, wired to the Edit-user-prompt flow in
  // ai-agent-chat.js) can swap in a genuinely new chat panel instance —
  // with its own fresh conversationId/history — without this whole widget
  // needing to be torn down and rebuilt. Everything that needs "the
  // current chat panel" (the sidebar's history list/New Chat/Copy
  // Conversation buttons) reads chatPanelSlot.current rather than closing
  // over one fixed panel reference, since that reference itself changes
  // on a branch.
  const chatPanelSlot = {
    current:
      existingChatPanel ||
      createChatPanel({
        ...options,
        onBranchConversation: handleBranch,
        onHistoryChanged: refreshHistoryHighlights,
      }),
  };
  chatPanelSlot.current.classList.add("active");

  // See getOrCreateChatPanel's own onBranchConversation-forwarding
  // comment below: a REUSED existingChatPanel was built on some earlier
  // modal open, whose onHistoryChanged (if any) closes over that open's
  // now-stale historyPanel. Point the same per-pageKey ref this widget
  // forwards onBranchConversation through at THIS open's
  // refreshHistoryHighlights too, so a save from a reused panel still
  // reaches the currently-open modal's history/sidebar.
  if (branchHandlerRef) branchHandlerRef.onHistoryChanged = refreshHistoryHighlights;

  // PHASE 6: the full history list — previously the separate "History"
  // tab's own panel, shown only when that tab was active. Now reused
  // directly as the sidebar's always-visible list (see createHistoryPanel's
  // own updated header comment) — there's no more capped 5-item "recents"
  // rendering duplicated alongside it; this IS the recents list, just
  // uncapped and scrollable.
  const historyPanel = createHistoryPanel({
    pageKey,
    // Selecting a past conversation loads it straight into the (single,
    // reused) chat panel instance — mirrors how e.g. ChatGPT's history
    // sidebar reopens a thread into the same chat view rather than
    // spawning a separate one. On mobile, also closes the off-canvas
    // sidebar sheet so the user lands back on the chat immediately
    // instead of having to dismiss the sheet themselves.
    onSelect: (conversation) => {
      if (conversation.id !== chatPanelSlot.current.getConversationId?.()) closePreviewPane(chatPanelSlot.current);
      chatPanelSlot.current.loadConversation(conversation);
      closeMobileSidebarSheet();
    },
    // Always reads chatPanelSlot.current (not a fixed panel reference)
    // so this stays correct across handleBranch swapping in a new panel
    // instance — see the chatPanelSlot doc comment above.
    getActiveConversationId: () =>
      typeof chatPanelSlot.current.getConversationId === "function"
        ? chatPanelSlot.current.getConversationId()
        : null,
  });
  historyPanel.classList.add("ai-agent-sidebar-history-panel");

  body.appendChild(chatPanelSlot.current);

  // Re-renders the sidebar's history list (the one place a saved
  // conversation now shows up — see PHASE 6 comment above) so its
  // "currently active" highlight (see ai-agent-history.js's
  // getActiveConversationId) follows whatever the chat panel has open
  // right now. Passed as chat panels' onHistoryChanged — fired after
  // every save, new-chat, and loadConversation (see ai-agent-chat.js).
  function refreshHistoryHighlights() {
    historyPanel.refresh();
    refreshCopyButtonState();
    refreshNewChatButtonState();
  }

  /**
   * Handles Submit from the Edit-user-prompt flow (see
   * enterEditMode/onBranchConversation in ai-agent-chat.js): spins up a
   * brand new chat panel instance seeded with the branch's truncated
   * history, swaps it into both this widget's DOM (replacing the old chat
   * panel node) and the module-level per-pageKey cache (so it's what
   * reopening the AI Helper later reuses) — a NEW panel rather than the
   * existing one, since the whole point of branching is a separate
   * conversation that leaves the one being edited from untouched (see
   * ai-agent-chat.js's own onBranchConversation doc for the full
   * rationale).
   * @param {{messages: Array<object>, createdAt: number}} branch
   */
  function handleBranch(branch) {
    const newPanel = createChatPanel({
      ...options,
      onBranchConversation: branchHandlerRef
        ? (b) => branchHandlerRef.current?.(b)
        : handleBranch,
      onHistoryChanged: refreshHistoryHighlights,
      onOpenSettings: () => branchHandlerRef?.onOpenSettings?.(),
    });
    body.replaceChild(newPanel, chatPanelSlot.current);
    chatPanelSlot.current = newPanel;
    chatPanelSlot.current.classList.add("active");
    setChatPanelForPageKey(pageKey, newPanel);
    newPanel.loadBranch(branch);
    relocateModelBar();
    refreshHistoryHighlights();
    closeMobileSidebarSheet();
  }

  // See buildWidgetContent's own onBranchConversation doc above: if this
  // widget was built around an `existingChatPanel` reused from
  // getOrCreateChatPanel(), that panel's onBranchConversation was set to
  // a forwarding proxy (branchHandlerRef) at creation time, since the
  // real handleBranch() couldn't exist yet back then. Point that proxy
  // at the real thing now that it does — this only matters for the very
  // first panel of a pageKey; every panel created after this point (via
  // handleBranch itself) already gets the real function directly.
  if (branchHandlerRef) branchHandlerRef.current = handleBranch;

  // ── Sidebar ──
  // PHASE 6: no longer desktop-only chrome hidden behind a media query at
  // the JS level — built unconditionally exactly as before (a live-resize
  // across the breakpoint stays a pure CSS reflow, see
  // .ai-agent-desktop-layout in ai-agent.css), but now ALSO reachable on
  // mobile as an off-canvas side drawer (see .ai-agent-sidebar--mobile-open
  // and openMobileSidebarSheet/closeMobileSidebarSheet below) rather than
  // being permanently hidden there. It is now the ONE navigation surface
  // on every breakpoint — there is no more tab strip anywhere to fall
  // back on.
  const sidebar = document.createElement("div");
  sidebar.className = "ai-agent-sidebar";

  // Retractable/extendable using the same mechanism as the app's Main
  // Side-Menu (see side-menu.js): a persisted boolean toggled via a
  // `collapsed` class + CSS width-variable swap. Mirrors side-menu.js's
  // three-element header exactly, not just its single collapse button:
  // (1) a collapsed-rail favicon button (own logo, shown only while
  // collapsed — clicking it expands), (2) an expanded-only header row
  // with the full wordmark + name (shown only while expanded, purely
  // decorative/branding — same as .sidebar-logo, not a click target),
  // and (3) an expanded-only collapse button inside that header row.
  // Uses its own localStorage key so it never collides with, or gets
  // overridden by, the main side-menu's persisted state — the two panels
  // are independent of one another. Collapse only ever applies on
  // desktop — see .ai-agent-sidebar--mobile-open's own rules in the CSS,
  // which force the sidebar fully expanded whenever it's shown as the
  // mobile bottom sheet regardless of this persisted state.
  const AI_AGENT_SIDEBAR_STORAGE_KEY = "ai_agent_sidebar_expanded";
  let sidebarCollapsed;
  try {
    sidebarCollapsed = localStorage.getItem(AI_AGENT_SIDEBAR_STORAGE_KEY) === "false";
  } catch {
    sidebarCollapsed = false;
  }

  const sidebarHeader = document.createElement("div");
  sidebarHeader.className = "ai-agent-sidebar-header";

  // (1) Collapsed-rail favicon — logo image + expand icon as two
  // siblings inside one button, crossfaded on hover via CSS (see
  // .ai-agent-sidebar-favicon-img / .ai-agent-sidebar-expand-icon in
  // ai-agent.css) — exactly side-menu.css's .sidebar-favicon pattern:
  // default state shows the logo, hover/focus swaps to the expand icon.
  // Only visible while collapsed (CSS); acts as the expand trigger.
  const sidebarFaviconBtn = document.createElement("button");
  sidebarFaviconBtn.type = "button";
  sidebarFaviconBtn.className = "ai-agent-sidebar-favicon";
  sidebarFaviconBtn.setAttribute("aria-label", "توسيع الشريط الجانبي");
  sidebarFaviconBtn.title = "توسيع الشريط الجانبي";
  sidebarFaviconBtn.innerHTML =
    '<img src="/assets/images/ai-agent.png" alt="الباشــمبصمج" class="ai-agent-sidebar-favicon-img">' +
    SIDEBAR_EXPAND_HOVER_ICON_SVG;

  // (2) Expanded header: full logo/name + (3) the collapse button —
  // grouped exactly like .sidebar-header/.sidebar-brand-link/
  // .sidebar-logo/.sidebar-collapse-btn in the main menu. The logo here
  // is presentational branding, not a link (the AI agent panel isn't a
  // page to navigate away to), so it's a plain div, not an <a>.
  const sidebarBrand = document.createElement("div");
  sidebarBrand.className = "ai-agent-sidebar-brand";
  sidebarBrand.innerHTML =
    '<img src="/assets/images/ai-agent.png" alt="" class="ai-agent-sidebar-brand-img">';

  // Collapse button: two icon siblings (default "panel-left" / hover
  // "panel-left-open" — same lucide icons and same crossfade mechanism
  // side-menu.css uses for #sidebarCollapseBtn) rather than one static
  // icon, matching the requested hover behavior exactly. Desktop-only —
  // The same control also opens and closes the mobile drawer.
  const sidebarCollapseBtn = document.createElement("button");
  sidebarCollapseBtn.type = "button";
  sidebarCollapseBtn.className = "ai-agent-sidebar-collapse-btn";
  sidebarCollapseBtn.setAttribute("aria-label", "طي الشريط الجانبي");
  sidebarCollapseBtn.title = "طي الشريط الجانبي";
  sidebarCollapseBtn.innerHTML = SIDEBAR_COLLAPSE_DEFAULT_ICON_SVG + SIDEBAR_COLLAPSE_HOVER_ICON_SVG;

  sidebarHeader.append(sidebarCollapseBtn, sidebarBrand, sidebarFaviconBtn);

  function applySidebarCollapsedState(collapsed, { persist = true } = {}) {
    sidebarCollapsed = collapsed;
    sidebar.classList.toggle("ai-agent-sidebar--collapsed", collapsed);
    sidebarCollapseBtn.setAttribute("aria-label", collapsed ? "توسيع الشريط الجانبي" : "طي الشريط الجانبي");
    sidebarCollapseBtn.title = collapsed ? "توسيع الشريط الجانبي" : "طي الشريط الجانبي";
    if (!persist) return;
    try {
      localStorage.setItem(AI_AGENT_SIDEBAR_STORAGE_KEY, String(!collapsed));
    } catch {
      // Non-fatal — collapse state just won't persist across reloads.
    }
  }

  // On narrower screens, make room while a file preview is open. The saved
  // preference is untouched and the sidebar comes back when the preview closes.
  let autoCollapsed = false;
  let previewOpen = false;
  new MutationObserver(() => {
    const open = widget.classList.contains("has-preview-pane");
    if (open === previewOpen) return;
    previewOpen = open;
    const desktop = widget.closest(".aiw-card")?.classList.contains("ai-agent-desktop-layout");
    if (open && desktop && !sidebarCollapsed && widget.clientWidth < 1400) {
      autoCollapsed = true;
      applySidebarCollapsedState(true, { persist: false });
    } else if (!open && autoCollapsed) {
      autoCollapsed = false;
      applySidebarCollapsedState(false, { persist: false });
    }
  }).observe(widget, { attributes: true, attributeFilter: ["class"] });

  sidebarCollapseBtn.addEventListener("click", () => {
    autoCollapsed = false;
    // Layout is decided by the window width when hosted in the AI window.
    const hostCard = widget.closest(".aiw-card");
    const inDesktop = hostCard
      ? hostCard.classList.contains("ai-agent-desktop-layout")
      : window.matchMedia?.(DESKTOP_BREAKPOINT_QUERY).matches;
    if (!inDesktop) return;
    applySidebarCollapsedState(!sidebarCollapsed);
  });
  // The favicon IS the dedicated expand trigger while collapsed (CSS
  // hides it entirely once expanded, same as .sidebar-favicon) — no
  // extra whole-rail click listener needed on top of it.
  sidebarFaviconBtn.addEventListener("click", () => {
    applySidebarCollapsedState(false);
  });

  sidebar.appendChild(sidebarHeader);
  applySidebarCollapsedState(sidebarCollapsed);

  const sidebarNewChatBtn = document.createElement("button");
  sidebarNewChatBtn.type = "button";
  sidebarNewChatBtn.className = "ai-agent-sidebar-btn";
  sidebarNewChatBtn.innerHTML = `${NEW_CHAT_ICON_SVG}<span>محادثة جديدة</span>`;
  sidebarNewChatBtn.addEventListener("click", () => {
    if (sidebarNewChatBtn.disabled) return;
    closePreviewPane(chatPanelSlot.current);
    chatPanelSlot.current.startNewConversation();
    refreshCopyButtonState();
    refreshNewChatButtonState();
    closeMobileSidebarSheet();
  });

  const sidebarCopyBtn = document.createElement("button");
  sidebarCopyBtn.type = "button";
  sidebarCopyBtn.className = "ai-agent-sidebar-btn";
  sidebarCopyBtn.innerHTML = `${COPY_CONVO_ICON_SVG}<span>تصدير المحادثة</span>`;
  sidebarCopyBtn.setAttribute("aria-haspopup", "menu");
  sidebarCopyBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (sidebarCopyBtn.disabled) return;
    openAgentDropdown(sidebarCopyBtn, (menu, closeMenu) => {
      menu.classList.add("ai-agent-export-menu");
      const title = document.createElement("div");
      title.className = "ai-agent-export-menu-title";
      title.textContent = "تصدير المحادثة";
      menu.appendChild(title);
      // Opt-in: include the thinking (one block per turn) in the export. Off by default; remembered.
      const thinkingToggle = document.createElement("label");
      thinkingToggle.className = "ai-agent-export-toggle";
      const thinkingCheck = document.createElement("input");
      thinkingCheck.type = "checkbox";
      thinkingCheck.checked = getExportThinking();
      thinkingCheck.addEventListener("click", (toggleEvent) => toggleEvent.stopPropagation());
      thinkingCheck.addEventListener("change", () => setExportThinking(thinkingCheck.checked));
      const thinkingText = document.createElement("span");
      thinkingText.textContent = pick({ ar: "تضمين التفكير", en: "Include thinking" });
      thinkingToggle.append(thinkingCheck, thinkingText);
      thinkingToggle.addEventListener("click", (toggleEvent) => toggleEvent.stopPropagation());
      menu.appendChild(thinkingToggle);
      [
        ["md", "MD", "Markdown منسّق", "copy"],
        ["html", "HTML", "عرض غني مع التنسيق", "copy-html"],
        ["json", "JSON", "نسخة بيانات منظمة", "copy-json"],
        ["pdf", "PDF", "مستند جاهز للطباعة", null],
      ].forEach(([format, label, description, copyFormat]) => {
        const row = document.createElement("div");
        row.className = "ai-agent-export-menu-item";
        row.setAttribute("role", "group");
        const formatIcon = document.createElement("span");
        formatIcon.className = `ai-agent-export-format-icon ai-agent-export-format-icon--${format}`;
        formatIcon.textContent = label;
        const copy = document.createElement("div");
        copy.className = "ai-agent-export-menu-copy";
        copy.innerHTML = `<strong>${label}</strong><span>${description}</span>`;
        const actions = document.createElement("span");
        actions.className = "ai-agent-export-menu-actions";
        const download = document.createElement("button");
        download.type = "button";
        download.className = "ai-agent-export-action";
        download.title = `تنزيل ${label}`;
        download.setAttribute("aria-label", `تنزيل بصيغة ${label}`);
        download.innerHTML = DOWNLOAD_ICON_SVG;
        download.addEventListener("click", async (optionEvent) => {
          optionEvent.stopPropagation();
          closeMenu();
          await chatPanelSlot.current.exportConversation(format);
        });
        actions.appendChild(download);
        if (copyFormat) {
          const copyButton = document.createElement("button");
          copyButton.type = "button";
          copyButton.className = "ai-agent-export-action";
          copyButton.title = `نسخ ${label}`;
          copyButton.setAttribute("aria-label", `نسخ بصيغة ${label}`);
          copyButton.innerHTML = COPY_ICON_SVG;
          copyButton.addEventListener("click", async (optionEvent) => {
            optionEvent.stopPropagation();
            const ok = await chatPanelSlot.current.exportConversation(copyFormat);
            if (ok) {
              copyButton.classList.add("is-copied");
              copyButton.innerHTML = CHECK_ICON_SVG;
              setTimeout(() => {
                copyButton.classList.remove("is-copied");
                copyButton.innerHTML = COPY_ICON_SVG;
              }, 1400);
            }
          });
          actions.appendChild(copyButton);
        }
        row.append(formatIcon, copy, actions);
        menu.appendChild(row);
      });
    });
  });

  // Disables (visually + functionally) the "نسخ المحادثة" button whenever
  // the active panel has no messages yet — a brand new/empty chat has
  // nothing to copy. Reuses panel.hasMessages() (ai-agent-chat.js), the
  // same history.length signal that already drives the corner "new
  // chat"/"export chat" icon buttons' own visibility, so this stays in
  // sync with them for free. Called from refreshHistoryHighlights (fired
  // after every send/new-chat/loadConversation/branch — see that
  // function's own doc comment) plus once below at initial mount, rather
  // than needing a dedicated push callback threaded through every panel.
  function refreshCopyButtonState() {
    const hasMessages =
      typeof chatPanelSlot.current.hasMessages === "function"
        ? chatPanelSlot.current.hasMessages()
        : true;
    sidebarCopyBtn.disabled = !hasMessages;
    sidebarCopyBtn.classList.toggle("ai-agent-sidebar-btn--disabled", !hasMessages);
  }
  refreshCopyButtonState();

  // Mirrors refreshCopyButtonState just above, but inverted: "محادثة
  // جديدة" starts a fresh, empty conversation, so it's redundant (and
  // would just silently no-op) when the active panel is ALREADY a new,
  // empty chat — i.e. exactly when sidebarCopyBtn is disabled for having
  // nothing to export. Same hasMessages() signal, same refresh hook.
  function refreshNewChatButtonState() {
    const hasMessages =
      typeof chatPanelSlot.current.hasMessages === "function"
        ? chatPanelSlot.current.hasMessages()
        : true;
    sidebarNewChatBtn.disabled = !hasMessages;
    sidebarNewChatBtn.classList.toggle("ai-agent-sidebar-btn--disabled", !hasMessages);
  }
  refreshNewChatButtonState();

  sidebar.appendChild(sidebarNewChatBtn);
  sidebar.appendChild(sidebarCopyBtn);

  // Settings (gear) button: opens the settings view inside the agent window
  // (see openSettingsView below); focus returns here when it closes.
  const sidebarSettingsBtn = document.createElement("button");
  sidebarSettingsBtn.type = "button";
  sidebarSettingsBtn.className = "ai-agent-sidebar-btn";
  sidebarSettingsBtn.innerHTML = `${SETTINGS_ICON_SVG}<span>الإعدادات</span>`;
  sidebarSettingsBtn.addEventListener("click", () => {
    openSettingsView(sidebarSettingsBtn, options, () => {
      // Settings can change the provider or the saved API key — refresh the chat
      // panel's availability gate and model bar right away.
      if (typeof chatPanelSlot.current.refreshAvailability === "function") {
        chatPanelSlot.current.refreshAvailability();
      }
    }, sidebarSettingsBtn);
  });
  sidebar.appendChild(sidebarSettingsBtn);

  const sidebarPluginsBtn = document.createElement("button");
  sidebarPluginsBtn.type = "button";
  sidebarPluginsBtn.className = "ai-agent-sidebar-btn";
  sidebarPluginsBtn.innerHTML = `${PLUGINS_ICON_SVG}<span>الإضافات والمهارات</span>`;
  sidebarPluginsBtn.addEventListener("click", () => {
    openPluginsView(sidebarPluginsBtn, sidebarPluginsBtn);
  });
  sidebar.appendChild(sidebarPluginsBtn);

  // ── Telegram bot button (opens QR/link modal) ──
  const sidebarTelegramBtn = document.createElement("button");
  sidebarTelegramBtn.type = "button";
  sidebarTelegramBtn.className = "ai-agent-sidebar-btn ai-agent-sidebar-btn--telegram";
  sidebarTelegramBtn.innerHTML = `${TELEGRAM_PLANE_ICON_SVG}<span>بوت تيليجرام</span>`;
  sidebarTelegramBtn.title = "فتح ومسح رمز بوت تيليجرام";
  sidebarTelegramBtn.setAttribute("aria-label", "بوت تيليجرام — فتح ومسح رمز QR");
  sidebarTelegramBtn.addEventListener("click", () => {
    openTelegramBotModal();
    closeMobileSidebarSheet();
  });
  sidebar.appendChild(sidebarTelegramBtn);

  // ── Model selector slot ──
  // Holds whichever chat panel's own `.modelBarEl` (see createChatPanel
  // in ai-agent-chat.js) is currently active, moved here from its default
  // spot above the chat panel's input row — see the "Sidebar Integration"
  // requirement: the bar used to render full-panel-width above the input
  // row, which read as an oversized dropdown in the wrong place. A slot
  // (rather than reparenting once) because branching (handleBranch above)
  // swaps in a brand NEW panel with its OWN new modelBarEl each time —
  // relocateModelBar() re-does the move whenever the active panel changes.
  const modelBarSlot = document.createElement("div");
  modelBarSlot.className = "ai-agent-sidebar-model-slot";
  sidebar.appendChild(modelBarSlot);

  function relocateModelBar() {
    const bar = chatPanelSlot.current?.modelBarEl;
    if (bar && bar.parentElement !== modelBarSlot) {
      modelBarSlot.appendChild(bar);
    }
  }
  relocateModelBar();

  sidebar.appendChild(historyPanel);
  historyPanel.classList.add("active");
  historyPanel.refresh();

  row.insertBefore(sidebar, body);

  // ── Mobile off-canvas drawer open/close ──
  // Exposed on `widget` so openAIAgentModal's sidebar control (built once
  // per modal open, outside this function) can drive it without reaching
  // into this closure's internals directly.
  function openMobileSidebarSheet() {
    sidebar.classList.remove("ai-agent-sidebar--collapsed");
    sidebar.classList.add("ai-agent-sidebar--mobile-open");
    if (mobileBackdrop) mobileBackdrop.classList.add("ai-agent-mobile-backdrop--visible");
    widget.dispatchEvent(new CustomEvent("aiagent:sidebar", { detail: { open: true } }));
  }
  function closeMobileSidebarSheet() {
    sidebar.classList.remove("ai-agent-sidebar--mobile-open");
    sidebar.classList.toggle("ai-agent-sidebar--collapsed", sidebarCollapsed);
    if (mobileBackdrop) mobileBackdrop.classList.remove("ai-agent-mobile-backdrop--visible");
    widget.dispatchEvent(new CustomEvent("aiagent:sidebar", { detail: { open: false } }));
  }
  widget.openMobileSidebarSheet = openMobileSidebarSheet;
  widget.closeMobileSidebarSheet = closeMobileSidebarSheet;

  // Backdrop — dim overlay behind the open mobile sheet, closing on
  // click, same standard drawer/sheet pattern the main site's side-menu
  // already implements (see side-menu.js's own backdrop listener).
  // Appended to `widget` (not <body>) so it's scoped to, and torn down
  // with, this specific widget instance rather than needing separate
  // cleanup wiring — .ai-agent-modal-card's own stacking context keeps it
  // correctly layered above the chat panel and below the sidebar sheet
  // (see the CSS z-index rules).
  const mobileBackdrop = document.createElement("div");
  mobileBackdrop.className = "ai-agent-mobile-backdrop";
  mobileBackdrop.addEventListener("click", closeMobileSidebarSheet);
  widget.appendChild(mobileBackdrop);

  return widget;
}

// Per-pageKey cache of the live chat panel instance, so the "current chat"
// (in-progress or just-loaded-from-history conversation) survives closing
// and reopening the AI Helper modal, as long as the user hasn't left the
// page/site. Deliberately module-level (outside any single modal's DOM/
// closures) rather than tied to the modal element itself, since the modal
// is fully destroyed (`modal.remove()`) on every close — see
// openAIAgentModal below. In-memory only (not sessionStorage): cleared on
// an actual page reload, which matches the literal "didn't leave the
// page" requirement without the extra complexity of serializing/restoring
// chat DOM state across reloads.
const chatPanelsByPageKey = new Map();

// One forwarding ref per pageKey, created together with that pageKey's
// first chat panel and reused for the panel's entire lifetime (including
// across modal close+reopen) — see getOrCreateChatPanel's own comment.
// Deliberately a SEPARATE map from chatPanelsByPageKey (rather than e.g.
// bundling {panel, ref} into one entry) so existing reads of
// chatPanelsByPageKey.get(key) elsewhere don't need to change shape.
const branchHandlerRefsByPageKey = new Map();

function getOrCreateChatPanel(options) {
  const key = options.pageKey || "default";
  let chatPanel = chatPanelsByPageKey.get(key);
  if (!chatPanel) {
    let ref = branchHandlerRefsByPageKey.get(key);
    if (!ref) {
      ref = { current: null, onHistoryChanged: null, onOpenSettings: null };
      branchHandlerRefsByPageKey.set(key, ref);
    }
    chatPanel = createChatPanel({
      ...options,
      onBranchConversation: (branch) => ref.current?.(branch),
      onHistoryChanged: () => ref.onHistoryChanged?.(),
      onOpenSettings: () => ref.onOpenSettings?.(),
    });
    chatPanelsByPageKey.set(key, chatPanel);
  }
  return chatPanel;
}

function getBranchHandlerRef(pageKey) {
  const key = pageKey || "default";
  let ref = branchHandlerRefsByPageKey.get(key);
  if (!ref) {
    ref = { current: null, onHistoryChanged: null, onOpenSettings: null };
    branchHandlerRefsByPageKey.set(key, ref);
  }
  return ref;
}

export function getChatPanelForPageKey(key) {
  return chatPanelsByPageKey.get(key || "default") || null;
}

// Lets handleBranch() (see buildWidgetContent above) swap the cached panel
// for a given pageKey to the freshly-created branch panel, so a later
// modal close+reopen resumes from the branch, not from the (now
// superseded) panel it was created from.
function setChatPanelForPageKey(key, chatPanel) {
  chatPanelsByPageKey.set(key || "default", chatPanel);
}

// Settings open INSIDE the agent window as a layer over the chat area (see
// openWindowLayer in ai-agent-window.js): the title bar keeps working, the chat panel
// underneath is untouched (a running generation continues), Esc / the back button
// close it and focus returns to `returnFocus` (the gear button when it was the opener).
let activeSettingsLayer = null;
let activeSettingsPanel = null;
let activePluginsLayer = null;
let activePluginsPanel = null;

// Skill result cards, token tooltips and the composer menu ask for the panel through this event.
globalThis.window?.addEventListener?.("ai-agent:open-plugins", (event) => {
  const { anchor, ...target } = event.detail || {};
  // Cards, tooltips and menu rows can leave the DOM: fall back to the window itself.
  openPluginsView(anchor?.closest?.(".ai-agent-panel") || null, anchor, target);
});

function openPluginsView(anchor, returnFocus, target) {
  if (activePluginsLayer?.isOpen()) {
    activePluginsPanel?.showTarget?.(target);
    return activePluginsLayer;
  }
  let layer = null;
  const panel = createPluginsPanel({
    onBack: () => layer?.close(),
    target,
  });
  activePluginsPanel = panel;
  layer = openWindowLayer(anchor || activeWindow?.el, {
    content: panel,
    label: "المهارات والإضافات",
    variant: "slide",
    className: "aiw-layer--settings",
    initialFocus: panel.focusTarget,
    returnFocus,
    onClose: () => {
      activePluginsLayer = null;
    },
  });
  activePluginsLayer = layer;
  return layer;
}

// The composer menu opens a given settings section through this event.
globalThis.window?.addEventListener?.("ai-agent:open-settings", (event) => {
  const { anchor, section, onChange, ...options } = event.detail || {};
  openSettingsView(anchor?.closest?.(".ai-agent-panel") || null, options, onChange, anchor, section);
});

function openSettingsView(anchor, options, onChange, returnFocus, section) {
  if (activeSettingsLayer?.isOpen()) {
    if (section) activeSettingsPanel?.showSection?.(section);
    return activeSettingsLayer;
  }
  let layer = null;
  const panel = createSettingsPanel({
    pageKey: options.pageKey,
    defaultSystemPrompt: options.defaultSystemPrompt,
    // Fires when the provider or the saved key changes, so the chat's availability gate and
    // model bar follow immediately (they live outside the view).
    onKeyChanged: onChange,
    onBack: () => layer?.close(),
    section,
  });
  activeSettingsPanel = panel;
  layer = openWindowLayer(anchor || activeWindow?.el, {
    content: panel,
    label: "الإعدادات",
    variant: "slide",
    className: "aiw-layer--settings",
    initialFocus: panel.focusTarget,
    returnFocus,
    onClose: () => {
      activeSettingsLayer = null;
      if (typeof onChange === "function") onChange();
    },
  });
  activeSettingsLayer = layer;
  return layer;
}

// ── Window (replaces the old modal) ──────────────────────────────────────────
// The AI Agent now opens in a floating window (ai-agent-window.js) instead of
// a modal overlay: draggable, resizable, Aero-Snap, minimizable. Only ONE
// window exists at a time; opening again just restores/focuses it. While it
// exists (open, maximized or minimized) <body> has `ai-agent-window-open`,
// which hides every FAB (see ai-agent-window.css). The chat panel is cached
// per pageKey (see getOrCreateChatPanel), so a running prompt keeps running
// while the window is minimized — the pill shows a "working" animation.
let activeWindow = null;

// Injects the window's stylesheets and returns a promise that resolves once
// they have loaded (or failed / timed out: never blocks opening). The lazy
// loader (ai-agent-lazy.js) awaits this BEFORE the window is built, so the
// window's HTML never appears unstyled while its CSS is still downloading.
let agentStylesReady = null;
export function ensureAIAgentStyles() {
  if (!agentStylesReady) {
    const urls = [
      new URL("./ai-agent-window.css", import.meta.url).href,
      new URL("../../shared/rich-input/rich-input.css", import.meta.url).href,
    ];
    // On the home page, ai-agent.css is split out of home.css and loaded lazily here.
    if (document.querySelector('link[rel="stylesheet"][href*="/dist/home.css"]')) {
      urls.unshift("/dist/styles/ai-agent.css");
    }
    agentStylesReady = Promise.all(urls.map((href) => ensureStylesheet(href)));
  }
  return agentStylesReady;
}

export function isAIAgentWindowOpen() {
  return !!activeWindow;
}

export function openAIAgentModal(options, fab) {
  if (activeWindow) {
    activeWindow.reveal();
    return activeWindow;
  }
  ensureAIAgentStyles();

  const cachedChat = getChatPanelForPageKey(options.pageKey);
  // The page's own options win over a panel first built by the attach launcher.
  const refreshed = resolvePanelOptions(!!cachedChat, options);
  if (refreshed) cachedChat.updateOptions?.(refreshed);
  if (cachedChat && !cachedChat.isGenerating?.()) {
    cachedChat.clearTyping?.();
  }

  // See getOrCreateChatPanel's own doc comment: this ref (one per pageKey,
  // persisted across window close+reopen) lets the cached chat panel forward
  // Edit-user-prompt submissions to the CURRENT window's handleBranch().
  const branchHandlerRef = getBranchHandlerRef(options.pageKey);
  const chatPanel = getOrCreateChatPanel(options);
  branchHandlerRef.onOpenSettings = () => {
    openSettingsView(activeWindow?.el, options, () => {
      chatPanel.refreshAvailability?.();
    });
  };

  const widgetEl = buildWidgetContent(options, chatPanel, branchHandlerRef);

  // Wrapper keeps the .ai-agent-modal-card class so ai-agent.css's existing
  // descendant rules still apply; .aiw-card neutralises the card's own box.
  const card = document.createElement("div");
  card.className = "ai-agent-modal-card aiw-card";
  card.appendChild(widgetEl);

  const mobileSidebar = widgetEl.querySelector(".ai-agent-sidebar");
  const toggleBtns = () => [...win.el.querySelectorAll(".ai-agent-sidebar-collapse-btn, .aiw-sidebar-toggle")];

  const EXPAND_ICONS_HTML = `${SIDEBAR_EXPAND_DEFAULT_ICON_SVG_TOGGLE}${SIDEBAR_EXPAND_HOVER_ICON_SVG_TOGGLE}`;
  const COLLAPSE_ICONS_HTML = `${SIDEBAR_COLLAPSE_DEFAULT_ICON_SVG}${SIDEBAR_COLLAPSE_HOVER_ICON_SVG}`;

  function updateSidebarToggleIcon(open) {
    const toggleBtn = win?.el?.querySelector(".aiw-sidebar-toggle");
    if (!toggleBtn) return;
    toggleBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      toggleBtn.innerHTML = COLLAPSE_ICONS_HTML;
      toggleBtn.title = "طي الشريط الجانبي";
      toggleBtn.setAttribute("aria-label", "طي الشريط الجانبي");
    } else {
      toggleBtn.innerHTML = EXPAND_ICONS_HTML;
      toggleBtn.title = "فتح القائمة";
      toggleBtn.setAttribute("aria-label", "فتح القائمة");
    }
  }

  const isDesktopLayout = () => card.classList.contains("ai-agent-desktop-layout");

  function toggleMobileSidebar() {
    if (isDesktopLayout()) return;
    const open = !mobileSidebar?.classList.contains("ai-agent-sidebar--mobile-open");
    toggleBtns().forEach((b) => b.setAttribute("aria-expanded", String(open)));
    updateSidebarToggleIcon(open);
    if (open) widgetEl.openMobileSidebarSheet?.();
    else widgetEl.closeMobileSidebarSheet?.();
  }

  // Only the «محتواي» agent owns the /ai-agent address; the agents on the
  // result / create / lesson pages must never rewrite their page's URL.
  const syncsUrl = options.pageKey === "home";

  const win = createAgentWindow({
    title: "الباشــمبصمج",
    logoSrc: "/assets/images/ai-agent.png",
    toggleHtml: EXPAND_ICONS_HTML,
    content: card,
    onToggleSidebar: toggleMobileSidebar,
    onMaximizeChange: (maximized) => {
      if (!syncsUrl) return;
      if (maximized) enterAgentUrl();
      else leaveAgentUrl();
    },
    onResize: ({ compact }) => {
      // Desktop layout (permanent sidebar) is decided by the WINDOW width.
      card.classList.toggle("ai-agent-desktop-layout", !compact);
      if (!compact) widgetEl.closeMobileSidebarSheet?.();
    },
    onClose: () => {
      if (syncsUrl) leaveAgentUrl();
      const activeChat = getChatPanelForPageKey(options.pageKey);
      if (activeChat) {
        activeChat.stopSpeaking?.();
        if (!activeChat.isGenerating?.()) activeChat.clearTyping?.();
      }
      stopBusySync?.();
      activeWindow = null;
      if (fab) fab.style.display = "";
    },
  });
  activeWindow = win;
  updateSidebarToggleIcon(false);

  // The drawer's own collapse buttons (inside the sidebar) also close the
  // drawer in compact mode; keep every toggle's aria-expanded in sync.
  win.el.querySelectorAll(".ai-agent-sidebar-collapse-btn").forEach((btn) => {
    if (btn.classList.contains("aiw-sidebar-toggle")) return;
    btn.addEventListener("click", (event) => {
      if (isDesktopLayout()) return;
      event.stopPropagation();
      toggleMobileSidebar();
    });
  });
  // Internal closes (backdrop tap, picking a chat, new chat) bypass the
  // patched functions below, so keep the toggle icon in sync via an event.
  widgetEl.addEventListener("aiagent:sidebar", (e) => {
    const open = !!e.detail?.open;
    toggleBtns().forEach((b) => b.setAttribute("aria-expanded", String(open)));
    updateSidebarToggleIcon(open);
  });
  const originalCloseMobileSheet = widgetEl.closeMobileSidebarSheet;
  widgetEl.closeMobileSidebarSheet = function patchedCloseMobileSidebarSheet() {
    toggleBtns().forEach((b) => b.setAttribute("aria-expanded", "false"));
    updateSidebarToggleIcon(false);
    return originalCloseMobileSheet?.();
  };
  const originalOpenMobileSheet = widgetEl.openMobileSidebarSheet;
  widgetEl.openMobileSidebarSheet = function patchedOpenMobileSidebarSheet() {
    toggleBtns().forEach((b) => b.setAttribute("aria-expanded", "true"));
    updateSidebarToggleIcon(true);
    return originalOpenMobileSheet?.();
  };

  // Mirror "a prompt is running" onto the window so its minimized pill animates.
  const syncBusy = (busy) => win.setBusy(busy);
  syncBusy(!!chatPanel.isGenerating?.());
  const stopBusySync = chatPanel.onGeneratingChange?.(syncBusy);

  if (fab) fab.style.display = "none";
  // Deep link (/ai-agent): start maximized. (No-op on phones, which already are.)
  if (syncsUrl && consumeMaximizedOpen() && !win.isMaximized()) win.toggleMaximize();
  return win;
}

export { openAIAgentModal as openAIAgentWindow };

/**
 * Creates the floating action button that opens the AI Helper modal.
 * Mount this once per page (e.g. appended to the view container) rather
 * than inlining the widget itself into the page flow.
 * @param {object} [options]
 * @param {string} [options.contextPrompt]
 * @param {string} [options.placeholder]
 * @param {"home"|"result"|"create"} [options.pageKey] - keys per-page system-prompt storage
 * @param {string} [options.defaultSystemPrompt] - page-specific default system prompt
 * @param {boolean} [options.enableTools] - whether the chat may call tools (e.g. create_quiz)
 * @param {string[]} [options.toolNames] - which tool names to offer when
 *   enableTools is true (see ai-agent-chat.js's toolNames doc); omit for
 *   the original create/edit/delete default
 * @param {(toolCall: {name: string, input: object}) => (string|Promise<string>)} [options.onToolCall] -
 *   may be async (see ai-agent-chat.js's fuller doc) — awaited before its
 *   return value is shown as the tool-result chat bubble.
 * @param {Array<object>} [options.contextSummary]
 * @returns {HTMLElement} the FAB button element
 */
export function createAIAgentFab(options = {}) {
  const fab = document.createElement("button");
  fab.type = "button";
  fab.className = "ai-agent-fab";
  fab.setAttribute("aria-label", "افتح الباشــمبصمج");
  fab.title = "الباشــمبصمج";
  fab.innerHTML = `<img src="/assets/images/ai-agent.png" alt="" class="ai-agent-fab-logo" aria-hidden="true">`;
  fab.addEventListener("click", () => openAIAgentModal(options, fab));
  return fab;
}

// Kept for callers that genuinely want the tabbed widget embedded inline
// rather than behind a FAB/modal (e.g. a future dedicated "AI Helper" page).
export { buildWidgetContent as createAIAgentWidget };
export { registerPageActions, getPageActions } from "./ai-agent-actions.js";
