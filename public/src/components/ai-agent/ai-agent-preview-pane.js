// =============================================================================
// public/src/components/ai-agent/ai-agent-preview-pane.js
// Claude.ai-style docked split-pane preview with multi-tab header, resizable
// splitter, expand toggle, mode switcher, and copy/download/open actions.
// Shared by AI-generated files/PDFs AND user-attached files/items.
// =============================================================================

import { openWindowLayer } from "./ai-agent-window.js";

const svg = (body, size = 15, sw = 2) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

const ICON_CLOSE = svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 14, 2.25);
const ICON_EXPAND = svg('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>', 14);
const ICON_RESTORE = svg('<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>', 14);
export const ICON_COPY = svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 15);
export const ICON_CHECK = svg('<path d="M20 6 9 17l-5-5"/>', 15, 2.25);
export const ICON_DOWNLOAD = svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', 15);
const ICON_EXTERNAL = svg('<path d="M7 17 17 7"/><path d="M8 7h9v9"/>', 14, 2.25);

const panesByWidget = new WeakMap();

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function getWidgetFromAnchor(anchor) {
  return anchor?.closest?.(".ai-agent-widget") || anchor?.querySelector?.(".ai-agent-widget") || null;
}

function createPaneState(widget) {
  const row = widget.querySelector(".ai-agent-row");
  if (!row) return null;

  const pane = document.createElement("aside");
  pane.className = "ai-preview-pane";
  pane.dir = "rtl";
  pane.setAttribute("aria-label", "لوحة المعاينة");

  // ── Drag splitter (desktop split-pane resize) ──
  const resizer = el("div", "ai-preview-resizer");
  resizer.title = "اسحب لتغيير العرض (نقر مزدوج للإعادة)";
  resizer.setAttribute("role", "separator");
  resizer.setAttribute("aria-orientation", "vertical");
  resizer.setAttribute("aria-label", "تغيير عرض لوحة المعاينة");
  resizer.tabIndex = 0;
  resizer.setAttribute("aria-valuenow", "46");
  resizer.setAttribute("aria-valuemin", "0");
  resizer.setAttribute("aria-valuemax", "100");
  // Visible grip so users can see the edge is draggable.
  resizer.appendChild(el("span", "ai-preview-resizer-grip"));

  // ── Top tab bar (Claude-style artifact tabs) ──
  const tabBar = el("div", "ai-preview-tabbar");
  const tabList = el("div", "ai-preview-tabs");
  tabList.setAttribute("role", "tablist");
  const paneControls = el("div", "ai-preview-pane-controls");

  const expandBtn = el("button", "ai-preview-icon-btn ai-preview-expand-btn");
  expandBtn.type = "button";
  expandBtn.innerHTML = ICON_EXPAND;
  expandBtn.title = "توسيع المعاينة";
  expandBtn.setAttribute("aria-label", "توسيع المعاينة");

  const closeAllBtn = el("button", "ai-preview-icon-btn");
  closeAllBtn.type = "button";
  closeAllBtn.innerHTML = ICON_CLOSE;
  closeAllBtn.title = "إغلاق لوحة المعاينة";
  closeAllBtn.setAttribute("aria-label", "إغلاق لوحة المعاينة");

  paneControls.append(expandBtn, closeAllBtn);
  tabBar.append(tabList, paneControls);

  // ── Secondary toolbar (badge + meta + modes + copy/download/open) ──
  const toolbar = el("div", "ai-preview-toolbar");
  const toolbarStart = el("div", "ai-preview-toolbar-start");
  const toolbarEnd = el("div", "ai-preview-toolbar-end");
  toolbar.append(toolbarStart, toolbarEnd);

  // ── Scrollable stage ──
  const stage = el("div", "ai-preview-stage");

  pane.append(resizer, tabBar, toolbar, stage);

  const state = {
    widget,
    row,
    pane,
    tabList,
    toolbarStart,
    toolbarEnd,
    stage,
    expandBtn,
    tabs: [],
    activeId: null,
    expanded: false,
  };

  const setExpanded = (expanded) => {
    state.expanded = expanded;
    pane.classList.toggle("is-expanded", expanded);
    expandBtn.innerHTML = expanded ? ICON_RESTORE : ICON_EXPAND;
    expandBtn.title = expanded ? "استعادة العرض المقسّم" : "توسيع المعاينة";
    expandBtn.setAttribute("aria-label", expandBtn.title);
  };

  // Drag the pane's left edge. Past FULL_AT of the row it goes full screen;
  // released narrower than CLOSE_BELOW it closes.
  const FULL_AT = 0.75;
  const CLOSE_BELOW = 240;
  const MIN_WIDTH = 300;
  const KEY_STEP = 24;

  const syncValueNow = () => {
    const rowWidth = row.getBoundingClientRect().width || 1;
    const w = state.expanded ? rowWidth : pane.getBoundingClientRect().width;
    resizer.setAttribute("aria-valuenow", String(Math.round((w / rowWidth) * 100)));
  };

  const setWidth = (px) => {
    pane.style.setProperty("--ai-preview-width", `${Math.round(Math.max(MIN_WIDTH, px))}px`);
  };

  resizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const rowWidth = row.getBoundingClientRect().width;
    const startWidth = pane.getBoundingClientRect().width;
    let width = startWidth;
    let lastX = startX;
    let frame = 0;
    pane.classList.add("is-resizing");
    resizer.setPointerCapture?.(e.pointerId);

    const apply = () => {
      frame = 0;
      width = startWidth + startX - lastX;
      setExpanded(width > rowWidth * FULL_AT);
      pane.classList.toggle("is-closing", width < CLOSE_BELOW);
      if (!state.expanded) setWidth(width);
    };

    const onMove = (ev) => {
      lastX = ev.clientX;
      if (!frame) frame = requestAnimationFrame(apply);
    };

    const onUp = (ev) => {
      if (frame) {
        cancelAnimationFrame(frame);
        if (ev.type === "pointerup") { lastX = ev.clientX; apply(); }
        frame = 0;
      }
      pane.classList.remove("is-resizing", "is-closing");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (ev.type === "pointerup" && width < CLOSE_BELOW) state.closeAll();
      else syncValueNow();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });

  // Double-click the edge: back to the default split width.
  resizer.addEventListener("dblclick", () => {
    setExpanded(false);
    pane.style.removeProperty("--ai-preview-width");
    syncValueNow();
  });

  // Keyboard: Left grows the pane, Right shrinks it (Shift = bigger steps).
  resizer.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const rowWidth = row.getBoundingClientRect().width;
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    const current = state.expanded ? rowWidth : pane.getBoundingClientRect().width;
    const next = current + (e.key === "ArrowLeft" ? step : -step);
    if (next > rowWidth * FULL_AT) {
      setExpanded(true);
    } else {
      setExpanded(false);
      setWidth(next);
    }
    syncValueNow();
  });

  expandBtn.addEventListener("click", () => {
    setExpanded(!state.expanded);
    syncValueNow();
  });

  const closeAll = () => {
    while (state.tabs.length) {
      const t = state.tabs.pop();
      try { t.onClose?.(); } catch {}
    }
    state.activeId = null;
    state.expanded = false;
    pane.classList.remove("is-expanded", "is-resizing", "is-closing");
    expandBtn.innerHTML = ICON_EXPAND;
    widget.classList.remove("has-preview-pane");
    pane.remove();
    panesByWidget.delete(widget);
  };

  closeAllBtn.addEventListener("click", closeAll);

  pane.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented && state.activeId) {
      e.preventDefault();
      e.stopPropagation();
      closeTab(state, state.activeId);
    }
  });

  state.closeAll = closeAll;
  panesByWidget.set(widget, state);
  return state;
}

