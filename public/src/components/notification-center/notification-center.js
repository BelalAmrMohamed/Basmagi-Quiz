// =============================================================================
// public/src/components/notification-center/notification-center.js
// Admin notification center (bell entry in the sidebar + panel), like YouTube's.
//
// - Entry: #notificationCenterItem in the sidebar (scripts/partials/sidebar.html), hidden
//   until a signed-in admin is found. side-menu.js calls initNotificationCenter().
// - Data: POST /api/admin { action: "notifications-*" } (api/_notifications.js). The server
//   creates notifications (sign-in, uploads, reports, ...); this file lists/reads/deletes them.
// - Opening the panel marks everything as read (no button). Rows that were unread when the panel
//   opened keep their highlight until it closes, so "what is new" stays visible.
// - Each row has a "more" menu: hide this notification, mute its type (stays listed, no badge),
//   or hide its type (never stored). Types that cannot be muted only offer "hide this".
// - Wording is built here from `type` + `count` + `meta`, so grouped rows ("3 new reports on X")
//   and wording changes need no migration.
// - Database text (report reasons are typed by anonymous students) is written with
//   textContent only, never innerHTML.
// Not to be confused with ../notifications/notifications.js (transient toasts).
// =============================================================================

import { getToken, getAdminRoleInfo } from "../../shared/adminAuth.js";
import { hasStudentHint, getOwnerKey, getStudentSession, studentRequest } from "../../shared/studentAuth.js";
import { showNotification } from "../notifications/notifications.js";

const POLL_MS = 60_000;
const PAGE = 20;
const TOAST_KEY = "bq-nc-toasted"; // welcome toast: once per browser while it is unread
const REFRESH_EVENT = "bq:notifications-refresh";

// ── Wording ──────────────────────────────────────────────────────────────────

const KIND_NOUN = { quiz: "امتحان", lesson: "درس", notebook: "دفتر", youtube: "عنصر يوتيوب" };
const METRIC_NOUN = { attempts: "محاولة", views: "مشاهدة" };
const fmt = (n) => Number(n).toLocaleString("en");
const q = (s) => `«${s}»`;

export function describe(n) {
  const m = n.meta || {};
  const count = n.count || 1;
  const base = { tone: "primary", title: n.title, body: n.body || "", href: n.href || null };

  switch (n.type) {
    case "welcome":
      return { ...base, tone: "admin", newTab: true };

    case "upload": {
      const noun = KIND_NOUN[m.kind] || "عنصر";
      return {
        ...base,
        tone: "success",
        title: count > 1 ? `تم رفع ${fmt(count)} ${noun} بنجاح` : `تم رفع ${noun} بنجاح`,
        body: count > 1 ? (m.itemTitle ? `آخرها: ${m.itemTitle}` : "") : (m.itemTitle || n.title),
        href: count > 1 ? "/profile" : n.href,
      };
    }

    case "follow_upload": {
      // A student's inbox: something new from an admin/developer or a course they follow.
      const noun = KIND_NOUN[m.kind] || "عنصر";
      return {
        ...base,
        tone: "success",
        title: n.title,
        body: count > 1 ? `رفع ${fmt(count)} ${noun}، آخرها: ${m.itemTitle || ""}` : `رفع ${noun} جديد: ${m.itemTitle || n.body || ""}`,
        href: n.href || (m.handle ? `/@${m.handle}` : null),
      };
    }

    case "report_new": {
      const quiz = m.quizTitle || n.title;
      const qn = Number.isInteger(m.questionIndex) ? m.questionIndex + 1 : null;
      return {
        ...base,
        tone: "warning",
        title: count > 1 ? `${fmt(count)} بلاغات جديدة على ${q(quiz)}` : `بلاغ جديد على ${q(quiz)}`,
        body: count > 1 ? (m.reason ? `آخرها: ${m.reason}` : "") : `${qn ? `السؤال ${qn}: ` : ""}${m.reason || n.body || ""}`,
        href: "/reports",
      };
    }

    case "report_closed": {
      const quiz = m.quizTitle || n.title;
      const what = m.status === "resolved" ? "حل" : "تجاهل";
      return {
        ...base,
        tone: "success",
        title: count > 1 ? `تم ${what} ${fmt(count)} بلاغات على ${q(quiz)}` : `تم ${what} بلاغ على ${q(quiz)}`,
        body: "قام مشرف آخر بمراجعة البلاغ.",
        href: "/reports",
      };
    }

    case "milestone": {
      const noun = KIND_NOUN[m.kind] || "عنصر";
      return {
        ...base,
        title: `${q(m.itemTitle || n.title)} وصل إلى ${fmt(m.value)} ${METRIC_NOUN[m.metric] || ""}`.trim(),
        body: `إنجاز جديد لـ${noun} الذي نشرته 🎉`,
      };
    }

    case "level_up":
      return { ...base, title: `ارتقيت إلى المستوى ${m.level ?? n.title}`, body: "استمر في التقدّم!" };

    case "badge": {
      const gained = m.gained > 1 ? `${fmt(m.gained)} شارات جديدة` : "شارة جديدة";
      return { ...base, title: `حصلت على ${gained}`, body: m.total ? `إجمالي شاراتك: ${fmt(m.total)}` : "" };
    }

    case "storage_warning":
      return { ...base, tone: "danger" };

    case "announcement":
      return { ...base, tone: "admin" };

    case "admin_request":
      return {
        ...base,
        tone: "admin",
        title: count > 1 ? `${fmt(count)} طلبات انضمام جديدة كمشرف` : "طلب انضمام جديد كمشرف",
        body: count > 1 ? (m.name ? `آخرها: ${m.name}` : "") : n.body || m.name || "",
        href: "/control",
      };

    default:
      return base;
  }
}

