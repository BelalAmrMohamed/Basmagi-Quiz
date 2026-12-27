// public/src/features/control/site-panel.js
// Developer-only panel on /control: the home header's exam countdown, and the guide events
// (MCP URL copies, draft links opened, "was this helpful?" votes). API: api/_siteSettings.js.
import { getToken, getAdminRoleInfo, isAdminAuthenticated } from "../../shared/adminAuth.js";
import { cleanCountdown, countdownText } from "../../shared/exam-countdown.js";
import { DOCS_LINKS, DOCS_SECTIONS } from "../documents/docs-nav.js";

const $ = (id) => document.getElementById(id);

async function call(action, body = {}) {
  const res = await fetch("/api/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
    body: JSON.stringify({ action, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "تعذر تنفيذ العملية.");
  return data;
}

const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
const formValue = () => ({ show: $("countdownShow").checked, date: $("countdownDate").value });

function preview() {
  const value = cleanCountdown(formValue());
  $("countdownPreview").textContent = value ? countdownText(value) || "(العداد مخفي)" : "اختر تاريخًا";
}

async function loadSettings() {
  try {
    const { countdown } = await call("site-settings-get");
    $("countdownDate").value = countdown.date;
    $("countdownShow").checked = countdown.show;
    preview();
  } catch (e) {
    $("countdownMsg").textContent = e.message;
  }
}

async function save(event) {
  event.preventDefault();
  $("countdownSave").disabled = true;
  try {
    await call("site-settings-save", { countdown: formValue() });
    $("countdownMsg").textContent = "تم الحفظ.";
  } catch (e) {
    $("countdownMsg").textContent = e.message;
  } finally {
    $("countdownSave").disabled = false;
  }
}

const pageName = (slug) => DOCS_LINKS.find((l) => l.href === `/${slug}`)?.label || slug;
const sectionName = (slug, id) => id === "page" ? "الصفحة كاملة" : DOCS_SECTIONS[`/${slug}`]?.find(([hash]) => hash === `#${id}`)?.[1] || id;

function table(headings, rows) {
  const t = document.createElement("table");
  const line = (cells, tag) => {
    const tr = document.createElement("tr");
    tr.append(...cells.map((c) => el(tag, String(c))));
    return tr;
  };
  t.append(line(headings, "th"), ...rows.map((r) => line(r, "td")));
  return t;
}

async function loadEvents() {
  const host = $("eventsList");
  try {
    const { events } = await call("site-events-list");
    const total = (name) => events.find((e) => e.name === name)?.count || 0;
    const votes = new Map();
    for (const { name, count } of events) {
      const m = /^helpful_(yes|no):([^:]+):(.+)$/.exec(name);
      if (!m) continue;
      const key = `${m[2]}:${m[3]}`;
      const row = votes.get(key) || { slug: m[2], id: m[3], yes: 0, no: 0 };
      row[m[1]] += count;
      votes.set(key, row);
    }
    host.replaceChildren(
      el("p", `نسخ رابط MCP: ${total("mcp_copy")} · فتح مسودة من رابط: ${total("draft_open")}`),
      // the most "no" votes first: those are the steps to rewrite
      votes.size
        ? table(["الصفحة", "القسم", "مفيد", "غير مفيد"], [...votes.values()].sort((a, b) => b.no - a.no).map((v) => [pageName(v.slug), sectionName(v.slug, v.id), v.yes, v.no]))
        : el("p", "لا توجد تقييمات بعد."),
    );
  } catch (e) {
    host.textContent = e.message;
  }
}

function init() {
  const section = $("siteSection");
  if (!section || !isAdminAuthenticated() || !getAdminRoleInfo()?.isOwner) return; // developers only
  section.hidden = false;
  $("countdownForm").addEventListener("submit", save);
  $("countdownForm").addEventListener("input", () => { $("countdownMsg").textContent = ""; preview(); });
  $("eventsRefresh").addEventListener("click", loadEvents);
  void loadSettings();
  void loadEvents();
}

init();
