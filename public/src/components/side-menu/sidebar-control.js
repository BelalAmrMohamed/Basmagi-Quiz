// ============================================================================
// public/src/components/side-menu/sidebar-control.js
// Shared desktop sidebar controller converted from the "Collapsible to Icon
// Rail Sidebar" React component (RTL right-anchored rail, zero transitions).
//
// Modes:
//   - 'expanded'  : pushes page layout by `width` (200px–360px, default 224px)
//   - 'collapsed' : fixed 64px icon rail
//   - 'hover'     : default; layout stays 64px and hover overlays content
//
// Control popup ("التحكم في الشريط الجانبي") opens from either
// #sidebarExpandBtn or #sidebarCollapseBtn, freezes the current open state
// while open, and closes on outside press, Escape, or mode choice (never on
// pointer leave). No global keyboard shortcuts (Ctrl+B is intentionally omitted).
// ============================================================================

export const SIDEBAR_MODE_KEY = "sidebar_mode";
export const SIDEBAR_WIDTH_KEY = "sidebar_width";
export const SIDEBAR_LEGACY_EXPANDED_KEY = "sidebar_expanded";

export const DEFAULT_MODE = "hover";
export const DEFAULT_WIDTH = 224;
export const MIN_WIDTH = 200;
export const MAX_WIDTH = 360;

const VALID_MODES = new Set(["expanded", "collapsed", "hover"]);
const MODES = [
  ["expanded", "موسّع"],
  ["collapsed", "مطوي"],
  ["hover", "التوسيع عند التمرير"],
];

export function clampSidebarWidth(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_WIDTH;
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(n)));
}

export function readSavedMode() {
  if (
    typeof window !== "undefined" &&
    VALID_MODES.has(window.__sidebarModeInit)
  ) {
    return window.__sidebarModeInit;
  }
  try {
    const saved = localStorage.getItem(SIDEBAR_MODE_KEY);
    if (VALID_MODES.has(saved)) return saved;
  } catch (_) { }
  return DEFAULT_MODE;
}

export function readSavedWidth() {
  if (
    typeof window !== "undefined" &&
    Number.isFinite(window.__sidebarWidthInit)
  ) {
    return clampSidebarWidth(window.__sidebarWidthInit);
  }
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw !== null) return clampSidebarWidth(raw);
  } catch (_) { }
  return DEFAULT_WIDTH;
}

function persistMode(mode) {
  try {
    localStorage.setItem(SIDEBAR_MODE_KEY, mode);
    localStorage.setItem(
      SIDEBAR_LEGACY_EXPANDED_KEY,
      mode === "expanded" ? "true" : "false",
    );
  } catch (_) { }
}

function persistWidth(width) {
  try {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
  } catch (_) { }
}