function renderActiveTab(state) {
  const active = state.tabs.find((t) => t.id === state.activeId) || state.tabs[state.tabs.length - 1];
  if (!active) {
    state.closeAll();
    return;
  }
  state.activeId = active.id;
  state.pane.dataset.accent = active.accent || "default";

  // ── Render tab strip ──
  state.tabList.innerHTML = "";
  for (const tab of state.tabs) {
    const isActive = tab.id === active.id;
    const item = el("div", `ai-preview-tab${isActive ? " is-active" : ""}`);
    item.setAttribute("role", "tab");
    item.setAttribute("aria-selected", String(isActive));

    const selectBtn = el("button", "ai-preview-tab-btn");
    selectBtn.type = "button";
    const iconSpan = el("span", "ai-preview-tab-icon");
    if (tab.iconSvg) iconSpan.innerHTML = tab.iconSvg;
    const titleSpan = el("span", "ai-preview-tab-title", tab.title || "معاينة");
    titleSpan.dir = "auto";
    titleSpan.title = tab.title || "";
    selectBtn.append(iconSpan, titleSpan);
    selectBtn.addEventListener("click", () => {
      if (state.activeId !== tab.id) {
        state.activeId = tab.id;
        renderActiveTab(state);
      }
    });

    const closeBtn = el("button", "ai-preview-tab-close");
    closeBtn.type = "button";
    closeBtn.innerHTML = ICON_CLOSE;
    closeBtn.title = "إغلاق التبويب";
    closeBtn.setAttribute("aria-label", `إغلاق ${tab.title || "التبويب"}`);
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(state, tab.id);
    });

    item.append(selectBtn, closeBtn);
    state.tabList.appendChild(item);
  }

  // ── Render toolbar ──
  state.toolbarStart.innerHTML = "";
  state.toolbarEnd.innerHTML = "";

  if (active.badge) {
    state.toolbarStart.appendChild(el("span", "ai-preview-badge", active.badge));
  }
  if (active.meta) {
    state.toolbarStart.appendChild(el("span", "ai-preview-meta", active.meta));
  }

  const modes = Array.isArray(active.modes) && active.modes.length ? active.modes : [];
  if (!active.activeModeId && modes.length) active.activeModeId = modes[0].id;

  if (modes.length > 1) {
    const seg = el("div", "ai-preview-modes");
    for (const mode of modes) {
      const btn = el("button", `ai-preview-mode-btn${mode.id === active.activeModeId ? " is-active" : ""}`, mode.label);
      btn.type = "button";
      btn.addEventListener("click", () => {
        if (active.activeModeId === mode.id) return;
        active.activeModeId = mode.id;
        renderActiveTab(state);
      });
      seg.appendChild(btn);
    }
    state.toolbarEnd.appendChild(seg);
  }

  if (active.primaryAction?.label && typeof active.primaryAction.onClick === "function") {
    const primaryBtn = el("button", "ai-preview-primary-btn");
    primaryBtn.type = "button";
    primaryBtn.appendChild(el("span", null, active.primaryAction.label));
    primaryBtn.insertAdjacentHTML("beforeend", ICON_EXTERNAL);
    primaryBtn.addEventListener("click", () => active.primaryAction.onClick(primaryBtn));
    state.toolbarEnd.appendChild(primaryBtn);
  }

  const getCopyText = typeof active.copyText === "function" ? active.copyText : () => active.copyText;
  if (active.copyText) {
    const copyBtn = el("button", "ai-preview-action-btn");
    copyBtn.type = "button";
    copyBtn.innerHTML = ICON_COPY;
    copyBtn.title = active.copyLabel || "نسخ";
    copyBtn.setAttribute("aria-label", copyBtn.title);
    copyBtn.addEventListener("click", async () => {
      const text = String(getCopyText() ?? "");
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.innerHTML = ICON_CHECK;
        copyBtn.classList.add("is-copied");
        clearTimeout(copyBtn._timer);
        copyBtn._timer = setTimeout(() => {
          copyBtn.innerHTML = ICON_COPY;
          copyBtn.classList.remove("is-copied");
        }, 1500);
      } catch (err) {
        console.error("[ai-agent] copy failed", err);
      }
    });
    state.toolbarEnd.appendChild(copyBtn);
  }

  if (typeof active.onDownload === "function") {
    const dlBtn = el("button", "ai-preview-action-btn");
    dlBtn.type = "button";
    dlBtn.innerHTML = ICON_DOWNLOAD;
    dlBtn.title = active.downloadLabel || "تحميل";
    dlBtn.setAttribute("aria-label", dlBtn.title);
    dlBtn.addEventListener("click", () => active.onDownload());
    state.toolbarEnd.appendChild(dlBtn);
  }

  // ── Render content stage ──
  state.stage.innerHTML = "";
  const activeMode = modes.find((m) => m.id === active.activeModeId) || modes[0];
  if (activeMode && typeof activeMode.render === "function") {
    activeMode.render(state.stage, { close: () => closeTab(state, active.id), refresh: () => renderActiveTab(state) });
  }
}

