// Tool usage statistics card for the AI Agent Settings "Usage" section.
// Displays calls / errors / declined recorded locally on this device.
import { pick } from "../core/ui-strings.js";
import { readToolStats, resetToolStats } from "../core/tool-stats.js";

const ICON_CHEVRON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const ICON_COPY =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
const ICON_TRASH =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';
const ICON_EMPTY =
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>';

export function createToolStatsSettings(doc = document) {
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  const card = el("div", "ai-set-card ai-set-stats");
  const kpiRow = el("div", "ai-set-stats__kpis");
  const details = el("details", "ai-set-stats__details");
  const summary = el("summary", "ai-set-stats__summary");
  const summaryTitle = el("span", "ai-set-stats__summary-title", pick({ ar: "تفاصيل الأدوات", en: "Tool breakdown" }));
  const summaryCount = el("span", "ai-set-stats__summary-count");
  const chevron = el("span", "ai-set-stats__chevron");
  chevron.innerHTML = ICON_CHEVRON;
  summary.append(summaryTitle, summaryCount, chevron);

  const body = el("div", "ai-set-stats__body");
  details.append(summary, body);

  const actions = el("div", "ai-set-actions ai-set-stats__actions");
  const copyBtn = el("button", "ai-set-btn ai-set-stats__btn");
  copyBtn.type = "button";
  copyBtn.innerHTML = `${ICON_COPY}<span>${pick({ ar: "نسخ JSON", en: "Copy JSON" })}</span>`;
  const resetBtn = el("button", "ai-set-btn ai-set-btn--danger ai-set-stats__btn");
  resetBtn.type = "button";
  resetBtn.innerHTML = `${ICON_TRASH}<span>${pick({ ar: "تصفير الإحصاءات", en: "Reset stats" })}</span>`;
  const status = el("span", "ai-set-status ai-set-stats__status");
  status.setAttribute("role", "status");
  actions.append(copyBtn, resetBtn, status);

  let copyTimer = null;
  const flashStatus = (text, kind) => {
    if (copyTimer) clearTimeout(copyTimer);
    status.className = `ai-set-status ai-set-stats__status${kind ? ` ai-set-status--${kind}` : ""}`;
    status.textContent = text;
    copyTimer = setTimeout(() => { status.textContent = ""; }, 2200);
  };

  const makeKpi = (label, value, mod) => {
    const tile = el("div", `ai-set-stats__kpi${mod ? ` ai-set-stats__kpi--${mod}` : ""}`);
    tile.append(
      el("span", "ai-set-stats__kpi-value", String(value)),
      el("span", "ai-set-stats__kpi-label", label),
    );
    return tile;
  };

  const render = () => {
    const stats = readToolStats();
    const rows = Object.entries(stats).sort(
      (a, b) => b[1].errors - a[1].errors || b[1].calls - a[1].calls,
    );

    const totals = rows.reduce(
      (acc, [, r]) => ({
        calls: acc.calls + (Number(r.calls) || 0),
        errors: acc.errors + (Number(r.errors) || 0),
        declined: acc.declined + (Number(r.declined) || 0),
      }),
      { calls: 0, errors: 0, declined: 0 },
    );

    kpiRow.textContent = "";
    kpiRow.append(
      makeKpi(pick({ ar: "استدعاءات", en: "Calls" }), totals.calls, "calls"),
      makeKpi(pick({ ar: "أخطاء", en: "Errors" }), totals.errors, totals.errors > 0 ? "errors" : ""),
      makeKpi(pick({ ar: "مرفوضة", en: "Declined" }), totals.declined, totals.declined > 0 ? "declined" : ""),
    );

    summaryCount.textContent = rows.length
      ? pick({ ar: `${rows.length} أداة`, en: `${rows.length} tools` })
      : pick({ ar: "فارغ", en: "Empty" });

    body.textContent = "";
    if (!rows.length) {
      const empty = el("div", "ai-set-stats__empty");
      const iconWrap = el("span", "ai-set-stats__empty-icon");
      iconWrap.innerHTML = ICON_EMPTY;
      empty.append(
        iconWrap,
        el("strong", "", pick({ ar: "لا توجد إحصاءات أدوات بعد", en: "No tool statistics yet" })),
        el("span", "", pick({ ar: "تظهر هنا تلقائيًا بعد استخدام المساعد للأدوات على هذا الجهاز.", en: "They appear here automatically once the assistant calls tools on this device." })),
      );
      body.appendChild(empty);
    } else {
      const wrap = el("div", "ai-set-stats__table-wrap");
      const table = el("table", "ai-set-stats__table");
      const thead = el("thead");
      const headRow = el("tr");
      for (const h of [
        pick({ ar: "الأداة", en: "Tool" }),
        pick({ ar: "استدعاءات", en: "Calls" }),
        pick({ ar: "أخطاء", en: "Errors" }),
        pick({ ar: "مرفوضة", en: "Declined" }),
      ]) {
        headRow.appendChild(el("th", "", h));
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = el("tbody");
      for (const [name, r] of rows) {
        const tr = el("tr");
        if (r.lastError) tr.title = r.lastError;
        tr.appendChild(el("td", "ai-set-stats__tool", name));
        tr.appendChild(el("td", "ai-set-stats__num", String(r.calls || 0)));
        const errTd = el("td", "ai-set-stats__num");
        errTd.appendChild(el("span", r.errors > 0 ? "ai-set-stats__pill ai-set-stats__pill--error" : "", String(r.errors || 0)));
        tr.appendChild(errTd);
        const decTd = el("td", "ai-set-stats__num");
        decTd.appendChild(el("span", r.declined > 0 ? "ai-set-stats__pill ai-set-stats__pill--warn" : "", String(r.declined || 0)));
        tr.appendChild(decTd);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      body.appendChild(wrap);
    }

    copyBtn.disabled = !rows.length;
    resetBtn.disabled = !rows.length;
  };

  copyBtn.addEventListener("click", async () => {
    try {
      await globalThis.navigator?.clipboard?.writeText(JSON.stringify(readToolStats(), null, 2));
      flashStatus(pick({ ar: "تم نسخ JSON ✓", en: "Copied JSON ✓" }), "saved");
    } catch {
      flashStatus(pick({ ar: "تعذّر النسخ.", en: "Copy failed." }), "error");
    }
  });

  resetBtn.addEventListener("click", () => {
    resetToolStats();
    render();
    flashStatus(pick({ ar: "تم تصفير الإحصاءات", en: "Stats cleared" }), "cleared");
  });

  details.open = true;
  render();
  card.append(kpiRow, details, actions);
  return card;
}
