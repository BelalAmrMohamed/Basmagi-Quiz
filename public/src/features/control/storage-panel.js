// Admin-only media storage panel on /control: usage meter + unused-file cleanup.
import { mountStorageBanner, listOrphans, deleteOrphans, fetchStorageUsageByScope } from "../../shared/storage-guard.js";
import { isAdminAuthenticated } from "../../shared/adminAuth.js";

const $ = (id) => document.getElementById(id);
const mb = (n) => (n / 1048576).toFixed(1);

async function refresh() { await mountStorageBanner($("storageMeter")); }

async function cleanup() {
  const btn = $("storageCleanBtn");
  btn.disabled = true;
  try {
    const { orphans, bytes } = await listOrphans();
    if (!orphans.length) { $("storageCleanMsg").textContent = "لا توجد ملفات غير مستخدمة."; return; }
    if (!confirm(`سيتم حذف ${orphans.length} ملف غير مستخدم (${mb(bytes)}MB) نهائياً. متابعة؟`)) return;
    const { removed } = await deleteOrphans();
    $("storageCleanMsg").textContent = `تم حذف ${removed} ملف.`;
    await refresh();
  } catch (e) { $("storageCleanMsg").textContent = e.message; }
  finally { btn.disabled = false; }
}

const SCOPE_NAMES = {
  Primary: "الابتدائية", Middle: "الإعدادية", High: "الثانوية", University: "الجامعية", Featured: "مسارات مميزة",
  shared: "مشترك بين مراحل", unclassified: "غير مصنّف",
};

/** Per-scope usage (read-only). Scans all content, so it runs only when the button is pressed. */
async function showByScope() {
  const btn = $("storageScopeBtn");
  const host = $("storageByScope");
  btn.disabled = true;
  host.textContent = "جارٍ الحساب…";
  try {
    const data = await fetchStorageUsageByScope();
    const byScope = new Map(data.rows.map((r) => [r.scope, r]));
    // "غير مصنّف" is always listed, even when empty; other rows only when they hold files.
    const rows = [...data.rows.filter((r) => r.scope !== "unclassified"), byScope.get("unclassified") || { scope: "unclassified", bytes: 0, files: 0 }];
    const max = Math.max(1, ...rows.map((r) => r.bytes));
    host.replaceChildren(
      ...rows.map((r) => {
        const row = document.createElement("div");
        row.className = "storage-scope-row";
        const name = document.createElement("span");
        name.textContent = SCOPE_NAMES[r.scope] || r.scope;
        const bar = document.createElement("div");
        bar.className = "storage-scope-bar";
        const fill = document.createElement("span");
        fill.style.width = `${Math.round((r.bytes / max) * 100)}%`;
        bar.appendChild(fill);
        const val = document.createElement("span");
        val.textContent = `${mb(r.bytes)}MB · ${r.files.toLocaleString("ar-EG")} ملف`;
        row.append(name, bar, val);
        return row;
      }),
    );
  } catch (e) {
    host.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

if (isAdminAuthenticated() && $("storageSection")) {
  $("storageScopeBtn")?.addEventListener("click", showByScope);
  $("storageSection").hidden = false;
  $("storageCleanBtn").addEventListener("click", cleanup);
  void refresh();
}
