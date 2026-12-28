// =============================================================================
// public/src/features/notebook/notebook-page.js
// /notebook/:slug-or-id — loads a PUBLISHED notebook (notebook_public) and
// mounts the notebook runtime selected by notebook.runtime.
// MATLAB code runs in a Web Worker; C++ code runs through an online compiler. Learner
// edits are autosaved locally by the runtime, scoped by notebook id + schema
// version. Notebooks are unscored (no attempts / points / profile sync).
// =============================================================================
import { LIBRARY_KEY } from "../../shared/library-key.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { parseNotebookRoute, isUuid, prepareNotebook } from "./notebook-data.js";
import { resolveNotebookLang, notebookText } from "../../shared/notebook-lang.js";
import { showNotebookInfoModal } from "../home/notebook-actions.js";
import { renderMarkdown as renderSharedMarkdown } from "../../shared/markdown.js";
import { createWorkspaceBridge } from "../../shared/workspace-bridge.js";
import { exportNotebookZip } from "../../shared/notebook-bundle.js";
import { loadRuntime } from "../../shared/runtime-loader.js";
import { _confirm, _prompt, showNotification } from "../../components/notifications/notifications.js";
import { getToken, isAdminAuthenticated } from "../../shared/adminAuth.js";
import { normalizeNotebookContent } from "../../shared/content-rules.js";
import { prepareNotebookAssets, rollbackAssets } from "../../shared/notebook-publish-assets.js";
import { RUNTIME_CONFIG } from "../../shared/runtime-config.js";
import "./image-tool-window.js";
import "./notebook-output-controls.js";
import "./notebook-menu-controls.js";
import { mountNotebookAgent } from "./notebook-agent.js";
import { buildNotebookContent, describeCellChanges } from "../home/local-notebook.js";
import { addLocalApplyBar, addSaveStateShortcuts, addDetailsMenuItem, saveLocalDetails } from "./notebook-view-actions.js";
import { showNotebookDownloadModal } from "../home/notebook-actions.js";

const LOAD_TIMEOUT_MS = 15000;

const $ = (id) => document.getElementById(id);

function showError(message, { retry } = {}) {
  const status = $("notebookStatus");
  $("contentArea").setAttribute("aria-busy", "false");
  status.className = "notebook-status notebook-status--error";
  status.setAttribute("role", "alert");
  status.replaceChildren();
  const text = document.createElement("p");
  text.textContent = message;
  status.append(text);
  if (retry) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "notebook-retry";
    btn.textContent = "إعادة المحاولة";
    btn.addEventListener("click", retry);
    status.append(btn);
  }
  const home = document.createElement("a");
  home.href = "/";
  home.className = "notebook-home-link";
  home.textContent = "العودة إلى الصفحة الرئيسية";
  status.append(home);
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchNotebookRow(ref) {
  const supabase = await ensureSharedSupabaseClient();
  if (!supabase) throw new Error("تعذر الاتصال بالخادم.");
  const query = supabase
    .from("notebook_public")
    .select("*");
  const request = isUuid(ref) ? query.eq("id", ref).maybeSingle() : query.eq("slug", ref).maybeSingle();
  const { data, error } = await withTimeout(request, LOAD_TIMEOUT_MS, "انتهت مهلة تحميل الدفتر.");
  if (error) throw new Error("تعذر تحميل الدفتر. حاول مجدداً.");
  return data || null;
}

const cellToPlain = (c) => ({ type: c.type, source: c.source, ...(typeof c.stdin === "string" ? { stdin: c.stdin } : {}), ...(c.challenge && typeof c.challenge === "object" ? { challenge: c.challenge } : {}) });

/** Workspace (browser-only) notebook from «محتواي»: /notebook/<user_notebook_…>?type=user */
function readLocalNotebookRow(ref) {
  let items;
  try { items = JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]"); } catch { return null; }
  const r = Array.isArray(items) ? items.find((i) => (i.id || i.meta?.id) === ref && i.meta?.type === "notebook") : null;
  if (!r) return null;
  return {
    ...r,
    id: r.id || r.meta?.id,
    title: r.meta?.title,
    description: r.meta?.description,
    runtime: r.notebook?.runtime,
    // Older AI Agent saves stored only { cells }: rebuild the full shape so they open.
    content: r.notebook?.content && !r.notebook.content.schemaVersion
      ? buildNotebookContent(r.notebook.content.cells, { runtime: r.notebook.runtime, language: r.notebook.language || r.meta?.language, previous: r.notebook.content })
      : r.notebook?.content,
    language: r.notebook?.language || r.meta?.language || "",
  };
}

