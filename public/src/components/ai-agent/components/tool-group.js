// =============================================================================
// public/src/components/ai-agent/components/tool-group.js
// Collapsible Tool-Step Accordion (Claude Code / Antigravity style):
// Wraps consecutive tool cards in one step inside a <details> accordion whose
// summary line shows aggregate status, tool count, error count, and elapsed time.
// Auto-expands while any card is running, awaiting approval, or errored;
// auto-collapses once every card finishes cleanly (unless manually toggled).
// =============================================================================

const CHEVRON_SVG = `<svg class="ai-agent-tool-group__chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ERROR_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
const SPINNER_SVG = `<svg class="ai-agent-tool-card__spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10"/></svg>`;
const SHIELD_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;

/**
 * Creates a collapsible accordion wrapper for a batch of tool-call cards.
 * @param {Document} [doc]
 * @returns {HTMLDetailsElement & { addCard: (card: HTMLElement) => void, refresh: () => void }}
 */
export function createToolGroupAccordion(doc = document) {
  const details = doc.createElement("details");
  details.className = "ai-agent-msg-wrap ai-agent-msg-wrap--assistant ai-agent-tool-group";
  details.dir = "rtl";

  const summary = doc.createElement("summary");
  summary.className = "ai-agent-tool-group__summary";

  const iconEl = doc.createElement("span");
  iconEl.className = "ai-agent-tool-group__icon";

  const labelEl = doc.createElement("span");
  labelEl.className = "ai-agent-tool-group__label";

  const metaEl = doc.createElement("span");
  metaEl.className = "ai-agent-tool-group__meta";

  const timeEl = doc.createElement("span");
  timeEl.className = "ai-agent-tool-group__time";

  const chevronWrap = doc.createElement("span");
  chevronWrap.className = "ai-agent-tool-group__chevron-wrap";
  chevronWrap.innerHTML = CHEVRON_SVG;

  metaEl.append(timeEl, chevronWrap);
  summary.append(iconEl, labelEl, metaEl);

  const list = doc.createElement("div");
  list.className = "ai-agent-tool-group__list";

  details.append(summary, list);

  let userToggled = false;
  let startedAt = Date.now();
  const cards = [];

  summary.addEventListener("click", () => {
    userToggled = true;
  });

  function formatCount(n) {
    if (n === 1) return "أداة واحدة";
    if (n === 2) return "أداتان";
    return `${n} أدوات`;
  }

  function refresh() {
    const total = cards.length;
    if (!total) return;

    let running = 0;
    let awaiting = 0;
    let errors = 0;
    let aborted = 0;
    let done = 0;

    for (const c of cards) {
      const st = c.dataset?.status || "pending";
      if (st === "running") running++;
      else if (st === "awaiting-approval") awaiting++;
      else if (st === "error") errors++;
      else if (st === "aborted") aborted++;
      else if (st === "success") done++;
    }

    const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    let state = "success";
    if (awaiting > 0) {
      state = "awaiting-approval";
      iconEl.innerHTML = SHIELD_SVG;
      labelEl.textContent = `بانتظار موافقتك (${formatCount(awaiting)})`;
      timeEl.textContent = "";
    } else if (running > 0) {
      state = "running";
      iconEl.innerHTML = SPINNER_SVG;
      labelEl.textContent = total === 1 ? "جاري تنفيذ أداة…" : `جاري تنفيذ ${formatCount(total)}…`;
      timeEl.textContent = "";
    } else if (errors > 0) {
      state = "error";
      iconEl.innerHTML = ERROR_SVG;
      labelEl.textContent = `تم تنفيذ ${formatCount(total)} · ${errors === 1 ? "خطأ واحد" : `${errors} أخطاء`}`;
      timeEl.textContent = `${totalSec}s`;
    } else if (aborted > 0 && done === 0) {
      state = "aborted";
      iconEl.innerHTML = ERROR_SVG;
      labelEl.textContent = `تم إلغاء ${formatCount(aborted)}`;
      timeEl.textContent = "";
    } else {
      state = "success";
      iconEl.innerHTML = CHECK_SVG;
      labelEl.textContent = `تم تنفيذ ${formatCount(total)}`;
      timeEl.textContent = `${totalSec}s`;
    }

    details.dataset.groupState = state;
    iconEl.className = `ai-agent-tool-group__icon ai-agent-tool-group__icon--${state}`;

    // Single tool card: keep concise; multiple cards: auto-collapse when cleanly done.
    if (!userToggled) {
      const shouldOpen = running > 0 || awaiting > 0 || errors > 0 || (total === 1 && aborted > 0);
      details.open = shouldOpen;
    }
  }

  details.addCard = function addCard(card) {
    if (!cards.length) startedAt = Date.now();
    cards.push(card);
    list.appendChild(card);
    if (typeof card.addEventListener === "function") {
      card.addEventListener("toolcard:state", refresh);
    }
    refresh();
  };

  details.refresh = refresh;
  return details;
}