// Shown in the "important" tab and pinned to the top while unread. Keep in sync with
// IMPORTANT_TYPES in api/_notifications.js.
const IMPORTANT = new Set(["welcome", "announcement", "report_new", "storage_warning", "admin_request", "new_device"]);
const rank = (n) => (isUnread(n) && IMPORTANT.has(n.type) ? 0 : 1);

// ── Preferences (mute types) ─────────────────────────────────────────────────
// Keep in sync with MUTABLE_TYPES in api/_notifications.js. `welcome`, `storage_warning` and
// `new_device` (a security signal) are never mutable (the server refuses them too).

export const MUTABLE_TYPES = [
  { type: "announcement", label: "إعلانات المطوّرين", hint: "رسائل عامة من فريق المنصة." },
  { type: "report_new", label: "بلاغات على امتحاناتي", hint: "بلاغ عن سؤال في امتحانك" },
  { type: "report_closed", label: "إغلاق البلاغات", hint: "مشرف آخر تعامل مع بلاغ لك" },
  { type: "milestone", label: "الإنجازات", hint: "عدد مشاهدات كبير على محتواك" },
  { type: "level_up", label: "الارتقاء بالمستوى", hint: "عند وصولك إلى مستوى جديد." },
  { type: "badge", label: "الشارات الجديدة", hint: "عند حصولك على شارة." },
  { type: "upload", label: "تأكيد رفع المحتوى", hint: "رسالة «تم الرفع بنجاح» على المحتوى" },
  { type: "follow_upload", label: "جديد ما تتابعه", hint: "رفع جديد في المواد أو لدى المطوّرين الذين تتابعهم" },
];

// ── Icons (24×24 stroke paths) ───────────────────────────────────────────────

const ICONS = {
  welcome: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 3v4M21 5h-4"/>',
  upload: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  report_new: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
  report_closed: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  milestone: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  level_up: '<path d="m12 3 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9z"/>',
  badge: '<circle cx="12" cy="8" r="6"/><path d="M15.5 12.9 17 22l-5-3-5 3 1.5-9.1"/>',
  storage_warning: '<path d="m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  admin_request: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  new_device: '<rect x="2" y="4" width="14" height="11" rx="2"/><path d="M6 19h6"/><rect x="18" y="8" width="4" height="11" rx="1"/>',
  announcement: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
  _default: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
};

function svg(paths, size = 20) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  e.setAttribute("viewBox", "0 0 24 24");
  e.setAttribute("width", size);
  e.setAttribute("height", size);
  e.setAttribute("fill", "none");
  e.setAttribute("stroke", "currentColor");
  e.setAttribute("stroke-width", "2");
  e.setAttribute("stroke-linecap", "round");
  e.setAttribute("stroke-linejoin", "round");
  e.setAttribute("aria-hidden", "true");
  e.innerHTML = paths; // static strings from ICONS above, never user data
  return e;
}

// ── Time ─────────────────────────────────────────────────────────────────────

const rtf = (() => {
  try { return new Intl.RelativeTimeFormat("ar", { numeric: "auto" }); } catch { return null; }
})();

function timeAgo(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.round((t - Date.now()) / 1000);
  const abs = Math.abs(s);
  if (!rtf) return new Date(t).toLocaleDateString("ar");
  if (abs < 45) return "الآن";
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(s / 86400), "day");
  return new Date(t).toLocaleDateString("ar", { year: "numeric", month: "short", day: "numeric" });
}

// ── API ──────────────────────────────────────────────────────────────────────