function applyPageLang(lang) {
  const area = $("contentArea");
  area.setAttribute("dir", lang === "ar" ? "rtl" : "ltr");
  area.setAttribute("lang", lang);
  const loadingLabel = $("notebookStatus").querySelector(".notebook-loading-label");
  if (loadingLabel) loadingLabel.textContent = lang === "ar" ? "جاري تجهيز الدفتر…" : "Preparing your notebook…";
}

async function init() {
  const route = parseNotebookRoute(location.pathname, location.search);
  if (route.mode !== "view") return startEditorMode(route);
  const ref = route.ref;
  if (!ref) return showError("رابط الدفتر غير صالح.");

  let row;
  const isLocal = new URLSearchParams(location.search).get("type") === "user" || /^user_notebook_/.test(ref);
  if (isLocal) {
    row = readLocalNotebookRow(ref);
  } else {
    try {
      row = await fetchNotebookRow(ref);
    } catch (e) {
      return showError(e.message || "تعذر تحميل الدفتر.", { retry: init });
    }
  }

  const prepared = prepareNotebook(row);
  if (!prepared.ok) return showError(prepared.message);
  if (!isLocal && row?.id) import("../home/info-details.js").then((m) => m.recordNotebookView(row.id, row.created_by)).catch(() => { });
  const { notebook } = prepared;
  const lang = resolveNotebookLang(row.language || row.content?.language, notebook);
  applyPageLang(lang);

  document.title = `${notebook.title} | دفتر تفاعلي | منصة امتحانات بصمجي`;
  const metaDescription = notebook.runtime === "rust"
    ? "Interactive Rust notebook. Code is sent to an online compiler to run."
    : notebook.runtime === "python"
    ? "Interactive Python notebook that runs in your browser after an optional download."
    : notebook.runtime === "cpp"
    ? "Interactive C++17 notebook. Code is sent to an online compiler to run; an internet connection is required."
    : "دفتر تفاعلي بأسلوب MATLAB يعمل داخل المتصفح على منصة امتحانات بصمجي";
  for (const selector of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
    document.querySelector(selector)?.setAttribute("content", metaDescription);
  }

  let runtime;
  try {
    runtime = await loadRuntime(notebook.runtime);
  } catch {
    return showError(notebookText(lang, notebook.runtime === "cpp" && navigator.onLine === false ? "cppOffline" : "runtimeFailed"), { retry: init });
  }

  let handle, agent = null;
  const currentCells = () => (handle?.getCells?.() || notebook.cells).map(cellToPlain);
  try {
    handle = runtime.mount({
      root: $("notebookRoot"),
      baseUrl: RUNTIME_CONFIG[notebook.runtime].base,
      notebook,
      lang,
      onInfo: () => showNotebookInfoModal(currentRow()),
      onExport: () => showNotebookDownloadModal(currentRow(), null, { exportWithOutputs: handle.hasOutputs?.() ? (format) => handle.exportWithOutputs(format) : null }),
      ...(document.documentElement.classList.contains("embed-mode") ? {} : { onAskCell: (n) => void agent?.askAboutCell(n) }),
      onStaleLocal: async () => {
        const ar = lang === "ar";
        const ok = await _confirm(ar ? "تغيرت النسخة المحفوظة من هذا الدفتر (مثلاً بواسطة الباشــمبصمج) ولديك تعديلات لم تُطبَّق. هل تريد تحميل النسخة الجديدة؟ (ستفقد تعديلاتك)" : "The saved notebook changed (for example by the AI Agent) and you have unapplied edits. Load the new version? Your edits are discarded.");
        if (ok) handle?.resetToPublished?.();
      },
      renderMarkdown: (src) => renderSharedMarkdown(src),
      onPrompt: (message, value) => _prompt(message, value, { dismissOnBackdrop: false }),
      onNotice: (message) => window.dispatchEvent(new CustomEvent("notebook:notice", { detail: message })),
    });
  } catch (e) {
    console.error("[notebook-page] mount failed:", e);
    return showError(notebookText(lang, "mountFailed"));
  }
  if (["cpp", "python", "rust"].includes(notebook.runtime)) {
    window.__mlwebImport = async (file) => {
      try {
        if (/\.notebook\.zip$/i.test(file.name)) {
          const { parseNotebookZip } = await import("../../shared/workspace-zip.js");
          const bundle = await parseNotebookZip(await file.arrayBuffer());
          handle?.setCells?.(bundle.meta.content?.cells || bundle.meta.cells || []);
          return;
        }
        const { notebookFromFile } = await import("../../shared/notebook-convert.js");
        const imported = notebookFromFile(file.name, await file.text());
        if (imported.runtime !== notebook.runtime) throw new Error(`Choose a ${RUNTIME_CONFIG[notebook.runtime].label} source file or Jupyter notebook.`);
        handle?.setCells?.(imported.content.cells);
        imported.warnings.forEach((message) => window.dispatchEvent(new CustomEvent("notebook:notice", { detail: message })));
      } catch (error) {
        window.dispatchEvent(new CustomEvent("notebook:notice", { detail: error.message || "Import failed" }));
      }
    };
    window.addEventListener("pagehide", () => { delete window.__mlwebImport; }, { once: true });
  }
  $("notebookStatus").hidden = true;
  $("contentArea").setAttribute("aria-busy", "false");
  const wsKey = isLocal ? ref : `pub_${notebook.id}`;
  let wsBridge = null;
  // The notebook as it is on screen now, shaped like its stored row (info and download modals).
  function currentRow() {
    const content = { schemaVersion: 1, language: lang, cells: currentCells(), assets: notebook.assets };
    const meta = { title: notebook.title, description: notebook.description, source: row.source || "" };
    return isLocal
      ? { ...row, meta: { ...row.meta, ...meta }, notebook: { runtime: notebook.runtime, content } }
      : { ...row, ...meta, content };
  }
  agent = mountNotebookAgent({ getHandle: () => handle, getBridge: () => wsBridge, notebook, lang });
  window.__mlwebExport = {
    zip: () => exportNotebookZip({
      title: notebook.title, description: notebook.description, source: row.source || row.meta?.source || "", runtime: notebook.runtime, language: lang,
      cells: (handle?.getCells?.() || notebook.cells).map(cellToPlain), keys: [wsKey], assets: notebook.assets,
    }).catch((e) => window.dispatchEvent(new CustomEvent("notebook:notice", { detail: e.message || "Export failed" }))),
  };
  if (!isLocal) {
    addCopyBar({ title: notebook.title, description: notebook.description, source: row.source || "", runtime: notebook.runtime, assets: notebook.assets }, lang, () => (handle?.getCells?.() || notebook.cells).map(cellToPlain), wsKey);
    addAdminApplyBar({ notebook, lang, wsKey, getHandle: () => handle, getCells: () => (handle?.getCells?.() || notebook.cells).map(cellToPlain) });
    if (row.course_id) void mountCourseNotebooksDropdown({ courseId: row.course_id, currentId: notebook.id, lang });
  }
  const root = $("notebookRoot");
  const applyDetails = (next) => {
    Object.assign(notebook, { title: next.title, description: next.description });
    Object.assign(row, next);
    if (row.meta) Object.assign(row.meta, next);
    const heading = root.querySelector("#nbTitle");
    if (heading) heading.textContent = next.title;
    document.title = `${next.title} | دفتر تفاعلي | منصة امتحانات بصمجي`;
    showNotification(lang === "ar" ? "تم الحفظ" : "Saved", lang === "ar" ? "تم تحديث معلومات الدفتر." : "Notebook details updated.", "success");
  };
  if (isLocal) addLocalApplyBar({ root, notebook, id: ref, lang, getHandle: () => handle, getCells: currentCells });
  addDetailsMenuItem({
    root, lang,
    canShow: () => isLocal || isAdminAuthenticated(),
    getValues: () => ({ title: notebook.title, description: notebook.description, source: row.source }),
    save: async (next) => {
      if (isLocal) saveLocalDetails(ref, next, lang === "ar");
      else await updatePublicDetails(notebook.id, next);
      applyDetails(next);
    },
  });
  addSaveStateShortcuts({ root, lang });
  restoreFiles(wsKey, notebook.assets).then((bridge) => {
    wsBridge = bridge;
    return bridge && import("./notebook-files-strip.js").then(({ mountFilesStrip }) => mountFilesStrip({
      before: $("notebookRoot"), lang, bridge,
      getMeta: () => ({ title: notebook.title, description: notebook.description, source: row.source || "", runtime: notebook.runtime, language: lang, cells: (handle?.getCells?.() || notebook.cells).map(cellToPlain), assets: notebook.assets }),
    }));
  }).catch((e) => console.warn("[notebook-page] files strip failed:", e));
}

