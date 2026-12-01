// =============================================================================
// public/src/features/control/control.js — logic for control.html
//
// Manages admin users and displays platform stats for the owner.
// Access-code logic was removed in v6.1 — only email/OAuth auth is supported.
// =============================================================================
import {
  getToken,
  isAdminAuthenticated,
  getAdminRoleInfo,
} from "../../shared/adminAuth.js";
import { signOutActiveAccount, finishSwitch } from "../../shared/accountSwitcher.js";
import { syncAdminSession } from "../../shared/adminBadgeSync.js";

import { _alert } from "../../components/notifications/notifications.js";
import { initAuditLog } from "./audit-log.js";
import { relativeTimeAr, exactTimeAr } from "./time-ar.js";

// This module serves two pages: /control (developers, data-page="control") and
// /admin (scoped admins, data-page="admin"). Elements that only exist on one of
// them are looked up null-safely.
const IS_ADMIN_PAGE = document.body?.dataset.page === "admin";
const $on = (id, ev, fn) => document.getElementById(id)?.addEventListener(ev, fn);

const API_URL = "/api/admin-control";
// Trash actions (list/restore/empty/settings) live on the general admin
// items surface (/api/admin?action=...) rather than /api/admin-control —
// see docs/plans/Admin actions and deletion flow for quizzes.md §2.
const ADMIN_ACTIONS_URL = "/api/admin";

// Module-scoped Supabase client — set once in init() via the shared
// registry (see supabaseClientRegistry.js), used in logout().
let _supabaseClient = null;
let _token = getToken();

// Resolves once init()'s async session reconciliation (step 2 below) has
// settled and _token reflects its result. Every action that reads _token
// (via getHeaders(), below) awaits this first so it cannot run before
// syncAdminSession() has had a chance to replace a stale/soon-to-be-invalidated
// token with a fresh one — or, if reconciliation determines the session is
// dead, before onSignedOut's redirect has fired. Resolves immediately (already-resolved
// microtask) on any run after the first, so this costs nothing once
// startup has completed.
let _resolveInitReady;
const _initReady = new Promise((resolve) => {
  _resolveInitReady = resolve;
});

// Admin requests state
let _adminRequests = [];
let _requestsFilter = "pending";

// ── Bootstrap ──────────────────────────────────────────────────────────────────
async function init() {
  // 1. Redirect immediately if no local admin JWT exists
  if (!isAdminAuthenticated()) {
    window.location.href = "/my-content";
    return;
  }

  // 1b. /control is developer-only; scoped admins belong on /admin (the server enforces
  // this too — this just avoids a page full of 403s).
  if (!IS_ADMIN_PAGE && !getAdminRoleInfo()?.isOwner) {
    window.location.replace("/admin");
    return;
  }

  // 1c. The reverse: developers use /control, so a developer landing on /admin (for
  // example after switching accounts there) is sent to /control.
  if (IS_ADMIN_PAGE && getAdminRoleInfo()?.isOwner) {
    window.location.replace("/control");
    return;
  }

  // 2. Reconcile local admin state with the live Supabase session
  try {
    _supabaseClient = await syncAdminSession({
      onSignedOut: () => {
        window.location.href = "/my-content";
      },
    });
  } catch (err) {
    console.error("[control] Failed to sync admin session:", err);
  }

  // Re-read token in case reconciliation updated it
  _token = getToken();

  if (!_token) {
    window.location.href = "/my-content";
    return;
  }

  _resolveInitReady();

  // 3. Load admin-control data and prime the trash view through its normal
  // refresh-button handler once the session is ready.
  if (IS_ADMIN_PAGE) initAdminPage();
  else loadData();
  loadAnnounceHistory(true);
  if (IS_ADMIN_PAGE) loadScopeStats();
  else initAuditLog({ post: postAdminItemAction });
  document.getElementById("refreshTrashBtn").click();
}

// ── /admin page: scope overview, scoped announcement targets, trash scope filter ──
function initAdminPage() {
  const info = getAdminRoleInfo();
  const scopes = (info?.allowed_scopes?.length ? info.allowed_scopes : Object.keys(SCOPE_LABELS)).filter((x) => SCOPE_LABELS[x]);

  const chips = document.getElementById("adminScopeChips");
  if (chips) {
    chips.replaceChildren(
      ...scopes.map((sc) => {
        const el = document.createElement("span");
        el.className = "admin-scope-chip";
        el.textContent = SCOPE_LABELS[sc];
        return el;
      }),
    );
  }

  const boxes = document.getElementById("announceScopes");
  if (boxes) {
    boxes.replaceChildren(
      ...scopes.map((sc) => {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "announce-scope";
        input.value = sc;
        input.checked = true;
        input.addEventListener("change", updateAnnounceReach);
        label.append(input, ` ${SCOPE_LABELS[sc]}`);
        return label;
      }),
    );
    updateAnnounceReach();
  }

  const filter = document.getElementById("trashScopeFilter");
  if (filter && scopes.length > 1) {
    filter.replaceChildren(new Option("كل المراحل", "all"), ...scopes.map((sc) => new Option(SCOPE_LABELS[sc], sc)));
    filter.hidden = false;
    filter.addEventListener("change", () => {
      trashScope = filter.value;
      renderTrashList();
    });
  }
}

// Live "who will receive this" hint under the scope checkboxes.
let reachSeq = 0;
async function updateAnnounceReach() {
  const el = document.getElementById("announceReach");
  if (!el) return;
  const scopes = selectedAnnounceScopes();
  if (!scopes.length) {
    el.textContent = "اختر مرحلة واحدة على الأقل.";
    return;
  }
  const seq = ++reachSeq;
  try {
    const { total, receiving } = await postAdminItemAction("notifications-scope-preview", { scopes });
    if (seq !== reachSeq) return;
    el.textContent = total ? `سيصل إلى ${receiving} من أصل ${total} مشرف آخر.` : "لا يوجد مشرفون آخرون في هذه المراحل.";
  } catch (_) {
    if (seq === reachSeq) el.textContent = "";
  }
}