function closeTab(state, tabId) {
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return;
  const [removed] = state.tabs.splice(idx, 1);
  try { removed?.onClose?.(); } catch {}
  if (!state.tabs.length) {
    state.closeAll();
    return;
  }
  if (state.activeId === tabId) {
    const next = state.tabs[Math.min(idx, state.tabs.length - 1)];
    state.activeId = next.id;
  }
  renderActiveTab(state);
}

/**
 * Opens (or focuses) a preview tab in the Claude-style split pane next to chat.
 * Falls back to openWindowLayer only if no .ai-agent-widget exists.
 */
export function openPreviewTab(anchor, tabSpec) {
  if (!tabSpec) return null;
  const widget = getWidgetFromAnchor(anchor);
  const state = widget ? (panesByWidget.get(widget) || createPaneState(widget)) : null;

  if (!state) {
    // Fallback if mounted outside a widget row
    const fallbackRoot = el("div", "ai-preview-fallback");
    fallbackRoot.dir = "rtl";
    const mode = tabSpec.modes?.[0];
    if (mode?.render) mode.render(fallbackRoot, { close: () => layer?.close?.() });
    const layer = openWindowLayer(anchor, {
      content: fallbackRoot,
      label: tabSpec.title || "معاينة",
      variant: "pop",
      onClose: tabSpec.onClose,
    });
    return layer;
  }

  if (!state.pane.isConnected) {
    state.row.appendChild(state.pane);
  }
  state.widget.classList.add("has-preview-pane");

  const existing = state.tabs.find((t) => t.id === tabSpec.id);
  if (existing) {
    state.activeId = existing.id;
  } else {
    state.tabs.push({ ...tabSpec });
    state.activeId = tabSpec.id;
  }

  renderActiveTab(state);
  return {
    close: () => closeTab(state, tabSpec.id),
    closeAll: () => state.closeAll(),
  };
}

export function closePreviewPane(anchor) {
  const widget = getWidgetFromAnchor(anchor);
  const state = widget ? panesByWidget.get(widget) : null;
  state?.closeAll();
}