/** Admin: new title / description / source; the published cells are re-read so they are not overwritten. */
async function updatePublicDetails(id, details) {
  const fresh = await fetchNotebookRow(id);
  if (!fresh) throw new Error("الدفتر غير موجود.");
  const res = await fetch("/api/admin", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
    body: JSON.stringify({ action: "update-notebook", id, runtime: fresh.runtime, content: fresh.content, ...details }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "فشل حفظ التعديلات.");
}

/** /notebook/new and /notebook/edit/<id>: the editor (and, for admins, publishing) loads on demand. */
async function startEditorMode(route) {
  if (route.mode === "edit" && !route.ref) return showError("رابط الدفتر غير صالح.");
  $("notebookStatus").hidden = true;
  $("notebookRoot").hidden = true;
  $("cnbShell").hidden = false;
  $("contentArea").classList.remove("notebook-page-shell");
  $("contentArea").setAttribute("aria-busy", "false");
  document.title = `${route.mode === "new" ? "إنشاء دفتر تفاعلي" : "تعديل دفتر تفاعلي"} | منصة امتحانات بصمجي`;
  document.querySelector('meta[name="robots"]')?.setAttribute("content", "noindex, nofollow");
  document.querySelector('link[rel="canonical"]')?.remove();
  document.querySelector('.menu-item[href="/notebook/new"]')?.classList.add("active");
  const { startEditor } = await import("./notebook-editor.js");
  await startEditor(route.mode === "edit" ? route.ref : null);
}

/**
 * "Edit a copy" for published notebooks (copy lives only in this browser's My
 * Content). Lives inside the runtime's own notebook menu (.toolbar-menu-items)
 * rather than a separate bar above the notebook — the runtime rebuilds that
 * menu on mount and on state changes, so (like notebook-files-strip.js's Drive
 * items) a MutationObserver re-adds the entry whenever it disappears.
 */
function addCopyBar(nb, lang, getCells, wsKey) {
  const label = lang === "ar" ? "تعديل نسخة خاصة بي" : "Edit a copy";
  let busy = false;
  const root = $("notebookRoot");

  const run = async (btn) => {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    try {
      const { copyNotebookToLocal } = await import("./notebook-copy.js");
      const id = await copyNotebookToLocal({ ...nb, language: lang, cells: getCells(), sourceKey: wsKey });
      location.href = `/notebook/edit/${encodeURIComponent(id)}`;
    } catch (e) {
      busy = false;
      btn.disabled = false;
      window.dispatchEvent(new CustomEvent("notebook:notice", { detail: e.message || "Could not create a copy" }));
    }
  };

  let queued = false;
  const inject = () => {
    queued = false;
    const menu = root.querySelector(".toolbar-menu-items");
    if (!menu || menu.querySelector("[data-nb-edit-copy]")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "menuitem");
    btn.dataset.nbEditCopy = "";
    btn.textContent = label;
    btn.addEventListener("click", () => {
      btn.closest("details")?.removeAttribute("open");
      run(btn);
    });
    menu.append(btn);
  };
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(inject); } }).observe(root, { childList: true, subtree: true });
  inject();
}