export function initSidebarControl({
  sidebar,
  expandBtn = null,
  collapseBtn = null,
  isMobile = () => window.innerWidth <= 768,
} = {}) {
  if (!sidebar) {
    return {
      getMode: () => DEFAULT_MODE,
      setMode: () => { },
      sync: () => { },
      closeMenu: () => { },
    };
  }

  let mode = readSavedMode();
  let width = readSavedWidth();
  let hover = false;
  let menuOpen = false;
  let frozen = false;
  let activeTrigger = null;

  const triggers = [expandBtn, collapseBtn].filter(Boolean);

  // Configure trigger ARIA semantics
  triggers.forEach((btn) => {
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
  });

  // ── Control popup menu (appended to <body> so overflow never clips it) ───
  const menuEl = document.createElement("div");
  menuEl.className = "sidebar-control-menu";
  menuEl.setAttribute("role", "menu");
  menuEl.setAttribute("aria-label", "التحكم في الشريط الجانبي");
  menuEl.setAttribute("dir", "rtl");
  menuEl.hidden = true;

  const titleEl = document.createElement("p");
  titleEl.className = "sidebar-control-menu-title";
  titleEl.textContent = "التحكم في الشريط الجانبي";
  menuEl.appendChild(titleEl);

  const listEl = document.createElement("div");
  listEl.className = "sidebar-control-menu-list";
  menuEl.appendChild(listEl);

  const optionButtons = MODES.map(([value, label]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sidebar-control-menu-item";
    btn.setAttribute("role", "menuitemradio");
    btn.setAttribute("aria-checked", String(mode === value));
    btn.dataset.mode = value;

    const indicator = document.createElement("span");
    indicator.className = "sidebar-control-menu-indicator";
    indicator.setAttribute("aria-hidden", "true");

    const dot = document.createElement("span");
    dot.className = "sidebar-control-menu-dot";
    indicator.appendChild(dot);

    const text = document.createElement("span");
    text.textContent = label;

    btn.appendChild(indicator);
    btn.appendChild(text);

    btn.addEventListener("click", () => {
      setMode(value);
      closeMenu({ restoreFocus: true });
    });

    listEl.appendChild(btn);
    return btn;
  });

  document.body.appendChild(menuEl);

  // ── Drag-to-resize handle (RTL inner/left edge, expanded mode only) ──────
  let resizeHandle = sidebar.querySelector(".sidebar-resize-handle");
  if (!resizeHandle) {
    resizeHandle = document.createElement("div");
    resizeHandle.className = "sidebar-resize-handle";
    resizeHandle.setAttribute("role", "separator");
    resizeHandle.setAttribute("aria-orientation", "vertical");
    resizeHandle.setAttribute("aria-label", "تغيير عرض الشريط الجانبي");
    resizeHandle.setAttribute("aria-valuemin", String(MIN_WIDTH));
    resizeHandle.setAttribute("aria-valuemax", String(MAX_WIDTH));
    sidebar.appendChild(resizeHandle);
  }

  function applyWidth(nextWidth) {
    width = clampSidebarWidth(nextWidth);
    document.documentElement.style.setProperty(
      "--sidebar-expanded-width",
      `${width}px`,
    );
    resizeHandle.setAttribute("aria-valuenow", String(width));
  }

  function hasExternalOpenPopup() {
    const profileDropdown = document.getElementById("sideMenuProfileDropdown");
    if (profileDropdown && profileDropdown.classList.contains("open")) {
      return true;
    }
    const moreMenu = document.getElementById("sideMenuMore");
    if (moreMenu && !moreMenu.hidden) {
      return true;
    }
    const notificationPanel = document.getElementById("notificationCenterPanel");
    if (notificationPanel && !notificationPanel.hidden) {
      return true;
    }
    return false;
  }

  function isOpen() {
    // While the control menu is open the sidebar keeps the size it had when the menu opened.
    // While any sidebar submenu/dropdown is open (profile, More, notifications), hold hover-expanded state.
    if (mode === "expanded") return true;
    if (mode === "hover") {
      if (menuOpen) return frozen;
      return hover || hasExternalOpenPopup();
    }
    return false;
  }

  function hideHoverTooltip() {
    const tooltipEl = document.querySelector(".sidebar-hover-tooltip");
    if (tooltipEl) tooltipEl.classList.remove("visible");
  }

  function updateMenuRadios() {
    optionButtons.forEach((btn) => {
      btn.setAttribute("aria-checked", String(btn.dataset.mode === mode));
    });
  }

  function positionMenu(trigger) {
    if (!trigger) return;
    const triggerRect = trigger.getBoundingClientRect();
    const sidebarRect = sidebar.getBoundingClientRect();
    const GAP = 8;

    // RTL: sidebar sits on the right edge, popup opens to the left of the rail.
    const rightOffset = Math.max(8, window.innerWidth - sidebarRect.left + GAP);
    menuEl.style.right = `${rightOffset}px`;
    menuEl.style.left = "auto";

    // Vertically align with the trigger button, clamped to viewport.
    const menuHeight = menuEl.offsetHeight || 132;
    const top = Math.max(
      8,
      Math.min(triggerRect.top, window.innerHeight - menuHeight - 8),
    );
    menuEl.style.top = `${top}px`;
  }

  function sync() {
    applyWidth(width);
    updateMenuRadios();

    if (isMobile()) {
      closeMenu({ restoreFocus: false });
      hover = false;
      sidebar.removeAttribute("data-sidebar-mode");
      document.body.classList.remove("sidebar-expanded");
      return;
    }

    const open = isOpen();
    sidebar.dataset.sidebarMode = mode;
    sidebar.classList.toggle("expanded", open);
    // Only push page content in 'expanded' mode; 'hover' overlays the page.
    document.body.classList.toggle("sidebar-expanded", mode === "expanded");
    sidebar.setAttribute("aria-hidden", "false");

    if (open) hideHoverTooltip();
    if (menuOpen && activeTrigger) positionMenu(activeTrigger);
  }

  function openMenu(trigger) {
    if (isMobile()) return;
    frozen = isOpen();
    menuOpen = true;
    activeTrigger = trigger || null;
    hideHoverTooltip();

    triggers.forEach((btn) => {
      btn.setAttribute("aria-expanded", String(btn === trigger));
    });

    menuEl.hidden = false;
    positionMenu(trigger);
    updateMenuRadios();

    const checked = menuEl.querySelector('[aria-checked="true"]');
    if (checked) checked.focus({ preventScroll: true });
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (!menuOpen) return;
    const prevTrigger = activeTrigger;
    menuOpen = false;
    activeTrigger = null;
    menuEl.hidden = true;

    triggers.forEach((btn) => {
      btn.setAttribute("aria-expanded", "false");
    });

    if (!isMobile()) {
      sync();
    }

    if (restoreFocus && prevTrigger && !isMobile()) {
      prevTrigger.focus({ preventScroll: true });
    }
  }

  function toggleMenu(trigger) {
    if (isMobile()) return;
    if (menuOpen && activeTrigger === trigger) {
      closeMenu({ restoreFocus: true });
    } else {
      openMenu(trigger);
    }
  }

  function setMode(nextMode) {
    if (!VALID_MODES.has(nextMode)) return;
    mode = nextMode;
    if (mode !== "hover") hover = false;
    persistMode(mode);
    sync();
  }

  // ── Trigger listeners (#sidebarExpandBtn & #sidebarCollapseBtn) ──────────
  triggers.forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleMenu(btn);
    });
  });

  // ── Hover expand (desktop, non-touch pointers only) ──────────────────────
  sidebar.addEventListener("pointerenter", (e) => {
    if (e.pointerType === "touch" || isMobile()) return;
    if (!hover) {
      hover = true;
      if (mode === "hover" && !menuOpen) sync();
    }
  });

  sidebar.addEventListener("pointerleave", () => {
    if (isMobile()) return;
    watchKnownPopups();
    if (hover) {
      hover = false;
      if (mode === "hover" && !menuOpen) sync();
    }
  });

  // ── Menu dismissal: outside press or Escape (never on pointer leave) ─────
  document.addEventListener("pointerdown", (e) => {
    if (!menuOpen) return;
    const target = e.target;
    if (menuEl.contains(target)) return;
    if (triggers.some((btn) => btn.contains(target))) return;
    closeMenu({ restoreFocus: false });
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menuOpen) {
      closeMenu({ restoreFocus: true });
    }
  });

  // ArrowUp / ArrowDown navigation inside the open menu
  menuEl.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const index = optionButtons.indexOf(document.activeElement);
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIndex = (index + delta + optionButtons.length) % optionButtons.length;
    optionButtons[nextIndex].focus();
  });

  // ── Drag-to-resize (RTL: drag left edge of right-anchored sidebar) ───────
  let resizing = false;

  resizeHandle.addEventListener("pointerdown", (e) => {
    if (isMobile() || mode !== "expanded") return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    resizing = true;
    document.body.classList.add("sidebar-resizing");
    try {
      resizeHandle.setPointerCapture(e.pointerId);
    } catch (_) { }
  });

  resizeHandle.addEventListener("pointermove", (e) => {
    if (!resizing || !resizeHandle.hasPointerCapture(e.pointerId)) return;
    const rightEdge = sidebar.getBoundingClientRect().right;
    applyWidth(rightEdge - e.clientX);
    if (menuOpen && activeTrigger) positionMenu(activeTrigger);
  });

  function stopResize(e) {
    if (!resizing) return;
    resizing = false;
    document.body.classList.remove("sidebar-resizing");
    try {
      if (e && resizeHandle.hasPointerCapture(e.pointerId)) {
        resizeHandle.releasePointerCapture(e.pointerId);
      }
    } catch (_) { }
    persistWidth(width);
  }

  resizeHandle.addEventListener("pointerup", stopResize);
  resizeHandle.addEventListener("pointercancel", stopResize);

  // Keep popup anchored on window resize
  window.addEventListener("resize", () => {
    if (isMobile()) {
      closeMenu({ restoreFocus: false });
    } else if (menuOpen && activeTrigger) {
      positionMenu(activeTrigger);
    }
  });

  // ── Hold open while any external sidebar popup is open ───────────────────
  const popupObserver = new MutationObserver(() => {
    if (isMobile() || mode !== "hover" || menuOpen) return;
    sync();
  });

  const observedPopups = new WeakSet();
  function watchPopup(el) {
    if (!el || observedPopups.has(el)) return;
    observedPopups.add(el);
    popupObserver.observe(el, {
      attributes: true,
      attributeFilter: ["class", "hidden"],
    });
  }

  function watchKnownPopups() {
    watchPopup(document.getElementById("sideMenuProfileDropdown"));
    watchPopup(document.getElementById("sideMenuMore"));
    watchPopup(document.getElementById("notificationCenterPanel"));
  }

  watchKnownPopups();

  // Catch lazily created or body-reparented popups (notification panel, More menu).
  const bodyObserver = new MutationObserver(() => {
    watchKnownPopups();
  });
  bodyObserver.observe(document.body, { childList: true });

  // Initial paint sync
  sync();

  return {
    getMode: () => mode,
    getWidth: () => width,
    setMode,
    sync,
    closeMenu,
  };
}
