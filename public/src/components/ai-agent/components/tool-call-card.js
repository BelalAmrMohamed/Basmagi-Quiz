// =============================================================================
// public/src/components/ai-agent/components/tool-call-card.js
// Agentic Tool-Call Card UI Component:
// - Real-time status (pending, awaiting-approval, running, success, error, aborted)
// - Live elapsed execution timer (with disconnect/dispose cleanup)
// - Structured key/value parameters with Raw JSON toggle + copy buttons
// - Clean display summaries (hides raw internal result-card prefixes/JSON)
// - Compact + / - diff highlighting when edit tools return a diff block
// - Inline human-in-the-loop approval (Confirm / Cancel) for destructive tools
// - Inline Retry button for retryable failed tool calls
// - Keyboard-accessible expand/collapse
// =============================================================================

import { createConnectorBadge, connectorNameForTool } from "../core/connector-icon.js";
import { getToolMeta, getToolPrimaryInput } from "../core/tool-meta.js";

const SPINNER_SVG = `<svg class="ai-agent-tool-card__spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ERROR_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
const STOP_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><rect width="8" height="8" x="8" y="8" rx="1.5"/></svg>`;
const SHIELD_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
const CHEVRON_SVG = `<svg class="ai-agent-tool-card__chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
const COPY_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatParamValue(val) {
  if (val === null || val === undefined) return "—";
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "number") return String(val);
  if (typeof val === "string") return val.length > 180 ? `${val.slice(0, 179)}…` : val;
  if (Array.isArray(val)) return `${val.length} ${val.length === 1 ? "item" : "items"}`;
  if (typeof val === "object") return `${Object.keys(val).length} keys`;
  return String(val);
}

/**
 * Turns internal serialized card-marker strings into clean human-readable output
 * so users never see raw `[PLATFORM_ITEM_CARD]{...}` payloads inside tool cards.
 */
function formatToolOutputForDisplay(raw) {
  const text = String(raw ?? "");
  const tryParse = (prefix) => {
    if (!text.startsWith(prefix)) return null;
    try { return JSON.parse(text.slice(prefix.length)); } catch { return null; }
  };

  const item = tryParse("[PLATFORM_ITEM_CARD]");
  if (item) {
    if (item.kind === "skill") {
      return `${item.updated ? "تم تحديث المهارة" : "تم إنشاء المهارة"}: ${item.title || item.id} (/${item.id})`;
    }
    const bits = [item.title || "عنصر", item.detail, item.destination].filter(Boolean);
    return item.existing
      ? `العنصر موجود بالفعل: ${bits.join(" · ")}`
      : `تمت الإضافة إلى «محتواي»: ${bits.join(" · ")}`;
  }

  const deck = tryParse("[FLASHCARD_DECK]");
  if (deck) {
    const count = Array.isArray(deck.cards) ? deck.cards.length : 0;
    return `تم إنشاء مجموعة بطاقات مراجعة «${deck.title || "بطاقات الدرس"}» (${count} بطاقة).`;
  }

  const file = tryParse("[GENERATED_FILE_CARD]");
  if (file) {
    const header = `تم إنشاء الملف «${file.filename || file.title || "file"}»${file.sizeBytes ? ` (${Math.max(1, Math.round(file.sizeBytes / 1024))} KB)` : ""}.`;
    return file.diffSummary ? `${header}\n\n${file.diffSummary}` : header;
  }

  if (text.startsWith("[CREATOR_CARD]")) {
    return "تم عرض بطاقة المطوّر داخل المحادثة.";
  }

  return text;
}

function renderOutputHtml(text) {
  const clean = formatToolOutputForDisplay(text);
  const diffMatch = clean.match(/(^|\n)(Diff \(\+\d+ \/ -\d+\):[\s\S]*)$/);
  if (!diffMatch) {
    return `<div dir="auto" class="ai-agent-tool-card__output">${escapeHtml(clean)}</div>`;
  }
  const before = clean.slice(0, diffMatch.index + (diffMatch[1] ? diffMatch[1].length : 0)).trim();
  const diffLines = diffMatch[2].split("\n");
  const diffHtml = diffLines.map((line, idx) => {
    if (idx === 0) return `<div class="ai-agent-diff__header">${escapeHtml(line)}</div>`;
    if (line.startsWith("+ ")) return `<div class="ai-agent-diff__line ai-agent-diff__line--add">${escapeHtml(line)}</div>`;
    if (line.startsWith("- ")) return `<div class="ai-agent-diff__line ai-agent-diff__line--del">${escapeHtml(line)}</div>`;
    return `<div class="ai-agent-diff__line">${escapeHtml(line)}</div>`;
  }).join("");
  return `${before ? `<div dir="auto" class="ai-agent-tool-card__output">${escapeHtml(before)}</div>` : ""}<div class="ai-agent-diff" dir="ltr">${diffHtml}</div>`;
}

function makeCopyMiniBtn(getText, label = "نسخ") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ai-agent-tool-card__mini-btn";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = `${COPY_SVG}<span>${label}</span>`;
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    const text = getText();
    try {
      await navigator.clipboard?.writeText?.(String(text ?? ""));
      const span = btn.querySelector("span");
      if (span) {
        span.textContent = "تم النسخ";
        setTimeout(() => { span.textContent = label; }, 1400);
      }
    } catch {
      // Clipboard API unavailable
    }
  });
  return btn;
}

/**
 * Creates an interactive Tool-Call card element.
 * @param {object} cfg
 * @param {string} cfg.id
 * @param {string} cfg.name - Tool name (e.g. create_notebook, edit_item)
 * @param {object} cfg.input - Tool input arguments
 * @param {"pending"|"awaiting-approval"|"running"|"success"|"error"|"aborted"} [cfg.status="running"]
 * @param {string} [cfg.result=""]
 * @param {string} [cfg.error=""]
 */
export function createToolCallCard(cfg) {
  const { id, name, input = {}, status = "running", result = "", error = "" } = cfg;
  const meta = getToolMeta(name);

  const card = document.createElement("div");
  card.className = "ai-agent-tool-card";
  card.dataset.toolCallId = id || name;
  card.dataset.status = status;

  let currentStatus = status;
  let startTime = Date.now();
  let timerInterval = null;
  let lastRawOutput = result || error || "";
  let retryHandler = null;

  const header = document.createElement("div");
  header.className = "ai-agent-tool-card__header";
  header.setAttribute("role", "button");
  header.setAttribute("tabindex", "0");
  header.setAttribute("aria-expanded", "false");

  const iconWrap = document.createElement("span");
  iconWrap.className = "ai-agent-tool-card__icon";

  const titleGroup = document.createElement("div");
  titleGroup.className = "ai-agent-tool-card__title-group";

  const title = document.createElement("span");
  title.className = "ai-agent-tool-card__title";
  const primaryInput = getToolPrimaryInput(input);
  title.textContent = primaryInput ? `${meta.label}: ${primaryInput}` : meta.label;
  // A handler can replace the raw id with something readable while it works ("3/9 — Lecture 4").
  card.setDetail = function setDetail(text) {
    title.textContent = text ? `${meta.label}: ${text}` : meta.label;
  };

  const badge = document.createElement("span");
  badge.className = "ai-agent-tool-card__badge";
  badge.textContent = name;

  titleGroup.append(title, badge);
  const connector = connectorNameForTool(name);
  if (connector) titleGroup.prepend(createConnectorBadge(connector, "sm"));

  const metaGroup = document.createElement("div");
  metaGroup.className = "ai-agent-tool-card__meta";

  const timerEl = document.createElement("span");
  timerEl.className = "ai-agent-tool-card__timer";

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "ai-agent-tool-card__toggle";
  toggleBtn.setAttribute("aria-label", "تفاصيل الأداة");
  toggleBtn.setAttribute("aria-expanded", "false");
  toggleBtn.tabIndex = -1; // header handles keyboard activation
  toggleBtn.innerHTML = CHEVRON_SVG;

  // Undo (Phase 5): handlers register it via setUndo(); shown on success only.
  let undoSpec = null;
  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "ai-agent-tool-card__undo";
  undoBtn.hidden = true;

  metaGroup.append(timerEl, undoBtn, toggleBtn);
  header.append(iconWrap, titleGroup, metaGroup);

  // Inline approval bar (hidden unless requestConfirmation is called).
  const approvalBar = document.createElement("div");
  approvalBar.className = "ai-agent-tool-card__approval";
  approvalBar.hidden = true;

  const body = document.createElement("div");
  body.className = "ai-agent-tool-card__body";
  body.hidden = true;

  // Structured key/value params with Raw JSON toggle + copy button
  const argsSection = document.createElement("div");
  argsSection.className = "ai-agent-tool-card__section";

  const argsHeader = document.createElement("div");
  argsHeader.className = "ai-agent-tool-card__section-header";
  const argsTitle = document.createElement("span");
  argsTitle.className = "ai-agent-tool-card__section-title";
  argsTitle.textContent = "المدخلات (Parameters)";

  const argsActions = document.createElement("div");
  argsActions.className = "ai-agent-tool-card__section-actions";
  const rawToggleBtn = document.createElement("button");
  rawToggleBtn.type = "button";
  rawToggleBtn.className = "ai-agent-tool-card__mini-btn";
  rawToggleBtn.textContent = "JSON";
  rawToggleBtn.setAttribute("aria-pressed", "false");
  const jsonText = JSON.stringify(input, null, 2);
  argsActions.append(rawToggleBtn, makeCopyMiniBtn(() => jsonText, "نسخ"));
  argsHeader.append(argsTitle, argsActions);

  const kvWrap = document.createElement("dl");
  kvWrap.className = "ai-agent-tool-card__kv";
  const entries = Object.entries(input || {});
  if (entries.length) {
    for (const [k, v] of entries) {
      const row = document.createElement("div");
      row.className = "ai-agent-tool-card__kv-row";
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.dir = "auto";
      dd.textContent = formatParamValue(v);
      row.append(dt, dd);
      kvWrap.appendChild(row);
    }
  } else {
    const empty = document.createElement("div");
    empty.className = "ai-agent-tool-card__kv-empty";
    empty.textContent = "بدون مدخلات";
    kvWrap.appendChild(empty);
  }

  const rawPre = document.createElement("pre");
  rawPre.className = "ai-agent-tool-card__code";
  rawPre.hidden = true;
  rawPre.innerHTML = `<code>${escapeHtml(jsonText)}</code>`;

  rawToggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const showingRaw = rawPre.hidden;
    rawPre.hidden = !showingRaw;
    kvWrap.hidden = showingRaw;
    rawToggleBtn.setAttribute("aria-pressed", String(showingRaw));
    rawToggleBtn.textContent = showingRaw ? "ملخص" : "JSON";
  });

  argsSection.append(argsHeader, kvWrap, rawPre);
  body.appendChild(argsSection);

  const resultSection = document.createElement("div");
  resultSection.className = "ai-agent-tool-card__section ai-agent-tool-card__section--result";
  resultSection.hidden = !result && !error;
  body.appendChild(resultSection);

  card.append(header, approvalBar, body);

  function emitState() {
    card.dispatchEvent?.(new CustomEvent("toolcard:state", {
      bubbles: true,
      detail: {
        status: currentStatus,
        elapsedMs: Math.max(0, Date.now() - startTime),
      },
    }));
  }

  function updateIcon() {
    card.dataset.status = currentStatus;
    if (currentStatus === "running") {
      iconWrap.innerHTML = SPINNER_SVG;
      iconWrap.className = "ai-agent-tool-card__icon ai-agent-tool-card__icon--running";
    } else if (currentStatus === "awaiting-approval") {
      iconWrap.innerHTML = SHIELD_SVG;
      iconWrap.className = "ai-agent-tool-card__icon ai-agent-tool-card__icon--approval";
    } else if (currentStatus === "success") {
      iconWrap.innerHTML = CHECK_SVG;
      iconWrap.className = "ai-agent-tool-card__icon ai-agent-tool-card__icon--success";
    } else if (currentStatus === "error") {
      iconWrap.innerHTML = ERROR_SVG;
      iconWrap.className = "ai-agent-tool-card__icon ai-agent-tool-card__icon--error";
    } else if (currentStatus === "aborted") {
      iconWrap.innerHTML = STOP_SVG;
      iconWrap.className = "ai-agent-tool-card__icon ai-agent-tool-card__icon--aborted";
    } else {
      iconWrap.innerHTML = '<span class="ai-agent-tool-card__dot"></span>';
      iconWrap.className = "ai-agent-tool-card__icon ai-agent-tool-card__icon--pending";
    }
  }

  function startTimer() {
    if (timerInterval) clearInterval(timerInterval);
    startTime = Date.now();
    timerInterval = setInterval(() => {
      if (!card.isConnected) {
        clearInterval(timerInterval);
        timerInterval = null;
        return;
      }
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      timerEl.textContent = `${elapsed}s`;
    }, 100);
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    const total = ((Date.now() - startTime) / 1000).toFixed(1);
    timerEl.textContent = `${total}s`;
  }

  card.dispose = function dispose() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  };

  function toggleExpanded() {
    const isExpanded = !body.hidden;
    body.hidden = isExpanded;
    header.setAttribute("aria-expanded", String(!isExpanded));
    toggleBtn.setAttribute("aria-expanded", String(!isExpanded));
    card.classList.toggle("is-expanded", !isExpanded);
  }

  header.addEventListener("click", (e) => {
    if (e.target.closest?.(".ai-agent-tool-card__undo")) return;
    toggleExpanded();
  });
  header.addEventListener("keydown", (e) => {
    if (e.target !== header) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleExpanded();
    }
  });

  function refreshUndoState() {
    if (!undoSpec || undoSpec.done || undoSpec.busy) return;
    let stale = false;
    try {
      stale = !!undoSpec.isStale();
    } catch {
      stale = false;
    }
    undoBtn.disabled = stale;
    undoBtn.title = stale ? "تم تعديل العنصر بعد هذه العملية، لذا لا يمكن التراجع دون فقدان التعديلات الأحدث." : undoSpec.label;
  }

  function renderUndo() {
    if (!undoSpec) return;
    undoBtn.hidden = false;
    undoBtn.textContent = "تراجع";
    refreshUndoState();
  }

  undoBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!undoSpec || undoSpec.done || undoSpec.busy || undoBtn.disabled) return;
    undoSpec.busy = true;
    undoBtn.disabled = true;
    try {
      const res = await undoSpec.run();
      if (res && res.ok === false) throw new Error(res.reason || "تعذر التراجع.");
      undoSpec.done = true;
      undoBtn.hidden = true;
      card.dataset.reverted = "true";
      const note = document.createElement("div");
      note.className = "ai-agent-tool-card__reverted";
      note.textContent = "تم التراجع عن هذه العملية.";
      body.appendChild(note);
      body.hidden = false;
      header.setAttribute("aria-expanded", "true");
      toggleBtn.setAttribute("aria-expanded", "true");
      card.classList.add("is-expanded");
    } catch (err) {
      undoSpec.busy = false;
      undoBtn.disabled = false;
      undoBtn.title = err?.message || "تعذر التراجع.";
    } finally {
      if (undoSpec) undoSpec.busy = false;
    }
  });
  card.addEventListener("mouseenter", refreshUndoState);
  card.addEventListener("focusin", refreshUndoState);

  /**
   * Registers an undo action for this call.
   */
  card.setUndo = function setUndo(label, run, isStale = () => false) {
    undoSpec = { label, run, isStale, done: false, busy: false };
    if (currentStatus === "success") renderUndo();
  };

  /**
   * Registers a single-call retry action rendered on errored cards.
   */
  card.setRetry = function setRetry(fn) {
    retryHandler = typeof fn === "function" ? fn : null;
  };

  /**
   * Shows an inline Confirm / Cancel bar for destructive tools.
   * Resolves true if approved, false if declined or aborted.
   */
  card.requestConfirmation = function requestConfirmation(message, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve(false);
        return;
      }
      currentStatus = "awaiting-approval";
      updateIcon();
      stopTimer();
      emitState();

      approvalBar.innerHTML = "";
      const promptEl = document.createElement("span");
      promptEl.className = "ai-agent-tool-card__approval-text";
      promptEl.textContent = message || `هل تؤكد تنفيذ «${meta.label}»؟`;

      const actions = document.createElement("div");
      actions.className = "ai-agent-tool-card__approval-actions";

      const approveBtn = document.createElement("button");
      approveBtn.type = "button";
      approveBtn.className = "ai-agent-tool-card__approval-btn ai-agent-tool-card__approval-btn--confirm";
      approveBtn.textContent = "تأكيد التنفيذ";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "ai-agent-tool-card__approval-btn ai-agent-tool-card__approval-btn--cancel";
      cancelBtn.textContent = "إلغاء";

      let settled = false;
      const done = (approved) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener?.("abort", onAbort);
        approvalBar.hidden = true;
        approvalBar.innerHTML = "";
        if (approved) {
          currentStatus = "running";
          updateIcon();
          startTimer();
          emitState();
        }
        resolve(approved);
      };
      const onAbort = () => done(false);
      signal?.addEventListener?.("abort", onAbort, { once: true });

      approveBtn.addEventListener("click", (e) => { e.stopPropagation(); done(true); });
      cancelBtn.addEventListener("click", (e) => { e.stopPropagation(); done(false); });
      actions.append(approveBtn, cancelBtn);
      approvalBar.append(promptEl, actions);
      approvalBar.hidden = false;
    });
  };

  function populateResultSection(kind, data) {
    resultSection.innerHTML = "";
    resultSection.hidden = false;

    const head = document.createElement("div");
    head.className = "ai-agent-tool-card__section-header";
    const secTitle = document.createElement("span");
    secTitle.className = "ai-agent-tool-card__section-title";
    secTitle.textContent = kind === "error" ? "ملاحظات التنفيذ" : "النتيجة";
    head.appendChild(secTitle);

    if (kind === "success" && data.result) {
      lastRawOutput = formatToolOutputForDisplay(data.result);
      head.appendChild(makeCopyMiniBtn(() => lastRawOutput, "نسخ"));
      resultSection.appendChild(head);
      const wrap = document.createElement("div");
      wrap.innerHTML = renderOutputHtml(data.result);
      resultSection.appendChild(wrap);
    } else if (kind === "error") {
      const errText = data.error || "تعذر تنفيذ العملية.";
      lastRawOutput = errText;
      head.appendChild(makeCopyMiniBtn(() => lastRawOutput, "نسخ"));
      resultSection.appendChild(head);

      const box = document.createElement("div");
      box.className = "ai-agent-tool-card__error-box";
      const p = document.createElement("p");
      p.textContent = errText;
      box.appendChild(p);

      const footerRow = document.createElement("div");
      footerRow.className = "ai-agent-tool-card__error-footer";
      if (data.retrying) {
        const retryBadge = document.createElement("span");
        retryBadge.className = "ai-agent-tool-card__retry-badge";
        retryBadge.textContent = "جاري محاولة التصحيح التلقائي...";
        footerRow.appendChild(retryBadge);
      }
      if (retryHandler && data.canRetry !== false) {
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "ai-agent-tool-card__retry-btn";
        retryBtn.textContent = "إعادة المحاولة";
        retryBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          retryBtn.disabled = true;
          try {
            await retryHandler();
          } finally {
            retryBtn.disabled = false;
          }
        });
        footerRow.appendChild(retryBtn);
      }
      if (footerRow.children.length) box.appendChild(footerRow);
      resultSection.appendChild(box);
    } else if (kind === "aborted") {
      const aborted = document.createElement("div");
      aborted.className = "ai-agent-tool-card__aborted-box";
      aborted.textContent = data.reason || "تم إلغاء تنفيذ هذه الأداة.";
      resultSection.appendChild(aborted);
    }
  }

  card.updateStatus = function updateStatus(nextStatus, data = {}) {
    currentStatus = nextStatus;
    updateIcon();
    if (nextStatus === "success") renderUndo();
    else if (nextStatus === "error" || nextStatus === "aborted") {
      undoSpec = null;
      undoBtn.hidden = true;
    }

    if (nextStatus === "running") {
      startTimer();
    } else {
      stopTimer();
    }

    if (nextStatus === "success" && data.result) {
      populateResultSection("success", data);
    } else if (nextStatus === "error") {
      populateResultSection("error", data);
      // Auto-expand card on error so diagnostics are visible
      body.hidden = false;
      header.setAttribute("aria-expanded", "true");
      toggleBtn.setAttribute("aria-expanded", "true");
      card.classList.add("is-expanded");
    } else if (nextStatus === "aborted") {
      populateResultSection("aborted", data);
    }
    emitState();
  };

  updateIcon();
  if (currentStatus === "running") {
    startTimer();
  } else if (result || error) {
    card.updateStatus(currentStatus, { result, error });
  }

  return card;
}
