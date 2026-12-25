// Collapsed settings table: tool calls / errors / declines on this device.
import { pick } from "../core/ui-strings.js";
import { readToolStats, resetToolStats } from "../core/tool-stats.js";

export function createToolStatsSettings(doc = document) {
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const details = el("details", "ai-set-card ai-set-stats");
  details.appendChild(el("summary", "", pick({ ar: "إحصاءات الأدوات", en: "Tool statistics" })));
  const body = el("div", "ai-set-stats__body");
  details.appendChild(body);
  const render = () => {
    body.textContent = "";
    const rows = Object.entries(readToolStats()).sort((a, b) => b[1].errors - a[1].errors || b[1].calls - a[1].calls);
    const table = el("table", "ai-set-stats__table");
    const addRow = (cells, tag, title) => {
      const tr = el("tr");
      if (title) tr.title = title;
      for (const value of cells) tr.appendChild(el(tag, "", value));
      table.appendChild(tr);
    };
    addRow([pick({ ar: "الأداة", en: "Tool" }), pick({ ar: "استدعاءات", en: "Calls" }), pick({ ar: "أخطاء", en: "Errors" }), pick({ ar: "مرفوضة", en: "Declined" })], "th");
    for (const [name, r] of rows) addRow([name, String(r.calls), String(r.errors), String(r.declined)], "td", r.lastError);
    body.appendChild(rows.length ? table : el("p", "", pick({ ar: "لا توجد بيانات بعد.", en: "No data yet." })));
    const button = (text, onClick) => {
      const b = el("button", "ai-set-btn", text);
      b.type = "button";
      b.addEventListener("click", onClick);
      body.appendChild(b);
    };
    button(pick({ ar: "نسخ JSON", en: "Copy JSON" }), () => { void globalThis.navigator?.clipboard?.writeText(JSON.stringify(readToolStats(), null, 2)); });
    button(pick({ ar: "تصفير", en: "Reset" }), () => { resetToolStats(); render(); });
  };
  details.addEventListener("toggle", () => { if (details.open) render(); });
  return details;
}