// Student inbox: same panel, other endpoints (api/_follows.js). Admin-only actions do not exist there.
const STUDENT_ACTION = {
  "notifications-list": "student-notifications",
  "notifications-count": "student-notifications-count",
  "notifications-read": "student-notifications-read",
  "notifications-read-all": "student-notifications-read",
  "notifications-delete": "student-notifications-delete",
  "notifications-prefs-get": "student-notifications-prefs-get",
  "notifications-prefs-set": "student-notifications-prefs-set",
};

async function callStudent(body) {
  if ((getOwnerKey() || null) !== ownerId) {
    items = [];
    unread = 0;
    renderBadge();
    throw new Error("account-changed");
  }
  const action = STUDENT_ACTION[body.action];
  if (!action) throw new Error("unsupported");
  const session = await getStudentSession();
  if (!session) throw new Error("no-session");
  const { action: _a, ...rest } = body;
  const payload = body.action === "notifications-read-all" ? { all: true } : rest;
  const res = await studentRequest(action, { method: "POST", body: payload, token: session.accessToken });
  if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
  return res.data;
}

async function call(body) {
  if (studentMode) return callStudent(body);
  const token = getToken();
  if (!token) throw new Error("no-session");
  // The token follows the ACTIVE account (it is read fresh on every call). If the account
  // changed under this page (a switch made in another tab), never show or mutate the
  // previous account's inbox with the new account's token.
  if ((getAdminRoleInfo()?.id || null) !== ownerId) {
    items = [];
    unread = 0;
    renderBadge();
    throw new Error("account-changed");
  }
  const res = await fetch("/api/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ── State ────────────────────────────────────────────────────────────────────

let started = false;
let studentMode = false; // true: the signed-in user is a student (no admin row)
let listenersBound = false;
let ownerId = null; // admin_users.id whose inbox is on screen
let retried = false;
let trigger = null, badge = null, panel = null, backdrop = null;
let listEl = null, footEl = null;
let fresh = new Set(); // ids that were unread when the panel opened: highlighted until it closes
let autoReading = false;
let menuEl = null, menuBtn = null; // the open "more" menu and the button that owns it
let items = [];
let view = "list"; // "list" | "prefs"
let muted = new Set();
let quiet = new Set(); // digest types: listed, but never counted in the badge
let tab = "all"; // "all" | "important"
let tabsEl = null;
let prefsState = "idle"; // idle | loading | ready | error
let prefsSave = Promise.resolve();
let gearBtn = null, prefsLabel = null;
const oldest = () => items.reduce((m, n) => (!m || n.updated_at < m ? n.updated_at : m), null);
let unread = 0;
let hasMore = false;
let loading = false;
let isOpen = false;
let pollTimer = null;
let failures = 0;

const isMobile = () => window.matchMedia("(max-width: 768px)").matches;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function renderBadge() {
  if (badge) {
    badge.hidden = unread <= 0;
    badge.textContent = unread > 99 ? "99+" : String(unread);
  }
  if (trigger) trigger.setAttribute("aria-label", unread > 0 ? `الإشعارات، ${unread} غير مقروء` : "الإشعارات");
}

const isUnread = (n) => !n.read_at || fresh.has(n.id);

// ── Panel DOM ────────────────────────────────────────────────────────────────

function loadStylesheet() {
  if (document.getElementById("notification-center-css")) return;
  const link = document.createElement("link");
  link.id = "notification-center-css";
  link.rel = "stylesheet";
  link.href = new URL("./notification-center.css", import.meta.url).href;
  document.head.appendChild(link);
}

function buildPanel() {
  loadStylesheet();

  backdrop = el("div", "nc-backdrop");
  backdrop.hidden = true;
  backdrop.addEventListener("click", () => close());

  panel = el("section", "nc-panel");
  panel.id = "notificationCenterPanel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "الإشعارات");
  panel.hidden = true;

  const head = el("header", "nc-head");
  gearBtn = el("button", "nc-gear");
  gearBtn.type = "button";
  gearBtn.setAttribute("aria-label", "إعدادات الإشعارات");
  gearBtn.appendChild(svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', 18));
  gearBtn.addEventListener("click", () => setView(view === "prefs" ? "list" : "prefs"));
  const closeBtn = el("button", "nc-close", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "إغلاق");
  closeBtn.addEventListener("click", () => close({ returnFocus: true }));

  // The tabs take the place of a title. In the settings view a label takes their place.
  tabsEl = el("div", "nc-tabs");
  tabsEl.setAttribute("role", "group");
  tabsEl.setAttribute("aria-label", "تصفية الإشعارات");
  for (const [key, label] of [["all", "الكل"], ["important", "المهم"]]) {
    const b = el("button", "nc-tab", label);
    b.type = "button";
    b.dataset.tab = key;
    b.setAttribute("aria-pressed", String(key === tab));
    b.addEventListener("click", () => setTab(key));
    tabsEl.appendChild(b);
  }
  prefsLabel = el("span", "nc-head-label", "إعدادات الإشعارات");
  prefsLabel.hidden = true;
  head.append(tabsEl, prefsLabel, gearBtn, closeBtn);

  listEl = el("ul", "nc-list");
  listEl.setAttribute("aria-live", "polite");
  footEl = el("div", "nc-foot");

  panel.tabIndex = -1;
  listEl.addEventListener("scroll", closeMenu, { passive: true });
  panel.append(head, listEl, footEl);
  document.body.append(backdrop, panel);
}

function renderList() {
  if (!listEl) return;
  closeMenu();
  listEl.textContent = "";
  footEl.textContent = "";

  if (view === "prefs") { renderPrefs(); return; }

  if (loading && !items.length) {
    for (let i = 0; i < 3; i++) listEl.appendChild(el("li", "nc-skeleton"));
    return;
  }

  if (!items.length) {
    const empty = el("li", "nc-empty");
    const icon = el("span", "nc-empty-icon");
    icon.appendChild(svg('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>', 28));
    empty.append(
      icon,
      el("strong", "", tab === "important" ? "لا توجد إشعارات مهمة" : "لا توجد إشعارات بعد"),
      el("span", "", tab === "important" ? "هنا تظهر الإعلانات والبلاغات الجديدة وتحذيرات التخزين." : "ستظهر هنا عمليات الرفع، والبلاغات على امتحاناتك، وإنجازاتك."),
    );
    listEl.appendChild(empty);
    return;
  }

  // Unread important items first; `items` itself stays newest-first (it drives paging).
  for (const n of [...items].sort((a, b) => rank(a) - rank(b))) listEl.appendChild(renderItem(n));

  if (hasMore) {
    const more = el("button", "nc-more", "عرض المزيد");
    more.type = "button";
    more.addEventListener("click", loadMore);
    footEl.appendChild(more);
  }
}

function setTab(next) {
  if (tab === next) return;
  tab = next;
  for (const b of tabsEl.children) b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
  items = [];
  hasMore = false;
  loading = false;
  renderList();
  loadFirstPage();
}

function setView(next) {
  view = next;
  const prefs = view === "prefs";
  if (prefsLabel) prefsLabel.hidden = !prefs;
  if (tabsEl) tabsEl.hidden = prefs;
  if (gearBtn) {
    gearBtn.classList.toggle("nc-gear-on", prefs);
    gearBtn.setAttribute("aria-label", prefs ? "العودة إلى الإشعارات" : "إعدادات الإشعارات");
    gearBtn.setAttribute("aria-pressed", String(prefs));
  }
  if (prefs) {
    loadPrefs();
  } else {
    loadFirstPage({ silent: items.length > 0 }); // muted types are filtered server-side: refresh
  }
  renderList();
  position();
}

async function loadPrefs() {
  prefsState = "loading";
  try {
    const data = await call({ action: "notifications-prefs-get" });
    muted = new Set(data.muted || []);
    quiet = new Set(data.quiet || []);
    prefsState = "ready";
  } catch {
    prefsState = "error";
  }
  if (isOpen && view === "prefs") renderList();
}

const MODES = [
  ["on", "تنبيه", "يصلك الإشعار ويُحسب في العدّاد"],
  ["quiet", "صامت", "يظهر في القائمة بدون عدّاد"],
  ["off", "إيقاف", "لن يُنشأ إشعار"],
];
const modeOf = (type) => (muted.has(type) ? "off" : quiet.has(type) ? "quiet" : "on");

function renderPrefs() {
  if (prefsState === "loading" || prefsState === "idle") {
    for (let i = 0; i < 4; i++) listEl.appendChild(el("li", "nc-skeleton"));
    return;
  }
  if (prefsState === "error") {
    const li = el("li", "nc-empty");
    li.append(el("strong", "", "تعذّر تحميل الإعدادات"), el("span", "", "تحقق من اتصالك بالإنترنت."));
    const retry = el("button", "nc-more", "إعادة المحاولة");
    retry.type = "button";
    retry.addEventListener("click", loadPrefs);
    li.appendChild(retry);
    listEl.appendChild(li);
    return;
  }

  listEl.appendChild(el("li", "nc-pref-intro", "«صامت» يُبقي الإشعار في القائمة بدون عدّاد، و«إيقاف» يمنع وصوله تمامًا. يمكنك التغيير في أي وقت."));
  for (const t of MUTABLE_TYPES) {
    const li = el("li", "nc-pref");
    const text = el("span", "nc-pref-text");
    text.append(el("strong", "nc-pref-label", t.label), el("span", "nc-pref-hint", t.hint));
    const seg = el("span", "nc-seg");
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", t.label);
    for (const [mode, label, title] of MODES) {
      const b = el("button", "nc-seg-btn", label);
      b.type = "button";
      b.title = title;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(modeOf(t.type) === mode));
      b.addEventListener("click", () => setMode(t.type, mode, seg));
      seg.appendChild(b);
    }
    li.append(text, seg);
    listEl.appendChild(li);
  }
  listEl.appendChild(el("li", "nc-pref-note", "رسالة الترحيب وتحذيرات مساحة التخزين تصلك دائمًا."));
}

function paintSeg(seg, type) {
  const cur = modeOf(type);
  [...seg.children].forEach((b, i) => b.setAttribute("aria-checked", String(MODES[i][0] === cur)));
}

function setMode(type, mode, seg) {
  changeMode(type, mode, () => paintSeg(seg, type));
}

/**
 * Sets one type to on / quiet / off. Optimistic, saved in order (the last change wins), and
 * reverted with an error toast when the save fails. The server replaces BOTH lists, so when the
 * settings view was never opened the real lists are fetched first: otherwise saving one type from
 * a row's menu would silently un-mute everything else.
 */
function changeMode(type, mode, repaint = () => { }, { onSaved } = {}) {
  const prev = modeOf(type);
  if (prev === mode) return;
  const apply = (m) => {
    muted.delete(type);
    quiet.delete(type);
    if (m === "off") muted.add(type);
    if (m === "quiet") quiet.add(type);
  };
  apply(mode);
  repaint(); // optimistic
  prefsSave = prefsSave.then(async () => {
    try {
      if (prefsState !== "ready") {
        const cur = await call({ action: "notifications-prefs-get" });
        muted = new Set(cur.muted || []);
        quiet = new Set(cur.quiet || []);
        apply(mode);
        prefsState = "ready";
      }
      const data = await call({ action: "notifications-prefs-set", muted: [...muted], quiet: [...quiet] });
      if (typeof data.unread === "number") { unread = data.unread; renderBadge(); }
      if (onSaved) onSaved();
    } catch {
      apply(prev);
      repaint();
      showNotification("تعذّر حفظ الإعدادات", "حاول مرة أخرى.", "error");
    }
  });
}

function renderItem(n) {
  const d = describe(n);
  const unreadNow = isUnread(n);
  const li = el("li", `nc-item${unreadNow ? " nc-unread" : ""}${quiet.has(n.type) ? " nc-quiet" : ""}`);

  const main = el("button", "nc-item-main");
  main.type = "button";

  const icon = el("span", `nc-icon nc-tone-${d.tone}`);
  icon.appendChild(svg(ICONS[n.type] || ICONS._default));

  const text = el("span", "nc-text");
  const t = el("strong", "nc-item-title", d.title);
  t.dir = "auto";
  text.appendChild(t);
  if (d.body) {
    const b = el("span", "nc-item-body", d.body);
    b.dir = "auto";
    text.appendChild(b);
  }
  const time = el("time", "nc-time", timeAgo(n.updated_at));
  time.dateTime = n.updated_at;
  text.appendChild(time);
  if (unreadNow) text.appendChild(el("span", "nc-sr", "غير مقروء"));

  const dot = el("span", "nc-dot");
  dot.setAttribute("aria-hidden", "true");

  main.append(icon, text, dot);
  main.addEventListener("click", () => openItem(n, d));

  // The row button spans the full width; the menu button floats over its inline-end corner.
  const more = el("button", "nc-kebab");
  more.type = "button";
  more.setAttribute("aria-label", "المزيد من الخيارات");
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  more.appendChild(svg('<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>', 18));
  more.addEventListener("click", (e) => { e.stopPropagation(); toggleMenu(n, more); });

  li.append(main, more);
  return li;
}

// ── "More" menu ──────────────────────────────────────────────────────────────

// Wording for types that cannot be muted (they only get "hide this notification").
const TYPE_LABELS = Object.fromEntries(MUTABLE_TYPES.map((t) => [t.type, t.label]));

function closeMenu({ returnFocus = false } = {}) {
  if (!menuEl) return;
  menuEl.remove();
  if (menuBtn) {
    menuBtn.setAttribute("aria-expanded", "false");
    menuBtn.closest(".nc-item")?.classList.remove("nc-menu-open");
    if (returnFocus) menuBtn.focus();
  }
  menuEl = null;
  menuBtn = null;
}

function toggleMenu(n, btn) {
  if (menuBtn === btn) { closeMenu({ returnFocus: true }); return; }
  closeMenu();
  const label = TYPE_LABELS[n.type];
  const choices = [
    { text: "إخفاء هذا الإشعار", run: () => removeItem(n) },
  ];
  if (label) {
    const isQuiet = quiet.has(n.type);
    choices.push(
      isQuiet
        ? { text: `إلغاء كتم إشعارات ${q(label)}`, hint: "يعود العدّاد لهذا النوع", run: () => setTypeMode(n.type, "on", label) }
        : { text: `كتم إشعارات ${q(label)}`, hint: "تبقى في القائمة بدون عدّاد", run: () => setTypeMode(n.type, "quiet", label) },
      { text: `إخفاء إشعارات ${q(label)}`, hint: "لن تصلك بعد الآن", run: () => setTypeMode(n.type, "off", label), danger: true },
    );
  }

  menuEl = el("div", "nc-menu");
  menuEl.setAttribute("role", "menu");
  for (const c of choices) {
    const item = el("button", `nc-menu-item${c.danger ? " nc-menu-danger" : ""}`);
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.appendChild(el("span", "nc-menu-text", c.text));
    if (c.hint) item.appendChild(el("span", "nc-menu-hint", c.hint));
    item.addEventListener("click", (e) => { e.stopPropagation(); closeMenu(); c.run(); });
    menuEl.appendChild(item);
  }
  menuEl.addEventListener("keydown", onMenuKey);
  menuBtn = btn;
  btn.setAttribute("aria-expanded", "true");
  btn.closest(".nc-item")?.classList.add("nc-menu-open");
  panel.appendChild(menuEl);

  // Under the button, flipped above it when there is no room; kept inside the panel.
  const b = btn.getBoundingClientRect();
  const p = panel.getBoundingClientRect();
  const w = Math.min(260, p.width - 16);
  menuEl.style.width = `${w}px`;
  const h = menuEl.offsetHeight;
  let top = b.bottom - p.top + 4;
  if (top + h > p.height - 8) top = Math.max(8, b.top - p.top - h - 4);
  menuEl.style.top = `${top}px`;
  menuEl.style.left = `${Math.max(8, Math.min(b.left - p.left, p.width - w - 8))}px`;
  menuEl.querySelector("button")?.focus({ preventScroll: true });
}

function onMenuKey(e) {
  if (!menuEl) return; // Escape is handled (and the menu already closed) by the document listener
  const items = [...menuEl.querySelectorAll("button")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  else if (e.key === "Home") { e.preventDefault(); items[0].focus(); }
  else if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus(); }
  else if (e.key === "Tab") closeMenu();
}

/** Menu action for a whole type: on / quiet (kept, no badge) / off (hidden and never stored). */
function setTypeMode(type, mode, label) {
  changeMode(type, mode, () => renderList(), {
    onSaved: () => {
      if (mode === "off") {
        items = items.filter((x) => x.type !== type); // the server hides them from now on too
        renderList();
        showNotification(`تم إخفاء إشعارات ${q(label)}`, "يمكنك تغيير ذلك من إعدادات الإشعارات (⚙).", "success", 6);
      } else if (mode === "quiet") {
        showNotification(`تم كتم إشعارات ${q(label)}`, "ستبقى في القائمة بدون عدّاد.", "success", 5);
      }
    },
  });
}

// ── Actions ──────────────────────────────────────────────────────────────────

function markLocalRead(id) {
  const n = items.find((x) => x.id === id);
  if (n && !n.read_at) {
    n.read_at = new Date().toISOString();
    if (!quiet.has(n.type)) unread = Math.max(0, unread - 1);
    renderBadge();
  }
}

function openItem(n, d) {
  if (!n.read_at) {
    markLocalRead(n.id);
    call({ action: "notifications-read", ids: [n.id] }).catch(() => { });
  }
  if (!d.href) { renderList(); return; }
  close();
  if (d.newTab) { window.open(d.href, "_blank", "noopener,noreferrer"); return; }
  const target = new URL(d.href, location.href);
  if (target.pathname === location.pathname) {
    // Same page: a plain "#name" link (e.g. /settings#devices) just moves to that section.
    if (/^#[A-Za-z][\w-]*$/.test(target.hash)) {
      if (location.hash === target.hash) window.dispatchEvent(new Event("hashchange"));
      else location.hash = target.hash;
    }
    return;
  }
  location.assign(d.href);
}

/**
 * Opening the panel marks everything as read, with no button. The rows that were unread keep
 * their highlight (`fresh`) until the panel closes. Silent: a failed save just retries the next
 * time the panel opens or refreshes.
 */
async function autoMarkRead() {
  if (!isOpen || view !== "list" || autoReading) return;
  const pending = items.filter((n) => !n.read_at);
  if (!pending.length && unread <= 0) return;
  autoReading = true;
  const prevUnread = unread;
  const now = new Date().toISOString();
  pending.forEach((n) => { fresh.add(n.id); n.read_at = now; });
  unread = 0;
  renderBadge();
  try {
    await call({ action: "notifications-read-all" });
  } catch {
    pending.forEach((n) => { n.read_at = null; fresh.delete(n.id); });
    unread = prevUnread;
    renderBadge();
  }
  autoReading = false;
}

async function removeItem(n) {
  const idx = items.indexOf(n);
  if (idx < 0) return;
  items.splice(idx, 1);
  const counted = !n.read_at && !quiet.has(n.type);
  if (counted) unread = Math.max(0, unread - 1);
  renderBadge();
  renderList();
  try {
    await call({ action: "notifications-delete", ids: [n.id] });
  } catch {
    items.splice(idx, 0, n);
    if (counted) unread += 1;
    renderBadge();
    renderList();
    showNotification("تعذّر حذف الإشعار", "حاول مرة أخرى.", "error");
  }
}

// ── Loading ──────────────────────────────────────────────────────────────────

async function loadFirstPage({ silent = false } = {}) {
  if (loading) return;
  loading = true;
  if (!silent && isOpen) renderList();
  try {
    const data = await call({ action: "notifications-list", limit: PAGE, filter: tab === "important" ? "important" : undefined });
    items = data.items || [];
    quiet = new Set(data.quiet || []);
    unread = data.unread || 0;
    hasMore = !!data.hasMore;
    failures = 0;
    maybeToastWelcome();
  } catch {
    failures++;
    if (isOpen && !items.length) { loading = false; renderError(); return; }
  }
  loading = false;
  renderBadge();
  if (isOpen) { renderList(); autoMarkRead(); }
}

async function loadMore() {
  const before = oldest();
  if (!before || loading) return;
  loading = true;
  const btn = footEl.querySelector(".nc-more");
  if (btn) { btn.disabled = true; btn.textContent = "جارٍ التحميل…"; }
  try {
    const data = await call({ action: "notifications-list", limit: PAGE, before, filter: tab === "important" ? "important" : undefined });
    const seen = new Set(items.map((n) => n.id));
    items = items.concat((data.items || []).filter((n) => !seen.has(n.id)));
    hasMore = !!data.hasMore;
    unread = data.unread ?? unread;
  } catch {
    showNotification("تعذّر تحميل المزيد", "تحقق من اتصالك وحاول مرة أخرى.", "error");
  }
  loading = false;
  renderBadge();
  renderList();
}

function renderError() {
  listEl.textContent = "";
  footEl.textContent = "";
  const li = el("li", "nc-empty");
  li.append(el("strong", "", "تعذّر تحميل الإشعارات"), el("span", "", "تحقق من اتصالك بالإنترنت."));
  const retry = el("button", "nc-more", "إعادة المحاولة");
  retry.type = "button";
  retry.addEventListener("click", () => loadFirstPage());
  li.appendChild(retry);
  listEl.appendChild(li);
}

/** The first sign-in message also pops up once as a toast so a new admin cannot miss it. */
function maybeToastWelcome() {
  const w = items.find((n) => n.type === "welcome" && !n.read_at);
  if (!w) return;
  try {
    const seen = JSON.parse(localStorage.getItem(TOAST_KEY) || "[]");
    if (seen.includes(w.id)) return;
    localStorage.setItem(TOAST_KEY, JSON.stringify([...seen, w.id].slice(-20)));
  } catch {
    return; // storage unavailable: it is still in the center
  }
  showNotification(w.title, w.body || "", "success", 12, {
    action: { label: "افتح دليل رفع المحتوى", href: w.href || "/how-to-upload-content" },
  });
}

// ── Polling ──────────────────────────────────────────────────────────────────

async function pollCount() {
  if (!started || document.visibilityState !== "visible" || !(studentMode ? hasStudentHint() : getToken())) return;
  try {
    const { unread: n } = await call({ action: "notifications-count" });
    failures = 0;
    if (typeof n === "number" && n !== unread) {
      unread = n;
      renderBadge();
      loadFirstPage({ silent: true });
    }
  } catch {
    failures++;
  }
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (!started) return;
  const wait = Math.min(POLL_MS * 2 ** Math.min(failures, 3), 5 * 60_000);
  pollTimer = setTimeout(async () => {
    await pollCount();
    if (started) schedulePoll();
  }, wait);
}

// ── Open / close ─────────────────────────────────────────────────────────────

function position() {
  if (!panel || !trigger) return;
  if (isMobile()) { panel.style.cssText = ""; return; }
  const r = trigger.getBoundingClientRect();
  const MIN_H = 280; // never squeeze the panel below this, even next to a low bell
  // The sidebar is on the right edge (RTL): the panel opens to the left of the bell.
  const top = Math.min(Math.max(8, r.top - 8), Math.max(8, window.innerHeight - MIN_H - 8));
  panel.style.right = `${Math.max(8, window.innerWidth - r.left + 10)}px`;
  panel.style.top = `${top}px`;
  panel.style.maxHeight = `${Math.min(600, window.innerHeight - top - 8)}px`; // content scrolls inside
  panel.style.left = "auto";
  panel.style.bottom = "auto";
}

function onKeydown(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    if (menuEl) closeMenu({ returnFocus: true }); // first Esc closes the menu, the next one the panel
    else close({ returnFocus: true });
    return;
  }
  if (e.key === "Tab" && isMobile()) {
    const f = [...panel.querySelectorAll("button:not([disabled])")];
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  }
}

function onDocClick(e) {
  if (!panel.contains(e.target) && !trigger.contains(e.target)) { close(); return; }
  if (menuEl && !menuEl.contains(e.target) && !(menuBtn && menuBtn.contains(e.target))) closeMenu();
}

function open() {
  if (!panel) {
    buildPanel();
    // No notification preferences and no "important" tab for students.
    if (studentMode) {
      if (gearBtn) gearBtn.hidden = true;
      if (tabsEl) tabsEl.hidden = true;
    }
  }
  isOpen = true;
  if (view !== "list") setView("list");
  panel.hidden = false;
  backdrop.hidden = !isMobile();
  trigger.setAttribute("aria-expanded", "true");
  renderBadge();
  renderList();
  position();
  autoMarkRead();
  requestAnimationFrame(() => panel.classList.add("nc-open"));
  document.addEventListener("click", onDocClick, true);
  document.addEventListener("keydown", onKeydown, true);
  window.addEventListener("resize", position);
  loadFirstPage({ silent: items.length > 0 });
  // The close button is hidden on desktop (click outside / Esc closes): focus the panel instead.
  const closeBtn = panel.querySelector(".nc-close");
  (closeBtn && closeBtn.offsetParent ? closeBtn : panel).focus({ preventScroll: true });
}

function close({ returnFocus = false } = {}) {
  if (!isOpen) return;
  isOpen = false;
  closeMenu();
  fresh = new Set();
  panel.classList.remove("nc-open");
  panel.hidden = true;
  backdrop.hidden = true;
  trigger.setAttribute("aria-expanded", "false");
  document.removeEventListener("click", onDocClick, true);
  document.removeEventListener("keydown", onKeydown, true);
  window.removeEventListener("resize", position);
  if (returnFocus) trigger.focus();
}

// ── Init ─────────────────────────────────────────────────────────────────────

export function initNotificationCenter() {
  trigger = document.getElementById("notificationCenterItem");
  badge = document.getElementById("notificationCenterBadge");
  if (!trigger) {
    // Docs pages inject the sidebar from a script that may run after this module: look again later.
    if (document.readyState !== "complete" && !retried) {
      retried = true;
      window.addEventListener("load", initNotificationCenter, { once: true });
    }
    return;
  }

  // Admins: `id` is admin_users.id. Students: the account key written at student sign-in.
  const info = getAdminRoleInfo();
  const studentKey = !(info && info.id) && hasStudentHint() ? getOwnerKey() : null;
  if ((!info || !info.id) && !studentKey) {
    if (started) {
      close();
      trigger.hidden = true;
      items = [];
      unread = 0;
      failures = 0;
      renderBadge();
      clearTimeout(pollTimer);
      pollTimer = null;
      started = false;
      studentMode = false;
      ownerId = null;
    }
    return;
  }

  const nextOwner = studentKey || info.id;
  if (started && ownerId === nextOwner) {
    trigger.hidden = false;
    return;
  }

  if (started) {
    close();
    items = [];
    unread = 0;
    failures = 0;
    prefsState = "idle";
    renderBadge();
  }

  started = true;
  studentMode = !!studentKey;
  ownerId = nextOwner;
  trigger.hidden = false;

  if (!listenersBound) {
    listenersBound = true;
    trigger.addEventListener("click", (e) => {
      e.preventDefault();
      if (isOpen) close(); else open();
    });

    // adminUpload.js nudges this right after a successful upload instead of waiting for the poll.
    window.addEventListener(REFRESH_EVENT, () => { if (started) loadFirstPage({ silent: true }); });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pollCount(); });
    window.addEventListener("online", pollCount);
  }

  loadFirstPage({ silent: true });
  schedulePoll();
}
