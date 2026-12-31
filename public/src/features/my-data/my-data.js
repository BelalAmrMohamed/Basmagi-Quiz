// public/src/features/my-data/my-data.js
// Dedicated transparency page (/my-data): shows what is stored on our servers
// (by role: unsigned / student / admin / developer) and what stays strictly
// inside the user's own browser (localStorage, sessionStorage, IndexedDB).
import { getToken as getAdminToken, getAdminRoleInfo } from "../../shared/adminAuth.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { showNotification } from "../../components/notifications/notifications.js";

const SENSITIVE_KEY_RE = /(api[_-]?key|ai_agent_key|token|secret|password|jwt|__bq_adm|auth|sb-.*-auth)/i;

let showSensitive = false;
let lastServerReport = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function byteSize(str) {
  try {
    return new Blob([String(str || "")]).size;
  } catch {
    return String(str || "").length;
  }
}

function fmtBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function maskValue(key, raw) {
  if (showSensitive || !SENSITIVE_KEY_RE.test(key)) {
    const s = String(raw ?? "");
    return s.length > 220 ? `${s.slice(0, 220)}… (${s.length} حرف)` : s;
  }
  return "•••••••• (مخفي لحمايتك)";
}

function categorizeKey(key) {
  if (/^(quiz_theme_pref|quiz_animations_pref|quiz_high_performance|sidebar_|quiz_bulb|result_video)/i.test(key)) {
    return "المظهر والتفضيلات";
  }
  if (/^(username|quiz_user_avatar|quiz_profile|user_profile|device_id|bq_device|subscribed_courses)/i.test(key)) {
    return "الملف الشخصي والتقدّم";
  }
  if (/^(ai_agent_|mcp_)/i.test(key)) {
    return "الباشــمبصمج ومفاتيح API";
  }
  if (SENSITIVE_KEY_RE.test(key)) {
    return "الجلسات والتوثيق";
  }
  return "بيانات أخرى";
}

function kvCard(label, value) {
  const box = el("div", "md-kv");
  box.append(el("span", "md-kv-label", label), el("span", "md-kv-value", value ?? "—"));
  return box;
}

function readStorageEntries(storage) {
  const entries = [];
  if (!storage) return entries;
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      const value = storage.getItem(key) || "";
      entries.push({ key, value, bytes: byteSize(key) + byteSize(value), category: categorizeKey(key) });
    }
  } catch { /* storage blocked */ }
  return entries.sort((a, b) => b.bytes - a.bytes);
}

async function readIndexedDbSummary() {
  if (!("indexedDB" in window) || typeof indexedDB.databases !== "function") {
    return { supported: false, databases: [] };
  }
  try {
    const dbs = await indexedDB.databases();
    const out = [];
    for (const info of dbs) {
      if (!info?.name) continue;
      const stores = await new Promise((resolve) => {
        try {
          const req = indexedDB.open(info.name);
          req.onerror = () => resolve([]);
          req.onsuccess = () => {
            const db = req.result;
            const names = [...db.objectStoreNames];
            db.close();
            resolve(names);
          };
        } catch {
          resolve([]);
        }
      });
      out.push({ name: info.name, version: info.version || 1, stores });
    }
    return { supported: true, databases: out };
  } catch {
    return { supported: false, databases: [] };
  }
}