/**
 * Admin-only "Apply to Public" button in the notebook toolbar (#bar).
 * Lets admins push live edits from /notebook/:ref directly to notebook_public via /api/admin.
 */
function addAdminApplyBar({ notebook, lang, wsKey, getHandle, getCells }) {
  const ar = lang === "ar";
  const label = ar ? "تطبيق على الدفتر العام" : "Apply to Public";
  const savingLabel = ar ? "جاري الحفظ…" : "Applying…";
  const noChangesTip = ar ? "لا توجد تعديلات لتطبيقها" : "No changes to apply";
  let busy = false;
  const root = $("notebookRoot");

  // Enabled only while the notebook differs from the published version (the
  // runtime's "Local edits" state). An older runtime build without the hook
  // keeps the button enabled.
  const isEdited = () => {
    try {
      const h = getHandle?.();
      return typeof h?.isLocallyEdited === "function" ? !!h.isLocallyEdited() : true;
    } catch { return true; }
  };
  const syncButton = (btn) => {
    const edited = isEdited();
    btn.disabled = busy || !edited;
    btn.setAttribute("aria-disabled", String(btn.disabled));
    if (edited) btn.removeAttribute("title"); else btn.title = noChangesTip;
  };
  const syncAll = () => root.querySelectorAll("[data-nb-apply-public]").forEach(syncButton);

  const run = async (btn) => {
    if (busy) return;
    const cells = getCells();
    const ok = await _confirm(
      ar
        ? `هل تريد تطبيق التعديلات على الدفتر العام المنشور "${notebook.title}"؟ ${describeCellChanges(notebook.cells, cells, true)}`
        : `Apply your changes to the live public notebook "${notebook.title}"? ${describeCellChanges(notebook.cells, cells, false)}`,
    );
    if (!ok) return;
    busy = true;
    syncButton(btn);
    btn.textContent = savingLabel;
    let up = { cells, assets: notebook.assets || [], reserved: [] };
    try {
      up = await prepareNotebookAssets({ workspaceKey: wsKey, cells, knownAssets: notebook.assets || [], compress: true });
      const content = { ...normalizeNotebookContent(up.cells, lang, notebook.runtime), ...(up.assets.length ? { assets: up.assets } : {}) };
      const res = await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({ action: "update-notebook", id: notebook.id, title: notebook.title, runtime: notebook.runtime, content }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        await rollbackAssets(up.reserved);
        throw new Error(body.error || (ar ? "فشل تحديث الدفتر العام." : "Failed to update public notebook."));
      }
      notebook.assets = up.assets;
      notebook.cells = up.cells;
      // The current cells are now the published version: reset #saveState
      // ("Local edits" → "Published version") and disable this button again.
      getHandle?.()?.markPublished?.();
      showNotification(ar ? "تم التحديث" : "Updated", ar ? "تم تطبيق التعديلات على الدفتر العام بنجاح." : "Changes applied to the public notebook.", "success");
    } catch (e) {
      showNotification(ar ? "تعذر الحفظ" : "Update failed", e.message || "Unknown error", "error");
    } finally {
      busy = false;
      btn.textContent = label;
      syncButton(btn);
    }
  };

  let queued = false;
  const inject = () => {
    queued = false;
    const menu = root.querySelector(".toolbar-menu-items");
    if (!menu) return;
    const existing = menu.querySelector("[data-nb-apply-public]");
    if (!isAdminAuthenticated()) { existing?.remove(); return; }
    if (existing) { syncButton(existing); return; }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "menuitem");
    btn.className = "nb-apply-public-item";
    btn.dataset.nbApplyPublic = "";
    btn.textContent = label;
    syncButton(btn);
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      btn.closest("details")?.removeAttribute("open");
      void run(btn);
    });
    const copyBtn = menu.querySelector("[data-nb-edit-copy]");
    if (copyBtn && copyBtn.parentNode === menu) menu.insertBefore(btn, copyBtn);
    else menu.append(btn);
  };
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(inject); } }).observe(root, { childList: true, subtree: true });
  window.addEventListener("storage", inject);
  window.addEventListener("admin:session-changed", inject);
  root.addEventListener("mlweb:savestate", syncAll);
  inject();
}