function getHeaders() {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${_token}`,
  };
}

/**
 * POSTs an `action=` request to /api/admin (the trash/move/rename/delete
 * surface — see admin-item-actions.js on the home page side, which this
 * mirrors for the control-page trash panel). Throws on failure so callers
 * can share one try/catch + showMessage() flow with the rest of this file.
 *
 * Awaits _initReady first — see that declaration's comment. Without this,
 * an action fired in the window before init() finishes could run with a
 * token that's about to be replaced or invalidated, producing a spurious
 * 401 (or, worse, hanging its caller's loading state if the resulting
 * redirect races with the fetch — see loadTrash()'s stuck-spinner symptom
 * this was meant to close off).
 */
async function postAdminItemAction(action, body = {}) {
  await _initReady;
  const res = await fetch(ADMIN_ACTIONS_URL, {
    method: "POST",
    headers: getHeaders(),
    body: JSON.stringify({ action, ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "فشل تنفيذ العملية.");
  return data;
}

// ── Toast ──────────────────────────────────────────────────────────────────────
let toastTimer = null;
function showMessage(msg, isError = false) {
  const el = document.getElementById("statusMessage");
  el.textContent = msg;
  el.className = `toast ${isError ? "error" : "success"}`;
  void el.offsetWidth;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("show");
  }, 3500);
}

// ── Button loading feedback (item 12) ──────────────────────────────────────────
// Shared helper for every in-flight action button (save college, add/remove
// admin, update scopes, trash restore/purge/empty, save retention): adds a
// disabled + spinner state (see .btn-loading in control.css) for the
// duration of `asyncFn`, and always restores the button afterwards via
// `finally` — including when `asyncFn` throws, so a failed request never
// leaves a button stuck spinning. Buttons that get re-created/removed from
// the DOM as part of a re-render (e.g. after loadData()/loadTrash()
// refresh the list) don't need manual restoration since they're discarded
// entirely, but `finally` still runs safely against the detached node.
async function withButtonLoading(button, asyncFn) {
  if (!button) return asyncFn();
  if (button.classList.contains("btn-loading")) return; // already in flight
  button.classList.add("btn-loading");
  button.disabled = true;
  try {
    return await asyncFn();
  } finally {
    button.classList.remove("btn-loading");
    button.disabled = false;
  }
}

// ── Owner Info ─────────────────────────────────────────────────────────────────
// Platform stats (quizzes/categories/admins) used to render here too, but
// they're now shown publicly on about.html (via GET /api/admin?platformStats=true,
// which reuses the same underlying counts through the anon client) instead
// of being locked behind this developer-only page — see about.html/about-stats.js.
function renderPlatformStats(stats) {
  if (!stats) return;
  const ownerEmailDisplay = document.getElementById("ownerEmailDisplay");
  if (ownerEmailDisplay)
    ownerEmailDisplay.textContent = stats.ownerEmail ?? "—";
}

let loadedColleges = [];

function finishCollegeFormLoading() {
  document.getElementById("collegeFormSkeleton")?.remove();
  const form = document.getElementById("collegeForm");
  form?.classList.remove("is-loading");
  form?.setAttribute("aria-busy", "false");
}

function resetCollegeForm() {
  document.getElementById("collegeForm").reset();
  document.getElementById("collegeId").value = "";
  document.getElementById("collegeYearCount").value = "4";
  document.getElementById("cancelCollegeEdit").hidden = true;
}

function renderColleges(colleges) {
  loadedColleges = colleges || [];
  const list = document.getElementById("collegesList");
  list.replaceChildren();
  if (!loadedColleges.length) {
    list.innerHTML = '<div class="admin-empty">لا توجد كليات مضافة</div>';
    return;
  }
  loadedColleges.forEach((college) => {
    const card = document.createElement("div");
    card.className = "college-card";
    const info = document.createElement("div");
    info.className = "college-info";
    info.innerHTML = `<strong></strong><span></span>`;
    info.querySelector("strong").textContent = college.name;
    info.querySelector("span").textContent = `${college.education_type} · ${college.year_count} سنوات · ${(college.terms || []).join(", ")} ترم`;
    const actions = document.createElement("div");
    actions.className = "college-actions";
    const edit = document.createElement("button");
    edit.className = "btn-primary";
    edit.textContent = "تعديل";
    edit.onclick = () => editCollege(college.id);
    const remove = document.createElement("button");
    remove.className = "btn-remove";
    remove.textContent = "تعطيل";
    remove.onclick = () => deactivateCollege(college.id, remove);
    actions.append(edit, remove);
    card.append(info, actions);
    list.appendChild(card);
  });
}

function editCollege(id) {
  const college = loadedColleges.find((item) => item.id === id);
  if (!college) return;
  document.getElementById("collegeId").value = college.id;
  document.getElementById("collegeName").value = college.name;
  document.getElementById("collegeEducationType").value = college.education_type;
  document.getElementById("collegeYearCount").value = college.year_count;
  document.querySelectorAll("#collegeForm .college-terms input").forEach((input) => {
    input.checked = (college.terms || []).includes(Number(input.value));
  });
  document.getElementById("cancelCollegeEdit").hidden = false;
}

async function saveCollege(event) {
  event.preventDefault();
  const terms = [...document.querySelectorAll("#collegeForm .college-terms input:checked")]
    .map((input) => Number(input.value));
  const submitBtn = document.querySelector("#collegeForm button[type='submit']");
  await withButtonLoading(submitBtn, async () => {
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          action: "save_college",
          id: document.getElementById("collegeId").value || undefined,
          name: document.getElementById("collegeName").value,
          education_type: document.getElementById("collegeEducationType").value,
          year_count: Number(document.getElementById("collegeYearCount").value),
          terms,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      showMessage("تم حفظ الكلية بنجاح");
      resetCollegeForm();
      loadData();
    } catch (err) {
      showMessage(err.message, true);
    }
  });
}

async function deactivateCollege(id, button) {
  if (!window.confirm("سيتم إخفاء الكلية من خيارات الرفع. هل تريد المتابعة؟")) return;
  await withButtonLoading(button, async () => {
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ action: "delete_college", id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      showMessage("تم تعطيل الكلية");
      loadData();
    } catch (err) {
      showMessage(err.message, true);
    }
  });
}

// ── Data loading ───────────────────────────────────────────────────────────────
async function loadData() {
  try {
    const res = await fetch(API_URL, { headers: getHeaders() });
    const data = await res.json();

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        _alert("غير مصرح لك بالدخول إلى هذه الصفحة.");
        window.location.href = "/my-content";
        return;
      }
      throw new Error(data.error || "فشل تحميل البيانات");
    }

    // Render platform stats
    renderPlatformStats(data.platformStats);
    renderColleges(data.colleges);

    // Render admin list
    const list = document.getElementById("adminsTableBody");
    list.innerHTML = "";

    if (!data.admins || data.admins.length === 0) {
      list.innerHTML = '<div class="admin-empty">لا يوجد مشرفين</div>';
    } else {
      data.admins.forEach((admin) => {
        const date = new Date(admin.created_at).toLocaleDateString("ar-EG");
        const card = document.createElement("div");
        card.className = "admin-card";
        card.innerHTML = `
                <div class="admin-info">
                    <span class="admin-email">${admin.email}</span>
                    <div class="admin-meta">
                        <span class="admin-meta-item">أُضيف بواسطة: ${admin.added_by}</span>
                        <span class="meta-dot"></span>
                        <span class="admin-meta-item">${date}</span>
                        <span class="meta-dot"></span>
                        <span class="admin-meta-item admin-last-active"></span>
                    </div>
                <div class="admin-actions" style="margin-top: 10px; display: flex; gap: 8px;">
                    <button class="btn-primary" style="padding: 4px 8px; font-size: 0.9em;" onclick='openScopeModal("${admin.email}", ${JSON.stringify(admin.allowed_scopes || ["Primary", "Middle", "High", "University", "Featured"])})'>&#128274;&nbsp;الصلاحيات</button>
                    <button class="btn-remove" style="padding: 4px 8px; font-size: 0.9em;" onclick="removeAdmin('${admin.email}')">&#10005;&nbsp;إزالة</button>
                </div>
            `;
        const seen = card.querySelector(".admin-last-active");
        if (!data.lastActiveAvailable) {
          seen.remove();
          seen.previousElementSibling?.remove();
        } else if (admin.last_active_at) {
          seen.textContent = `آخر نشاط: ${relativeTimeAr(admin.last_active_at)}`;
          seen.title = exactTimeAr(admin.last_active_at);
        } else {
          seen.textContent = "لم يسجل الدخول بعد";
        }
        list.appendChild(card);
      });
    }

    // Update admin requests
    _adminRequests = data.adminRequests || [];
    const pendingCount = _adminRequests.filter((r) => r.status === "pending").length;
    const badge = document.getElementById("requestsBadge");
    if (badge) {
      badge.textContent = pendingCount;
      badge.hidden = pendingCount === 0;
    }
    renderRequestsList();
  } catch (err) {
    showMessage(err.message, true);
  } finally {
    finishCollegeFormLoading();
  }
}

// ── Actions ────────────────────────────────────────────────────────────────────
async function submitAddAdmin() {
  const email = document.getElementById("newAdminEmail").value.trim();
  if (!email) {
    showMessage("يرجى إدخال البريد الإلكتروني", true);
    return;
  }
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailPattern.test(email)) {
    showMessage("يرجى إدخال بريد إلكتروني صالح", true);
    return;
  }
  const addBtn = document.querySelector(".search-row .btn-primary");
  await withButtonLoading(addBtn, async () => {
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ action: "add_admin", email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      showMessage("تم إضافة المشرف بنجاح");
      document.getElementById("newAdminEmail").value = "";
      loadData();
    } catch (err) {
      showMessage(err.message, true);
    }
  });
}

// Item-12 fix-round note: testing found the trash panel staying visible
// (and, per the report, painting above) the confirm modal when a
// restore/purge/remove confirmation opens from within the trash view. The
// modal's own CSS is a standard fixed-position, z-index:5000 overlay with
// no competing z-index found anywhere under #trashSection, so rather than
// rely on a stacking-context diagnosis that couldn't be reproduced by
// reading the CSS alone, this hides the trash section outright while
// either confirm modal is open — matching what the report explicitly
// asked for ("it should close when the modal pops up") and removing any
// possibility of it visually competing with the modal regardless of cause.
function hideTrashSectionForModal(hide) {
  const trashSection = document.getElementById("trashSection");
  if (trashSection && !trashSection.hidden) {
    trashSection.classList.toggle("trash-section--dimmed-for-modal", hide);
  }
}

function closeModal() {
  document.getElementById("confirmModal").classList.remove("show");
  hideTrashSectionForModal(false);
}
window.closeModal = closeModal;

function openConfirmModal({
  icon = "&#9888;",
  title,
  bodyHtml,
  confirmLabel = "تأكيد",
  onConfirm,
}) {
  document.getElementById("modalIcon").innerHTML = icon;
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = bodyHtml;
  const confirmBtn = document.getElementById("modalConfirmBtn");
  confirmBtn.textContent = confirmLabel;

  const modal = document.getElementById("confirmModal");
  modal.classList.add("show");
  hideTrashSectionForModal(true);

  confirmBtn.onclick = async function () {
    // Async onConfirm handlers (the actual delete/restore/purge network
    // call) get the button's own loading spinner while the modal stays
    // open, so the user sees explicit in-flight feedback instead of the
    // modal just vanishing with nothing happening for a moment. Purely
    // synchronous onConfirm handlers (e.g. openEmptyTrashConfirm's, which
    // just swaps in the typed-confirm modal) resolve withButtonLoading
    // immediately, so this adds no delay for them.
    await withButtonLoading(confirmBtn, onConfirm);
    closeModal();
  };
}

// Must be on window so inline onclick="removeAdmin(...)" in dynamic HTML works
window.removeAdmin = function (email) {
  openConfirmModal({
    icon: "&#9888;",
    title: "تأكيد الإزالة",
    bodyHtml: `هل أنت متأكد من إزالة هذا المشرف؟ لا يمكن التراجع عن هذا الإجراء.<span class="modal-email">${email}</span>`,
    confirmLabel: "إزالة",
    onConfirm: async () => {
      try {
        const res = await fetch(API_URL, {
          method: "POST",
          headers: getHeaders(),
          body: JSON.stringify({ action: "remove_admin", email }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        showMessage("تم إزالة المشرف بنجاح");
        loadData();
      } catch (err) {
        showMessage(err.message, true);
      }
    },
  });
};

window.submitAddAdmin = submitAddAdmin;

// Announcement -> admins' notification centers.
//  /control (developer): every admin.   /admin: only the other admins who share
//  at least one of the chosen scopes (server enforces both).
const SCOPE_LABELS = {
  Primary: "المرحلة الابتدائية",
  Middle: "المرحلة الإعدادية",
  High: "المرحلة الثانوية",
  University: "المرحلة الجامعية",
  Featured: "مسارات مميزة",
};

function selectedAnnounceScopes() {
  return Array.from(document.querySelectorAll(".announce-scope:checked")).map((cb) => cb.value);
}

$on("announceForm", "submit", async (e) => {
  e.preventDefault();
  const title = document.getElementById("announceTitle").value.trim();
  const body = document.getElementById("announceBody").value.trim();
  const href = document.getElementById("announceHref").value.trim();
  if (!title) {
    showMessage("عنوان الإعلان مطلوب", true);
    return;
  }
  if (href && !/^\/([^/\\]|$)/.test(href)) {
    showMessage("الرابط يجب أن يكون مسارًا داخليًا يبدأ بـ /", true);
    return;
  }
  const scopes = IS_ADMIN_PAGE ? selectedAnnounceScopes() : [];
  if (IS_ADMIN_PAGE && !scopes.length) {
    showMessage("اختر مرحلة واحدة على الأقل.", true);
    return;
  }
  const previewAction = IS_ADMIN_PAGE ? "notifications-scope-preview" : "notifications-broadcast-preview";
  const sendAction = IS_ADMIN_PAGE ? "notifications-scope-broadcast" : "notifications-broadcast";
  await withButtonLoading(document.getElementById("announceSendBtn"), async () => {
    try {
      // Confirm first: some admins mute announcements, others get them silently (no badge).
      const { total, receiving, silent } = await postAdminItemAction(previewAction, { scopes });
      if (!total) {
        showMessage("لا يوجد مشرفون آخرون في هذه المراحل.", true);
        return;
      }
      if (!receiving) {
        showMessage("كل المشرفين أوقفوا الإعلانات، لن يصل هذا الإعلان لأحد.", true);
        return;
      }
      const lines = [`سيصل هذا الإعلان إلى ${receiving} من أصل ${total} مشرف.`];
      if (total > receiving) lines.push(`${total - receiving} أوقفوا الإعلانات.`);
      if (silent) lines.push(`${silent} سيصلهم بصمت (بدون عدّاد).`);
      if (!window.confirm(`${lines.join("\n")}\n\nهل تريد الإرسال؟`)) return;
      const { sent } = await postAdminItemAction(sendAction, { title, body, href, scopes });
      showMessage(`تم إرسال الإعلان إلى ${sent} مشرف`);
      e.target.reset();
      loadAnnounceHistory(true);
    } catch (err) {
      showMessage(err.message, true);
    }
  });
});

// ── Announcement history (own sends; a developer sees everyone's) ───────────────
let announceCursor = null;

async function loadAnnounceHistory(reset) {
  const box = document.getElementById("announceHistoryBox");
  if (!box) return;
  const list = document.getElementById("announceHistory");
  const more = document.getElementById("announceHistoryMore");
  const isOwner = !!getAdminRoleInfo()?.isOwner;
  document.getElementById("announceHistoryTitle").textContent = isOwner ? "سجل الإعلانات المرسلة" : "إعلاناتك السابقة";
  if (reset) announceCursor = null;
  try {
    const data = await postAdminItemAction("announcements-history", { before: announceCursor || undefined });
    box.hidden = false;
    if (reset) list.replaceChildren();
    for (const it of data.items) {
      const row = document.createElement("div");
      row.className = "announce-history-item";
      const name = document.createElement("div");
      name.className = "announce-history-name";
      name.textContent = it.title;
      const meta = document.createElement("div");
      meta.className = "announce-history-meta";
      const scopes = (it.scopes || []).map((s) => SCOPE_LABELS[s] || s).join("، ");
      meta.textContent = [isOwner ? it.sender : null, scopes, `${it.recipients} مستلم`, relativeTimeAr(it.createdAt)].filter(Boolean).join(" · ");
      meta.title = exactTimeAr(it.createdAt);
      row.append(name, meta);
      list.appendChild(row);
    }
    if (!list.children.length) {
      list.appendChild(Object.assign(document.createElement("div"), { className: "announce-hint", textContent: "لا توجد إعلانات سابقة." }));
    }
    if (data.items.length) announceCursor = data.items[data.items.length - 1].createdAt;
    more.hidden = !data.hasMore;
  } catch (_) {
    box.hidden = true;
  }
}
$on("announceHistoryMore", "click", () => loadAnnounceHistory(false));

// ── /admin: content + open-report counts per scope ──────────────────────────────
async function loadScopeStats() {
  const host = document.getElementById("scopeStats");
  if (!host) return;
  try {
    const { scopes } = await postAdminItemAction("scope-stats");
    host.replaceChildren(
      ...scopes.map((s) => {
        const card = document.createElement("div");
        card.className = "scope-stat-card";
        const name = document.createElement("div");
        name.className = "scope-stat-name";
        name.textContent = SCOPE_LABELS[s.scope] || s.scope;
        card.appendChild(name);
        for (const [label, key, alert] of [
          ["امتحانات", "quizzes"], ["دروس", "lessons"], ["دفاتر", "notebooks"], ["فيديوهات يوتيوب", "youtube"],
          ["مجلدات", "folders"], ["مواد", "courses"], ["بلاغات مفتوحة", "openReports", true],
        ]) {
          const row = document.createElement("div");
          row.className = "scope-stat-row" + (alert && s[key] > 0 ? " scope-stat-row--alert" : "");
          const l = document.createElement("span");
          l.textContent = label;
          const v = document.createElement("b");
          v.textContent = Number(s[key] || 0).toLocaleString("ar-EG");
          row.append(l, v);
          card.appendChild(row);
        }
        return card;
      }),
    );
    if (!scopes.length) host.textContent = "لا توجد مراحل ضمن صلاحياتك.";
    const note = document.getElementById("scopeStatsNote");
    if (note) note.hidden = !scopes.length;
  } catch (err) {
    host.textContent = err.message;
  }
}

$on("collegeForm", "submit", saveCollege);
$on("cancelCollegeEdit", "click", resetCollegeForm);

// ── Scopes Modal ─────────────────────────────────────────────────────────────
let currentScopeEmail = null;

function closeScopeModal() {
  document.getElementById("scopeModal").classList.remove("show");
  currentScopeEmail = null;
}
window.closeScopeModal = closeScopeModal;

window.openScopeModal = function (email, currentScopes) {
  currentScopeEmail = email;
  const checkboxes = document.querySelectorAll(".scope-checkbox");
  checkboxes.forEach((cb) => {
    cb.checked = currentScopes.includes(cb.value);
  });
  document.getElementById("scopeModal").classList.add("show");
};

$on("saveScopesBtn", "click", async (e) => {
  if (!currentScopeEmail) return;

  const checkboxes = document.querySelectorAll(".scope-checkbox:checked");
  const selectedScopes = Array.from(checkboxes).map((cb) => cb.value);

  await withButtonLoading(e.currentTarget, async () => {
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({
          action: "update_scopes",
          email: currentScopeEmail,
          scopes: selectedScopes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      showMessage("تم تحديث الصلاحيات بنجاح");
      closeScopeModal();
      loadData();
    } catch (err) {
      showMessage(err.message, true);
    }
  });
});

$on("confirmModal", "click", function (e) {
  if (e.target === this) closeModal();
});
$on("scopeModal", "click", function (e) {
  if (e.target === this) closeScopeModal();
});

// ── Trash view (shared/admin quizzes+folders+courses soft-delete area) ──────
// See docs/plans/Admin actions and deletion flow for quizzes.md §6. Backed
// entirely by /api/admin's trash-list / trash-restore / trash-empty /
// trash-settings actions (already implemented server-side).
//
// The trash list is primed after initialization by activating the same
// refresh button used for manual reloads. Navigation then displays its
// loaded result instead of starting a second request.

let trashItemsCache = [];
let trashFilter = "all";
let trashScope = "all"; // /admin only: narrow the (already server-scoped) list to one stage
let trashLoadId = 0;

const TRASH_TYPE_LABELS = { quiz: "امتحان", lesson: "درس", notebook: "دفتر", folder: "مجلد", course: "مادة" };

function formatTrashDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("ar-EG", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch (_) {
    return "—";
  }
}

/** Days remaining until `expiresAt` (can be negative if already past —
 * sweepExpiredTrash on the server will clean those up on next access). */
function daysUntil(expiresAtIso) {
  if (!expiresAtIso) return null;
  const diffMs = new Date(expiresAtIso).getTime() - Date.now();
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

let trashMeta = { retentionDays: 30, warnDays: 6, canEmptyAll: false };
let trashQuery = "";
const trashSelected = new Set();

// Arabic-friendly search key: no diacritics/tatweel, alef and ya/ta-marbuta variants unified.
const trashKey = (str) =>
  String(str || "")
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");

function visibleTrashItems() {
  const q = trashKey(trashQuery.trim());
  return trashItemsCache
    .filter((item) => trashFilter === "all" || item.itemType === trashFilter)
    .filter((item) => trashScope === "all" || item.educationType === trashScope)
    .filter((item) => !q || trashKey(item.name).includes(q));
}

function updateTrashBulkBar() {
  const bar = document.getElementById("trashBulkBar");
  if (!bar) return;
  bar.hidden = trashSelected.size === 0;
  document.getElementById("trashBulkCount").textContent = `تم تحديد ${trashSelected.size.toLocaleString("ar-EG")} عنصر`;
  const all = document.getElementById("trashSelectAll");
  const visible = visibleTrashItems();
  if (all) all.checked = visible.length > 0 && visible.every((i) => trashSelected.has(i.id));
}

function renderTrashList() {
  const list = document.getElementById("trashList");
  const filtered = visibleTrashItems();
  const countBadge = document.getElementById("trashCount");
  if (countBadge) {
    countBadge.textContent = String(trashItemsCache.length);
    countBadge.hidden = trashItemsCache.length === 0;
  }
  // Selection only ever holds items that still exist.
  const known = new Set(trashItemsCache.map((i) => i.id));
  for (const id of [...trashSelected]) if (!known.has(id)) trashSelected.delete(id);

  const emptyBtn = document.getElementById("emptyTrashBtn");
  if (emptyBtn) {
    emptyBtn.textContent = trashMeta.canEmptyAll ? "إفراغ السلة" : "حذف عناصري نهائياً";
    emptyBtn.title = trashMeta.canEmptyAll ? "" : "يحذف نهائياً العناصر التي حذفتَها أنت فقط";
  }
  const note = document.getElementById("trashNote");
  if (note) {
    note.hidden = trashItemsCache.length === 0;
    note.textContent = `تُحذف العناصر نهائياً بعد ${trashMeta.retentionDays.toLocaleString("ar-EG")} يوماً من حذفها. استعادة مجلد أو مادة تستعيد كل ما بداخلها معاً.`;
  }

  list.replaceChildren();
  if (!filtered.length) {
    const emptyState = document.createElement("div");
    emptyState.className = "admin-empty";
    emptyState.textContent = trashItemsCache.length && (trashQuery.trim() || trashFilter !== "all" || trashScope !== "all")
      ? "لا توجد نتائج مطابقة."
      : "سلة المهملات فارغة";
    list.appendChild(emptyState);
    updateTrashBulkBar();
    return;
  }

  filtered.forEach((item) => {
    const daysLeft = daysUntil(item.expiresAt);
    const soon = daysLeft !== null && daysLeft <= trashMeta.warnDays;
    const urgent = daysLeft !== null && daysLeft <= 3;

    const card = document.createElement("div");
    card.className = "trash-card" + (soon ? " trash-card--soon" : "");

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "trash-card-check";
    check.checked = trashSelected.has(item.id);
    check.setAttribute("aria-label", `تحديد ${item.name}`);
    check.onchange = () => {
      if (check.checked) trashSelected.add(item.id);
      else trashSelected.delete(item.id);
      updateTrashBulkBar();
    };

    const info = document.createElement("div");
    info.className = "trash-card-info";
    const nameRow = document.createElement("div");
    nameRow.className = "trash-card-name";
    const badge = document.createElement("span");
    badge.className = "trash-type-badge";
    badge.textContent = TRASH_TYPE_LABELS[item.itemType] || item.itemType;
    const nameEl = document.createElement("span");
    nameEl.textContent = item.name;
    nameRow.append(badge, nameEl);
    if (item.educationType) {
      const sc = document.createElement("span");
      sc.className = "trash-scope-badge";
      sc.textContent = SCOPE_LABELS[item.educationType] || item.educationType;
      nameRow.appendChild(sc);
    }

    const meta = document.createElement("div");
    meta.className = "trash-card-meta";
    const addMeta = (text, cls = "") => {
      if (meta.children.length) meta.appendChild(Object.assign(document.createElement("span"), { className: "meta-dot" }));
      meta.appendChild(Object.assign(document.createElement("span"), { className: `admin-meta-item ${cls}`.trim(), textContent: text }));
    };
    addMeta(`حذفه: ${item.deletedByMe ? "أنت" : item.deletedByName || "مشرف محذوف"}`);
    addMeta(`حُذف في: ${formatTrashDate(item.deletedAt)}`);
    const expiry = daysLeft === null ? "—" : daysLeft > 0 ? `يُحذف نهائياً خلال ${daysLeft.toLocaleString("ar-EG")} يوم` : "سيُحذف نهائياً قريباً";
    addMeta(`${soon ? "⚠ " : ""}${expiry}`, `trash-expiry${urgent ? " trash-expiry--urgent" : ""}${soon ? " trash-expiry--soon" : ""}`);
    info.append(nameRow, meta);

    const actions = document.createElement("div");
    actions.className = "trash-card-actions";
    const restoreBtn = document.createElement("button");
    restoreBtn.className = "btn-restore";
    restoreBtn.textContent = "↺ استعادة";
    restoreBtn.onclick = (e) => restoreTrashItem(item, e.currentTarget);
    const purgeBtn = document.createElement("button");
    purgeBtn.className = "btn-remove";
    purgeBtn.innerHTML = "&#10005; حذف نهائي";
    purgeBtn.onclick = () => purgeTrashItem(item);
    actions.append(restoreBtn, purgeBtn);

    card.append(check, info, actions);
    list.appendChild(card);
  });
  updateTrashBulkBar();
}

async function restoreSelectedTrash(button) {
  const ids = [...trashSelected];
  if (!ids.length) return;
  await withButtonLoading(button, async () => {
    try {
      const data = await postAdminItemAction("trash-restore", { trashItemIds: ids });
      const extra = [];
      if (data.failed?.length) extra.push(`تعذّرت استعادة ${data.failed.length}`);
      if (data.denied) extra.push(`${data.denied} ليس لديك صلاحية عليها`);
      showMessage(`تمت استعادة ${data.restored} عنصر${extra.length ? "، " + extra.join("، ") : ""}.`, data.restored === 0);
      trashSelected.clear();
      loadTrash();
    } catch (err) {
      showMessage(err.message, true);
    }
  });
}

$on("trashSearch", "input", (e) => {
  trashQuery = e.target.value;
  renderTrashList();
});
$on("trashSelectAll", "change", (e) => {
  for (const item of visibleTrashItems()) {
    if (e.target.checked) trashSelected.add(item.id);
    else trashSelected.delete(item.id);
  }
  renderTrashList();
});
$on("trashBulkClear", "click", () => {
  trashSelected.clear();
  renderTrashList();
});
$on("trashBulkRestore", "click", (e) => restoreSelectedTrash(e.currentTarget));

// Same 3-row shimmer markup as the static placeholder in control.html (see
// .control-skeleton-row/.control-skeleton-block in control.css) — reused
// here so a manual refresh/filter click shows the same loading state as
// first paint instead of falling back to plain "جاري التحميل..." text.
const TRASH_SKELETON_HTML = Array.from(
  { length: 3 },
  () =>
    '<div class="control-skeleton-row"><div class="control-skeleton-block"></div><div class="control-skeleton-block"></div></div>',
).join("");

async function loadTrash() {
  const currentLoadId = ++trashLoadId;
  const list = document.getElementById("trashList");
  list.innerHTML = TRASH_SKELETON_HTML;
  try {
    const data = await postAdminItemAction("trash-list");
    if (currentLoadId !== trashLoadId) return;
    if (!Array.isArray(data.items)) throw new Error("فشل تحميل سلة المهملات.");
    trashItemsCache = data.items;
    trashMeta = {
      retentionDays: data.retentionDays ?? 30,
      warnDays: data.warnDays ?? 6,
      canEmptyAll: !!data.canEmptyAll,
    };
    renderTrashList();
  } catch (err) {
    if (currentLoadId === trashLoadId) {
      list.textContent = "";
      const errorState = document.createElement("div");
      errorState.className = "admin-empty";
      errorState.textContent = err.message;
      list.appendChild(errorState);
    }
  }

  if (currentLoadId !== trashLoadId) return;

  // Retention setting box — developer-only (server also enforces this on write;
  // this just avoids showing a control that would 403 for anyone else).
  const roleInfo = getAdminRoleInfo();
  const retentionBox = document.getElementById("trashRetentionBox");
  if (roleInfo?.isOwner) {
    try {
      const settings = await postAdminItemAction("trash-settings");
      if (currentLoadId !== trashLoadId) return;
      document.getElementById("trashRetentionInput").value = settings.retentionDays ?? 30;
      if (retentionBox) retentionBox.hidden = false;
    } catch (_) {
      if (currentLoadId === trashLoadId && retentionBox) retentionBox.hidden = true;
    }
  } else {
    if (retentionBox) retentionBox.hidden = true;
  }
}

async function restoreTrashItem(item, button) {
  await withButtonLoading(button, async () => {
    try {
      const data = await postAdminItemAction("trash-restore", { trashItemId: item.id });
      if (data.failed?.length) {
        showMessage(
          `تمت استعادة ${data.restored} عنصر، وتعذّرت استعادة ${data.failed.length}.`,
          data.restored === 0,
        );
      } else {
        showMessage(`تمت استعادة "${item.name}" بنجاح.`);
      }
      loadTrash();
    } catch (err) {
      showMessage(err.message, true);
    }
  });
}

function purgeTrashItem(item) {
  openConfirmModal({
    icon: "&#128465;",
    title: "حذف نهائي",
    bodyHtml: `سيتم حذف "${item.name}" نهائياً${item.itemType !== "quiz" ? " وكل ما تحتويه" : ""}، بما في ذلك ملفات الوسائط المرتبطة به. لا يمكن التراجع عن هذا الإجراء.`,
    confirmLabel: "حذف نهائياً",
    onConfirm: async () => {
      try {
        await postAdminItemAction("trash-empty", { trashItemId: item.id });
        showMessage(`تم حذف "${item.name}" نهائياً.`);
        loadTrash();
      } catch (err) {
        showMessage(err.message, true);
      }
    },
  });
}

// ── "إفراغ السلة" — double-confirm (button confirm + typed phrase), same
// pattern as deleteAllUserContent() on the home page for "حذف الكل". Uses
// control.html's own typed-confirm modal (rather than the shared
// notifications.js _confirmTyped(), which depends on theme CSS variables
// that this standalone dark-gold page doesn't define).
const EMPTY_TRASH_PHRASE = "افراغ السلة";

function closeTypedConfirmModal() {
  document.getElementById("typedConfirmModal").classList.remove("show");
  document.getElementById("typedConfirmInput").value = "";
  document.getElementById("typedConfirmBtn").disabled = true;
  hideTrashSectionForModal(false);
}
window.closeTypedConfirmModal = closeTypedConfirmModal;

async function openEmptyTrashConfirm() {
  // Ask the server what exactly would be deleted for THIS admin, and say so in the dialog.
  let plan;
  try {
    plan = await postAdminItemAction("trash-empty", { all: true, dryRun: true });
  } catch (err) {
    showMessage(err.message, true);
    return;
  }
  if (!plan.willPurge) {
    showMessage(
      plan.skipped
        ? `لا توجد عناصر حذفتَها أنت. ${plan.skipped} عنصر حذفها مشرفون آخرون ولن تُحذف من هنا.`
        : "لا توجد عناصر لحذفها.",
    );
    return;
  }
  const parts = Object.entries(plan.byType)
    .map(([type, n]) => `${n} ${TRASH_TYPE_LABELS[type] || type}`)
    .join("، ");
  let bodyHtml = plan.isOwner
    ? `سيتم حذف كل العناصر الموجودة في سلة المهملات (${plan.willPurge}: ${parts}) نهائياً`
    : `سيتم حذف ${plan.willPurge} عنصر حذفتَها أنت (${parts}) نهائياً`;
  bodyHtml += "، بما في ذلك ملفات الوسائط المرتبطة بها. لا يمكن التراجع عن هذا الإجراء.";
  if (plan.skipped) {
    bodyHtml += ` لن يُحذف ${plan.skipped} عنصر حذفه مشرفون آخرون في مراحلك، وسيبقى في السلة.`;
  }
  openConfirmModal({
    icon: "&#9888;",
    title: plan.isOwner ? "إفراغ سلة المهملات" : "حذف عناصري نهائياً",
    bodyHtml,
    confirmLabel: "متابعة",
    onConfirm: () => {
      // Keep the trash section hidden through the handoff to the typed
      // modal — openConfirmModal's own closeModal() (called right after
      // this onConfirm resolves) would otherwise un-hide it for the brief
      // moment before the typed modal takes over.
      hideTrashSectionForModal(true);
      document.getElementById("typedConfirmBody").textContent =
        `اكتب العبارة التالية بالضبط لتأكيد حذف ${plan.willPurge} عنصر نهائياً:`;
      document.getElementById("typedConfirmPhrase").textContent = EMPTY_TRASH_PHRASE;
      document.getElementById("typedConfirmModal").classList.add("show");

      const input = document.getElementById("typedConfirmInput");
      const confirmBtn = document.getElementById("typedConfirmBtn");
      input.oninput = () => {
        confirmBtn.disabled = input.value.trim() !== EMPTY_TRASH_PHRASE;
      };
      confirmBtn.onclick = async () => {
        await withButtonLoading(confirmBtn, async () => {
          try {
            // `expected` makes the server refuse if the trash changed since the dialog was shown.
            const data = await postAdminItemAction("trash-empty", { all: true, expected: plan.willPurge });
            showMessage(`تم حذف ${data.purged} عنصر نهائياً${data.skipped ? `، وبقي ${data.skipped} عنصر حذفه مشرفون آخرون` : ""}.`);
            loadTrash();
          } catch (err) {
            showMessage(err.message, true);
          }
        });
        closeTypedConfirmModal();
      };
    },
  });
}

async function saveTrashRetention() {
  const days = Number(document.getElementById("trashRetentionInput").value);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    showMessage("مدة الاحتفاظ يجب أن تكون بين 1 و 365 يوماً.", true);
    return;
  }
  await withButtonLoading(document.getElementById("saveRetentionBtn"), async () => {
    try {
      await postAdminItemAction("trash-settings", { retentionDays: days });
      showMessage("تم تحديث مدة الاحتفاظ بنجاح.");
    } catch (err) {
      showMessage(err.message, true);
    }
  });
}

$on("refreshRequestsBtn", "click", loadData);
document.querySelectorAll(".requests-filter-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".requests-filter-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    _requestsFilter = tab.dataset.filter;
    renderRequestsList();
  });
});
$on("refreshTrashBtn", "click", loadTrash);
$on("emptyTrashBtn", "click", openEmptyTrashConfirm);
$on("saveRetentionBtn", "click", saveTrashRetention);
$on("typedConfirmModal", "click", function (e) {
  if (e.target === this) closeTypedConfirmModal();
});
document.querySelectorAll(".trash-filter-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".trash-filter-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    trashFilter = tab.dataset.filter;
    renderTrashList();
  });
});

// ── Admin Requests Management ──────────────────────────────────────────────────

function renderRequestsList() {
  const list = document.getElementById("requestsList");
  if (!list) return;

  const filtered = _requestsFilter === "all"
    ? _adminRequests
    : _adminRequests.filter((r) => r.status === _requestsFilter);

  if (filtered.length === 0) {
    const emptyMsg = {
      pending: "لا توجد طلبات معلّقة",
      approved: "لا توجد طلبات موافق عليها",
      rejected: "لا توجد طلبات مرفوضة",
      all: "لا توجد طلبات",
    };
    list.innerHTML = `<div class="requests-empty">${emptyMsg[_requestsFilter] || emptyMsg.all}</div>`;
    return;
  }

  list.innerHTML = "";
  filtered.forEach((req) => {
    const date = new Date(req.created_at).toLocaleDateString("ar-EG", {
      year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
    const statusLabels = { pending: "معلّق", approved: "موافق عليه", rejected: "مرفوض" };
    const statusClasses = { pending: "pending", approved: "approved", rejected: "rejected" };

    const card = document.createElement("div");
    card.className = "request-card";
    card.innerHTML = `
      <div class="request-card-header">
        <span class="request-status request-status--${statusClasses[req.status] || "pending"}">${statusLabels[req.status] || req.status}</span>
        <span class="request-date">${date}</span>
      </div>
      <div class="request-card-body">
        <div class="request-field"><span class="request-field-label">الاسم:</span> <span class="request-field-value">${escapeHtml(req.full_name)}</span></div>
        <div class="request-field"><span class="request-field-label">البريد:</span> <span class="request-field-value" dir="ltr">${escapeHtml(req.email)}</span></div>
        ${req.college ? `<div class="request-field"><span class="request-field-label">الكلية/المرحلة:</span> <span class="request-field-value">${escapeHtml(req.college)}</span></div>` : ""}
        <div class="request-field"><span class="request-field-label">السبب:</span> <span class="request-field-value request-reason">${escapeHtml(req.reason)}</span></div>
        ${req.notes ? `<div class="request-field"><span class="request-field-label">ملاحظات:</span> <span class="request-field-value">${escapeHtml(req.notes)}</span></div>` : ""}
        ${req.reviewed_by ? `<div class="request-field"><span class="request-field-label">تمت المراجعة بواسطة:</span> <span class="request-field-value" dir="ltr">${escapeHtml(req.reviewed_by)}</span></div>` : ""}
      </div>
      ${req.status === "pending" ? `
      <div class="request-card-actions">
        <button class="btn-primary request-action-btn" data-action="approve" data-id="${req.id}">✓ قبول وإضافة مشرف</button>
        <button class="btn-remove request-action-btn" data-action="reject" data-id="${req.id}">✗ رفض</button>
      </div>` : `
      <div class="request-card-actions">
        <button class="btn-remove request-action-btn" data-action="delete" data-id="${req.id}" style="font-size:0.8rem;">حذف الطلب</button>
      </div>`}
    `;
    list.appendChild(card);
  });

  // Attach action handlers
  list.querySelectorAll(".request-action-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      if (action === "approve") {
        openConfirmModal({
          icon: "✓",
          title: "تأكيد الموافقة",
          bodyHtml: "سيتم إضافة هذا الشخص كمشرف على المنصة. هل تريد المتابعة؟",
          confirmLabel: "قبول وإضافة",
          onConfirm: () => approveAdminRequest(id),
        });
      } else if (action === "reject") {
        openConfirmModal({
          icon: "✗",
          title: "تأكيد الرفض",
          bodyHtml: "هل أنت متأكد من رفض هذا الطلب؟",
          confirmLabel: "رفض",
          onConfirm: () => rejectAdminRequest(id),
        });
      } else if (action === "delete") {
        openConfirmModal({
          icon: "&#9888;",
          title: "حذف الطلب",
          bodyHtml: "هل أنت متأكد من حذف هذا الطلب نهائياً؟",
          confirmLabel: "حذف",
          onConfirm: () => deleteAdminRequest(id),
        });
      }
    });
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str || "";
  return div.innerHTML;
}

async function approveAdminRequest(requestId) {
  try {
    await _initReady;
    const res = await fetch(API_URL, {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify({ action: "approve_admin_request", requestId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    showMessage("تم قبول الطلب وإضافة المشرف بنجاح");
    loadData();
  } catch (err) {
    showMessage(err.message, true);
  }
}

async function rejectAdminRequest(requestId) {
  try {
    await _initReady;
    const res = await fetch(API_URL, {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify({ action: "reject_admin_request", requestId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    showMessage("تم رفض الطلب");
    loadData();
  } catch (err) {
    showMessage(err.message, true);
  }
}

async function deleteAdminRequest(requestId) {
  try {
    await _initReady;
    const res = await fetch(API_URL, {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify({ action: "delete_admin_request", requestId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    showMessage("تم حذف الطلب");
    loadData();
  } catch (err) {
    showMessage(err.message, true);
  }
}

// ── Logout ─────────────────────────────────────────────────────────────────────
// signOutActiveAccount() ends THIS device's session for the active account only (local
// Supabase sign-out, this device's admin session revoked) and, if another account is
// stored in this browser, switches to it. Otherwise it redirects to /my-content.
window.logout = async function () {
  let next = { switched: false };
  try {
    next = await signOutActiveAccount();
  } catch (err) {
    console.error("[control] Error during logout:", err);
  }
  if (next.switched) finishSwitch(next.isOwner);
  else window.location.href = "/my-content";
};

// ── Start ───────────────────────────────────────────────────────────────────────
init();