async function loadServerData() {
  const badge = document.getElementById("mdRoleBadge");
  const target = document.getElementById("mdServerContent");
  if (!badge || !target) return;

  target.textContent = "";
  target.className = "md-stack";

  // 1) Check Admin / Developer session first.
  const adminInfo = getAdminRoleInfo();
  const adminToken = getAdminToken();
  if (adminInfo && adminToken) {
    const isOwner = !!adminInfo.isOwner;
    badge.dataset.role = isOwner ? "developer" : "admin";
    badge.textContent = isOwner ? "مطوّر المنصة" : "مشرف";

    let sessionCount = "—";
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: "sessions" }),
      });
      if (res.ok) {
        const data = await res.json();
        sessionCount = Array.isArray(data.sessions) ? `${data.sessions.length} جهاز` : "—";
      }
    } catch { /* ignore */ }

    const grid = el("div", "md-kv-grid");
    grid.append(
      kvCard("نوع الحساب", isOwner ? "مطوّر (Owner)" : "مشرف (Admin)"),
      kvCard("البريد الإلكتروني", adminInfo.email || "—"),
      kvCard("نطاق الصلاحيات", Array.isArray(adminInfo.allowedScopes) && adminInfo.allowedScopes.length ? adminInfo.allowedScopes.join("، ") : (isOwner ? "الكل" : "الافتراضي")),
      kvCard("الجلسات النشطة", sessionCount),
    );
    target.appendChild(grid);

    const note = el("div", "md-note");
    note.innerHTML = 'يمكنك مراجعة وإنهاء جلسات أجهزتك النشطة من <a href="/settings#devices">الإعدادات ← الأجهزة والأمان</a>. لا نحتفظ بمفاتيح API الخاصة بك على خوادمنا.';
    target.appendChild(note);

    lastServerReport = {
      role: isOwner ? "developer" : "admin",
      email: adminInfo.email || null,
      allowedScopes: adminInfo.allowedScopes || [],
      activeSessions: sessionCount,
    };
    return;
  }

  // 2) Check optional signed-in Student account (Supabase Auth).
  let studentToken = null;
  try {
    const sb = await ensureSharedSupabaseClient();
    const { data } = await sb?.auth.getSession() || {};
    studentToken = data?.session?.access_token || null;
  } catch { /* no supabase session */ }

  if (studentToken) {
    try {
      const res = await fetch("/api/user-profile?action=student-me", {
        headers: { Authorization: `Bearer ${studentToken}` },
      });
      if (res.ok) {
        const { profile, attempts } = await res.json();
        badge.dataset.role = "student";
        badge.textContent = "طالب مسجّل دخول";

        const grid = el("div", "md-kv-grid");
        grid.append(
          kvCard("اسم المستخدم", profile?.handle ? `@${profile.handle}` : "—"),
          kvCard("الاسم الظاهر", profile?.display_name || "—"),
          kvCard("النبذة", profile?.bio || "غير محددة"),
          kvCard("المستوى", String(profile?.current_level ?? 1)),
          kvCard("الامتحانات الناجحة", String(profile?.passed_quizzes ?? 0)),
          kvCard("سجل المحاولات المحفوظ", Array.isArray(attempts) ? `${attempts.length} محاولة` : "0"),
          kvCard("صورة شخصية / غلاف", `${profile?.avatar_url ? "نعم" : "لا"} / ${profile?.banner_url ? "نعم" : "لا"}`),
        );
        target.appendChild(grid);

        const note = el("div", "md-note");
        note.innerHTML = 'يمكنك تعديل بيانات حسابك أو حذف حسابك بالكامل من صفحة <a href="/profile">الحساب</a>.';
        target.appendChild(note);

        lastServerReport = {
          role: "student",
          handle: profile?.handle || null,
          display_name: profile?.display_name || null,
          current_level: profile?.current_level ?? 1,
          passed_quizzes: profile?.passed_quizzes ?? 0,
          attempts_count: Array.isArray(attempts) ? attempts.length : 0,
        };
        return;
      }
    } catch { /* fall through to unsigned */ }
  }

  // 3) Unsigned visitor: no personal account data stored on our servers.
  badge.dataset.role = "unsigned";
  badge.textContent = "غير مسجّل دخول";

  const callout = el("div", "md-callout");
  callout.append(
    el("strong", "", "لا توجد بيانات حساب شخصية محفوظة لك على خوادمنا."),
    el("p", "", "أنت تتصفح المنصة دون تسجيل دخول، لذلك لا نحفظ لك اسمًا أو بريدًا إلكترونيًا أو سجل حساب شخصي على الخادم."),
  );
  target.appendChild(callout);

  // Be transparent about the optional anonymous device_id row if present.
  const hasDeviceId = Object.keys(localStorage).some((k) => /device_id|bq_device/i.test(k));
  if (hasDeviceId) {
    const note = el("div", "md-note");
    note.textContent = "ملاحظة شفافية: يوجد في متصفحك معرّف جهاز عشوائي (UUID) يُستخدم فقط عند التواصل مع الباشــمبصمج أو مزامنة المستوى لحساب الحد اليومي المجاني، دون ربطه باسمك أو بريدك أو عنوان IP.";
    target.appendChild(note);
  }

  lastServerReport = {
    role: "unsigned",
    personalAccountDataStored: false,
    hasAnonymousDeviceId: hasDeviceId,
  };
}

