// Developer-only "سجل النشاط" list on /control: pages through admin_audit_log (action audit-log-list).
// The module has no side effects on import; control.js calls initAuditLog().
import { relativeTimeAr, exactTimeAr } from "./time-ar.js";

/** Arabic label per action slug. Keep in sync with AUDIT_ACTIONS in api/_audit.js. */
export const AUDIT_LABELS = {
  trash_restore: "استعادة من السلة",
  trash_purge: "حذف نهائي من السلة",
  admin_add: "إضافة مشرف",
  admin_remove: "إزالة مشرف",
  admin_scopes_change: "تغيير صلاحيات مشرف",
  announcement_send: "إرسال إعلان",
  storage_cleanup: "تنظيف ملفات الوسائط",
  sessions_revoke_others: "تسجيل الخروج من الأجهزة الأخرى",
  item_move_bulk: "نقل عدة عناصر",
  youtube_rename: "تعديل عنوان أو وصف يوتيوب",
  youtube_refresh: "تحديث بيانات يوتيوب",
  lesson_video_set: "إضافة أو تغيير فيديو درس",
  lesson_video_remove: "حذف فيديو درس",
  result_video_add: "إضافة فيديو نتيجة",
  result_video_update: "تعديل فيديو نتيجة",
  result_video_delete: "حذف فيديو نتيجة",
  site_settings_change: "تغيير إعدادات الموقع",
};

const SCOPES = { Primary: "الابتدائية", Middle: "الإعدادية", High: "الثانوية", University: "الجامعية", Featured: "مسارات مميزة" };
const scopeList = (a) => (a == null ? "كل المراحل" : a.length ? a.map((s) => SCOPES[s] || s).join("، ") : "بدون مراحل");

/** One short Arabic detail line for an entry (what changed), from its meta. */
export function auditDetail(entry) {
  const m = entry.meta || {};
  switch (entry.action) {
    case "trash_restore": return `${m.restored ?? 0} من ${m.requested ?? m.restored ?? 0} عنصر`;
    case "trash_purge":
      return m.mode === "all"
        ? `إفراغ السلة: ${m.count ?? 0} عنصر${m.skipped ? `، تم تخطي ${m.skipped}` : ""}`
        : `${m.count ?? 1} عنصر`;
    case "admin_scopes_change": return `من: ${scopeList(m.before)} ← إلى: ${scopeList(m.after)}`;
    case "announcement_send": return `${m.recipients ?? 0} مستلم${m.scopes ? ` · ${scopeList(m.scopes)}` : ""}`;
    case "storage_cleanup": return `${m.removed ?? 0} ملف · ${((m.bytes || 0) / 1048576).toFixed(1)}MB`;
    case "sessions_revoke_others": return `${m.revoked ?? 0} جهاز`;
    case "result_video_add": return `${m.min ?? 0}–${m.max ?? 100}% · ${((m.bytes || 0) / 1048576).toFixed(1)}MB`;
    default: return "";
  }
}

export function initAuditLog({ post }) {
  const section = document.getElementById("auditSection");
  if (!section) return;
  section.hidden = false;
  const list = document.getElementById("auditList");
  const actorSel = document.getElementById("auditActor");
  const actionSel = document.getElementById("auditAction");
  const moreBtn = document.getElementById("auditMore");
  actionSel.replaceChildren(new Option("كل الإجراءات", ""), ...Object.entries(AUDIT_LABELS).map(([v, l]) => new Option(l, v)));
  let cursor = null;
  let seq = 0;

  const row = (e) => {
    const li = document.createElement("div");
    li.className = "audit-row";
    const head = document.createElement("div");
    head.className = "audit-row-head";
    const label = document.createElement("span");
    label.className = "audit-action";
    label.textContent = AUDIT_LABELS[e.action] || e.action;
    const time = document.createElement("span");
    time.className = "audit-time";
    time.textContent = relativeTimeAr(e.createdAt);
    time.title = exactTimeAr(e.createdAt);
    head.append(label, time);
    const meta = document.createElement("div");
    meta.className = "audit-row-meta";
    const parts = [e.actor, e.target, auditDetail(e)].filter(Boolean);
    meta.textContent = parts.join(" · ");
    li.append(head, meta);
    return li;
  };

  async function load(reset) {
    const my = ++seq;
    if (reset) { cursor = null; list.replaceChildren(); }
    moreBtn.disabled = true;
    try {
      const data = await post("audit-log-list", { before: cursor || undefined, actor: actorSel.value || undefined, kind: actionSel.value || undefined });
      if (my !== seq) return;
      if (data.actors && reset && actorSel.options.length <= 1) {
        actorSel.replaceChildren(new Option("كل المشرفين", ""), ...data.actors.map((a) => new Option(a, a)));
      }
      data.items.forEach((e) => list.appendChild(row(e)));
      if (!list.children.length) {
        const empty = document.createElement("div");
        empty.className = "admin-empty";
        empty.textContent = "لا توجد سجلات مطابقة.";
        list.appendChild(empty);
      }
      cursor = data.items.length ? data.items[data.items.length - 1].createdAt : cursor;
      moreBtn.hidden = !data.hasMore;
    } catch (err) {
      list.replaceChildren(Object.assign(document.createElement("div"), { className: "admin-empty", textContent: err.message }));
      moreBtn.hidden = true;
    } finally {
      moreBtn.disabled = false;
    }
  }
  actorSel.addEventListener("change", () => load(true));
  actionSel.addEventListener("change", () => load(true));
  moreBtn.addEventListener("click", () => load(false));
  document.getElementById("auditRefresh")?.addEventListener("click", () => load(true));
  load(true);
}