/**
 * Dynamic course notebooks dropdown: lists all published notebooks in the same course
 * (grouped by folder when folders exist), with the current notebook highlighted.
 */
async function mountCourseNotebooksDropdown({ courseId, currentId, lang }) {
  try {
    const supabase = await ensureSharedSupabaseClient();
    if (!supabase) return;
    const [{ data: notebooks, error }, { data: folders }] = await Promise.all([
      supabase
        .from("notebook_public")
        .select("id, slug, title, folder_id, sort_order, created_at")
        .eq("course_id", courseId)
        .order("sort_order", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: true }),
      supabase
        .from("folders")
        .select("id, name")
        .eq("course_id", courseId)
        .order("name", { ascending: true }),
    ]);
    if (error || !Array.isArray(notebooks) || notebooks.length < 2) return;

    const ar = lang === "ar";
    const nav = document.createElement("div");
    nav.className = "nb-course-nav";
    nav.id = "notebookCourseNav";

    const select = document.createElement("select");
    select.id = "notebookCourseSelect";
    select.className = "nb-course-select";
    select.title = ar ? "دروس المادة" : "Course notebooks";
    select.setAttribute("aria-label", ar ? "دروس المادة: اختر دفتراً" : "Course notebooks: select a notebook");

    const byRef = new Map();
    const makeOption = (nb) => {
      const val = String(nb.slug || nb.id);
      byRef.set(val, nb);
      const opt = document.createElement("option");
      opt.value = val;
      const isCurrent = nb.id === currentId;
      opt.textContent = isCurrent ? `✓ ${nb.title}` : nb.title;
      if (isCurrent) opt.selected = true;
      return opt;
    };

    const folderMap = new Map((folders || []).map((f) => [f.id, f.name]));
    const unfoldered = notebooks.filter((n) => !n.folder_id || !folderMap.has(n.folder_id));
    for (const nb of unfoldered) select.append(makeOption(nb));

    for (const f of folders || []) {
      const items = notebooks.filter((n) => n.folder_id === f.id);
      if (!items.length) continue;
      const group = document.createElement("optgroup");
      group.label = f.name;
      for (const nb of items) group.append(makeOption(nb));
      select.append(group);
    }

    select.addEventListener("change", () => {
      const chosen = byRef.get(select.value);
      if (!chosen || chosen.id === currentId) return;
      location.href = `/notebook/${encodeURIComponent(chosen.slug || chosen.id)}`;
    });

    const idx = notebooks.findIndex((n) => n.id === currentId);
    const count = document.createElement("span");
    count.className = "nb-course-nav-count";
    count.textContent = idx >= 0 ? `${idx + 1} / ${notebooks.length}` : `${notebooks.length}`;

    nav.append(select, count);
    const root = $("notebookRoot");
    let queuedNav = false;
    const placeNav = () => {
      queuedNav = false;
      const actions = root.querySelector("#actions");
      if (!actions) return;
      if (nav.parentNode === actions) return;
      const anchor = actions.querySelector("#localNote") || actions.querySelector(".toolbar-menu");
      if (anchor && anchor.parentNode === actions) actions.insertBefore(nav, anchor);
      else actions.append(nav);
    };
    new MutationObserver(() => { if (!queuedNav) { queuedNav = true; requestAnimationFrame(placeNav); } }).observe(root, { childList: true, subtree: true });
    placeNav();
  } catch (e) {
    console.warn("[notebook-page] course dropdown failed:", e);
  }
}

/** Workspace files: the visitor's own saved files first, then the published manifest (missing names only). */
async function restoreFiles(key, assets) {
  try {
    const bridge = createWorkspaceBridge(key, { onWarn: (m) => window.dispatchEvent(new CustomEvent("notebook:notice", { detail: m })) });
    await bridge.restore();
    const have = new Set((await bridge.list()).map((f) => f.path));
    const missing = (assets || []).filter((a) => !have.has(a.path));
    if (missing.length) await bridge.loadManifest(missing);
    return bridge;
  } catch (e) { console.warn("[notebook-page] workspace restore failed:", e); return null; }
}

void init();