function buildStorageTable(entries) {
  if (!entries.length) return el("p", "md-muted", "لا توجد بيانات مخزّنة في هذا القسم.");
  const table = el("table", "md-table");
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["المفتاح", "الحجم", "القيمة"]) hr.appendChild(el("th", "", h));
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = el("tbody");
  for (const e of entries) {
    const tr = el("tr");
    tr.appendChild(el("td", "md-mono", e.key));
    tr.appendChild(el("td", "md-group-meta", fmtBytes(e.bytes)));
    tr.appendChild(el("td", "md-mono", maskValue(e.key, e.value)));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

async function renderLocalData() {
  const kpis = document.getElementById("mdLocalKpis");
  const container = document.getElementById("mdLocalContent");
  if (!kpis || !container) return;

  const ls = readStorageEntries(window.localStorage);
  const ss = readStorageEntries(window.sessionStorage);
  const idb = await readIndexedDbSummary();

  const totalBytes = [...ls, ...ss].reduce((sum, e) => sum + e.bytes, 0);

  kpis.textContent = "";
  const kpi = (label, val) => {
    const tile = el("div", "md-kpi");
    tile.append(el("span", "md-kpi-value", val), el("span", "md-kpi-label", label));
    return tile;
  };
  kpis.append(
    kpi("عناصر localStorage", `${ls.length} (${fmtBytes(ls.reduce((s, e) => s + e.bytes, 0))})`),
    kpi("عناصر sessionStorage", `${ss.length} (${fmtBytes(ss.reduce((s, e) => s + e.bytes, 0))})`),
    kpi("قواعد IndexedDB", idb.supported ? `${idb.databases.length}` : "غير متاح"),
  );

  container.textContent = "";

  // Group localStorage by friendly Arabic category
  const byCategory = new Map();
  for (const e of ls) {
    if (!byCategory.has(e.category)) byCategory.set(e.category, []);
    byCategory.get(e.category).push(e);
  }

  for (const [cat, items] of byCategory) {
    const d = el("details", "md-group");
    const s = el("summary");
    s.append(el("span", "", `localStorage · ${cat}`), el("span", "md-group-meta", `${items.length} عنصر · ${fmtBytes(items.reduce((a, b) => a + b.bytes, 0))}`));
    const body = el("div", "md-group-body");
    body.appendChild(buildStorageTable(items));
    d.append(s, body);
    container.appendChild(d);
  }

  // sessionStorage
  const ssDetails = el("details", "md-group");
  const ssSum = el("summary");
  ssSum.append(el("span", "", "sessionStorage · مؤقت للجلسة الحالية"), el("span", "md-group-meta", `${ss.length} عنصر`));
  const ssBody = el("div", "md-group-body");
  ssBody.appendChild(buildStorageTable(ss));
  ssDetails.append(ssSum, ssBody);
  container.appendChild(ssDetails);

  // IndexedDB
  const idbDetails = el("details", "md-group");
  const idbSum = el("summary");
  idbSum.append(el("span", "", "IndexedDB · تخزين كبير محلي (مثل محادثات الباشــمبصمج)"), el("span", "md-group-meta", idb.supported ? `${idb.databases.length} قاعدة` : "غير مدعوم"));
  const idbBody = el("div", "md-group-body");
  if (!idb.supported) {
    idbBody.appendChild(el("p", "md-muted", "متصفحك لا يدعم استعراض قائمة قواعد IndexedDB."));
  } else if (!idb.databases.length) {
    idbBody.appendChild(el("p", "md-muted", "لا توجد قواعد IndexedDB على هذا الجهاز حاليًا."));
  } else {
    const table = el("table", "md-table");
    const thead = el("thead");
    const hr = el("tr");
    for (const h of ["القاعدة", "الإصدار", "الجداول (Stores)"]) hr.appendChild(el("th", "", h));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = el("tbody");
    for (const db of idb.databases) {
      const tr = el("tr");
      tr.appendChild(el("td", "md-mono", db.name));
      tr.appendChild(el("td", "md-group-meta", `v${db.version}`));
      tr.appendChild(el("td", "md-mono", db.stores.length ? db.stores.join(", ") : "—"));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    idbBody.appendChild(table);
  }
  idbDetails.append(idbSum, idbBody);
  container.appendChild(idbDetails);

  return { totalBytes, ls, ss, idb };
}

function wireControls() {
  const toggleBtn = document.getElementById("mdToggleSecrets");
  const refreshBtn = document.getElementById("mdRefreshBtn");
  const copyBtn = document.getElementById("mdCopyReport");

  toggleBtn?.addEventListener("click", () => {
    showSensitive = !showSensitive;
    toggleBtn.setAttribute("aria-pressed", String(showSensitive));
    toggleBtn.textContent = showSensitive ? "إخفاء القيم الحسّاسة" : "إظهار القيم الحسّاسة";
    void renderLocalData();
  });

  refreshBtn?.addEventListener("click", async () => {
    await Promise.all([loadServerData(), renderLocalData()]);
    showNotification("تم تحديث البيانات", "", "success", 2);
  });

  copyBtn?.addEventListener("click", async () => {
    try {
      const ls = readStorageEntries(window.localStorage).map((e) => ({ key: e.key, bytes: e.bytes, value: maskValue(e.key, e.value) }));
      const ss = readStorageEntries(window.sessionStorage).map((e) => ({ key: e.key, bytes: e.bytes, value: maskValue(e.key, e.value) }));
      const idb = await readIndexedDbSummary();
      const report = {
        generatedAt: new Date().toISOString(),
        server: lastServerReport,
        browserLocal: { localStorage: ls, sessionStorage: ss, indexedDB: idb.databases },
      };
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      showNotification("تم نسخ التقرير (JSON)", "", "success", 3);
    } catch {
      showNotification("تعذّر النسخ", "تأكد من صلاحية الحافظة", "error", 3);
    }
  });
}

async function init() {
  wireControls();
  await Promise.all([loadServerData(), renderLocalData()]);
}

init();
