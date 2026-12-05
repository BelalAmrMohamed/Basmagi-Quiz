// Creator stats card on admin profiles.
//  - Public for everyone: total lesson/notebook views, total quiz attempts, per-item breakdown
//    (top 10 per type, "show all" loads the rest). Numbers come from the public counters only.
//  - Only on the creator's own dashboard: most-reported questions (verified token required).
import { escapeHtml } from "../home/escape-html.js";

const TABS = [
  { key: "lessons", label: "الدروس", unit: "مشاهدة", total: "lessonViews" },
  { key: "notebooks", label: "الدفاتر", unit: "مشاهدة", total: "notebookViews" },
  { key: "quizzes", label: "الامتحانات", unit: "محاولة", total: "quizAttempts" },
];

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

/** Safe in-site link only (items come from the API, but never trust hrefs blindly). */
const safeHref = (h) => (typeof h === "string" && /^\/(lesson|notebook|quiz)\/[^\s"'<>]+$/.test(h) ? h : null);

export function itemRowHtml(item, unit, max) {
  const pct = max > 0 ? Math.max(2, Math.round((item.count / max) * 100)) : 0;
  const href = safeHref(item.href);
  const title = escapeHtml(item.title || "بدون عنوان");
  return `<li class="creator-stats__row">
    <span class="creator-stats__title" dir="auto">${href ? `<a href="${escapeHtml(href)}">${title}</a>` : title}</span>
    <span class="creator-stats__count">${fmt(item.count)} <small>${unit}</small></span>
    <span class="creator-stats__bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
  </li>`;
}

export function statsHtml(stats, activeKey = "lessons") {
  const t = stats.totals || {};
  const tiles = TABS.map((tab) => `<div class="creator-stats__tile"><strong>${fmt(t[tab.total])}</strong><span>${tab.unit === "محاولة" ? "محاولة على الامتحانات" : `مشاهدة ${tab.label}`}</span></div>`).join("");
  const tabs = TABS.map((tab) => `<button type="button" class="creator-stats__tab${tab.key === activeKey ? " is-active" : ""}" data-tab="${tab.key}" aria-pressed="${tab.key === activeKey}">${tab.label} (${fmt(stats[tab.key]?.count)})</button>`).join("");
  const tab = TABS.find((x) => x.key === activeKey) || TABS[0];
  const group = stats[tab.key] || { items: [] };
  const max = Math.max(0, ...group.items.map((i) => i.count));
  const rows = group.items.length
    ? `<ul class="creator-stats__list">${group.items.map((i) => itemRowHtml(i, tab.unit, max)).join("")}</ul>`
    : `<p class="creator-stats__empty">لا يوجد محتوى بعد.</p>`;
  const more = group.hasMore ? `<button type="button" class="creator-stats__more" data-more="1">عرض الكل</button>` : "";
  return `<h3>إحصائيات المحتوى</h3><div class="creator-stats__tiles">${tiles}</div>
    <div class="creator-stats__tabs" role="group" aria-label="نوع المحتوى">${tabs}</div>${rows}${more}
    <div class="creator-stats__reports" data-reports hidden></div>`;
}

export function reportsHtml(items) {
  if (!items.length) return "";
  const rows = items.map((r) => {
    const href = safeHref(r.href);
    const title = escapeHtml(r.quizTitle || "امتحان");
    return `<li class="creator-stats__row">
      <span class="creator-stats__title" dir="auto">${href ? `<a href="${escapeHtml(href)}">${title}</a>` : title} — سؤال ${fmt(r.questionNumber)}</span>
      <span class="creator-stats__count">${fmt(r.total)} <small>بلاغ${r.pending ? ` (${fmt(r.pending)} معلّق)` : ""}</small></span>
    </li>`;
  }).join("");
  return `<h4>أكثر الأسئلة بلاغاً <small>(تظهر لك فقط)</small></h4><ul class="creator-stats__list">${rows}</ul>`;
}

export async function mountCreatorStats(root, { handle, own = false, token = null, fetchImpl = (...a) => fetch(...a) } = {}) {
  if (!root || !handle) return;
  const h = encodeURIComponent(String(handle).replace(/^@/, ""));
  let stats = null;
  let active = "lessons";
  let loadedAll = false;

  async function load(all) {
    const res = await fetchImpl(`/api/admin-stats?creatorStats=true&handle=${h}${all ? "&all=1" : ""}`);
    if (!res.ok) return null;
    return res.json();
  }
  async function loadReports() {
    if (!own || !token) return;
    try {
      const res = await fetchImpl("/api/admin-stats", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "creator-reports" }),
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const box = root.querySelector("[data-reports]");
      const html = reportsHtml(Array.isArray(data.items) ? data.items : []);
      if (box && html) { box.innerHTML = html; box.hidden = false; }
    } catch (_) { /* optional block */ }
  }
  function render() {
    root.innerHTML = statsHtml(stats, active);
    root.hidden = false;
    root.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { active = b.dataset.tab; render(); void loadReports(); }));
    root.querySelector("[data-more]")?.addEventListener("click", async () => {
      if (loadedAll) return;
      const full = await load(true).catch(() => null);
      if (full) { stats = full; loadedAll = true; render(); void loadReports(); }
    });
  }

  try {
    stats = await load(false);
  } catch (_) { stats = null; }
  if (!stats) { root.hidden = true; return; }
  render();
  void loadReports();
}
