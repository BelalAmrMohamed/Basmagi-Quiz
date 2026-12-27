// Reading-page controls around the runtime's notebook: apply / undo for «محتواي» notebooks, the
// "Local edits" popover, the unapplied dot, Ctrl+S, and editing title / description / source.
import { _confirm, showNotification } from "../../components/notifications/notifications.js";
import { LIBRARY_KEY } from "../../shared/library-key.js";
import { applyCellsToLocalNotebook, undoLocalApply, describeCellChanges } from "../home/local-notebook.js";

const APPLY_SELECTOR = "[data-nb-apply-local], [data-nb-apply-public]";

function readItems() {
  try { return JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]"); } catch { return []; }
}

/** Writes «محتواي»; when storage is full the undo backups are dropped before giving up. */
function writeItems(items) {
  try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(items)); } catch {
    items.forEach((i) => delete i.undo);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(items));
  }
}

/** Keeps one button inside the runtime's notebook menu; the runtime rebuilds that menu often. */
function addMenuItem(root, attr, label, onClick, sync = () => {}) {
  const inject = () => {
    const menu = root.querySelector(".toolbar-menu-items");
    if (!menu || menu.querySelector(`[${attr}]`)) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "menuitem");
    btn.setAttribute(attr, "");
    btn.textContent = label;
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      btn.closest("details")?.removeAttribute("open");
      void onClick();
    });
    menu.append(btn);
    sync(btn);
  };
  new MutationObserver(inject).observe(root, { childList: true, subtree: true });
  root.addEventListener("mlweb:savestate", () => { const b = root.querySelector(`[${attr}]`); if (b) sync(b); });
  inject();
}

export function addLocalApplyBar({ root, notebook, id, lang, getHandle, getCells }) {
  const ar = lang === "ar";
  const isEdited = () => !!getHandle()?.isLocallyEdited?.();
  const hasUndo = () => !!readItems().find((i) => (i.id || i.meta?.id) === id)?.undo;
  const fail = (e) => showNotification(ar ? "تعذر الحفظ" : "Could not save", e.message === "not-found" ? (ar ? "الدفتر لم يعد موجوداً في محتواي." : "This notebook is no longer in My Content.") : e.message, "error");

  const apply = async () => {
    const cells = getCells();
    const ok = await _confirm(`${ar ? "حفظ التعديلات في هذا الدفتر؟" : "Apply your edits to this notebook?"} ${describeCellChanges(notebook.cells, cells, ar)}`);
    if (!ok) return;
    try {
      const items = readItems();
      const item = applyCellsToLocalNotebook(items, id, cells);
      writeItems(items);
      notebook.cells = item.notebook.content.cells;
      getHandle()?.markPublished?.();
      syncUndo();
      showNotification(ar ? "تم الحفظ" : "Saved", ar ? "تم تطبيق التعديلات على الدفتر." : "Your edits were applied to the notebook.", "success");
    } catch (e) { fail(e); }
  };

  const undo = async () => {
    const ok = await _confirm(ar ? "التراجع عن آخر تطبيق؟ ستُستبدل الخلايا الحالية بالنسخة السابقة." : "Undo the last apply? The cells on screen are replaced by the previous version.");
    if (!ok) return;
    try {
      const items = readItems();
      const item = undoLocalApply(items, id);
      writeItems(items);
      notebook.cells = item.notebook.content.cells;
      getHandle()?.setCells?.(notebook.cells);
      getHandle()?.markPublished?.();
      syncUndo();
    } catch (e) { fail(e); }
  };

  // There is no "published version" of a private notebook: it is simply saved.
  const label = () => {
    const state = root.querySelector("#saveState");
    if (state?.dataset.state === "published") state.textContent = ar ? "محفوظ في محتواي" : "Saved in My Content";
  };
  const syncUndo = () => { const b = root.querySelector("[data-nb-undo-apply]"); if (b) b.hidden = !hasUndo(); };

  addMenuItem(root, "data-nb-apply-local", ar ? "تطبيق التعديلات" : "Apply edits", apply, (btn) => {
    btn.disabled = !isEdited();
    btn.title = btn.disabled ? (ar ? "لا توجد تعديلات لتطبيقها" : "No changes to apply") : "";
  });
  addMenuItem(root, "data-nb-undo-apply", ar ? "التراجع عن آخر تطبيق" : "Undo last apply", undo, (btn) => { btn.hidden = !hasUndo(); });
  root.addEventListener("mlweb:savestate", label);
  label();
}

/** "Local edits" badge → apply popover, dot on the menu button, Ctrl/⌘+S. */
export function addSaveStateShortcuts({ root, lang }) {
  const ar = lang === "ar";
  let pop = null;
  const applyButton = () => root.querySelector(APPLY_SELECTOR);
  const close = () => { pop?.remove(); pop = null; };
  const actionable = () => {
    const state = root.querySelector("#saveState");
    return state?.dataset.state === "local" && applyButton() ? state : null;
  };

  const sync = () => {
    const state = actionable();
    root.querySelector(".toolbar-menu")?.classList.toggle("nb-unapplied", !!state);
    const badge = root.querySelector("#saveState");
    badge?.classList.toggle("nb-clickable", !!state);
    if (state) { badge.tabIndex = 0; badge.setAttribute("aria-haspopup", "true"); }
    else { badge?.removeAttribute("tabindex"); badge?.removeAttribute("aria-haspopup"); close(); }
  };

  const open = (state) => {
    if (pop) return close();
    const target = applyButton();
    pop = document.createElement("div");
    pop.className = "nb-state-pop";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = target.textContent;
    btn.addEventListener("click", () => { close(); applyButton()?.click(); });
    pop.append(btn);
    root.append(pop);
    const r = state.getBoundingClientRect();
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
    btn.focus();
  };

  root.addEventListener("click", (e) => {
    const state = actionable();
    if (state && e.target === state) open(state);
  });
  root.addEventListener("keydown", (e) => {
    const state = actionable();
    if (state && e.target === state && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(state); }
  });
  document.addEventListener("pointerdown", (e) => { if (pop && !pop.contains(e.target) && e.target !== root.querySelector("#saveState")) close(); }, true);
  window.addEventListener("scroll", close, true);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return close();
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s" || !applyButton()) return;
    e.preventDefault();
    if (!applyButton().disabled) applyButton().click();
  });

  root.addEventListener("mlweb:savestate", sync);
  // The admin's apply button can appear after the first save state (sign-in, menu rebuild).
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(); });
  }).observe(root, { childList: true, subtree: true });
  sync();
}

/** Title / description / source dialog. `save(values)` throws to show an error and keep it open. */
export function openDetailsDialog({ lang, values, save }) {
  const ar = lang === "ar";
  const dialog = document.createElement("dialog");
  dialog.className = "nb-details-dialog";
  dialog.dir = ar ? "rtl" : "ltr";
  dialog.innerHTML = `
    <form method="dialog">
      <h3>${ar ? "تعديل معلومات الدفتر" : "Edit notebook details"}</h3>
      <label>${ar ? "العنوان" : "Title"}<input name="title" required maxlength="200" dir="auto"></label>
      <label>${ar ? "الوصف" : "Description"}<textarea name="description" rows="3" maxlength="2000" dir="auto"></textarea></label>
      <label>${ar ? "رابط المصدر" : "Source link"}<input name="source" type="url" dir="ltr" placeholder="https://"></label>
      <p class="nb-details-error" role="alert"></p>
      <div><button type="button" data-cancel>${ar ? "إلغاء" : "Cancel"}</button><button type="submit">${ar ? "حفظ" : "Save"}</button></div>
    </form>`;
  const form = dialog.querySelector("form");
  for (const [k, v] of Object.entries(values)) form.elements[k].value = v || "";
  dialog.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const next = Object.fromEntries(["title", "description", "source"].map((k) => [k, form.elements[k].value.trim()]));
    const error = dialog.querySelector(".nb-details-error");
    const submit = form.querySelector("[type=submit]");
    if (!next.title) { error.textContent = ar ? "العنوان مطلوب." : "A title is required."; return; }
    if (next.source && !/^https?:\/\//i.test(next.source)) { error.textContent = ar ? "المصدر يجب أن يكون رابطاً." : "The source must be a link."; return; }
    submit.disabled = true;
    try { await save(next); dialog.close(); } catch (err) { error.textContent = err.message; submit.disabled = false; }
  });
  (document.querySelector(".mlweb") || document.body).append(dialog); // inside .mlweb for its theme colors
  dialog.showModal();
}

export function addDetailsMenuItem({ root, lang, canShow = () => true, getValues, save }) {
  const ar = lang === "ar";
  addMenuItem(root, "data-nb-details", ar ? "تعديل المعلومات" : "Edit details",
    () => openDetailsDialog({ lang, values: getValues(), save }),
    (btn) => { btn.hidden = !canShow(); });
  const sync = () => { const b = root.querySelector("[data-nb-details]"); if (b) b.hidden = !canShow(); };
  window.addEventListener("admin:session-changed", sync);
  window.addEventListener("storage", sync);
}

/** Title / description / source of a «محتواي» notebook. */
export function saveLocalDetails(id, next, ar) {
  const items = readItems();
  const item = items.find((i) => (i.id || i.meta?.id) === id && i.meta?.type === "notebook");
  if (!item) throw new Error(ar ? "الدفتر لم يعد موجوداً في محتواي." : "This notebook is no longer in My Content.");
  const same = (i) => i !== item && i.meta?.type === "notebook" && (i.meta?.parentId || null) === (item.meta?.parentId || null)
    && (i.meta?.title || "").trim().toLowerCase() === next.title.toLowerCase();
  if (items.some(same)) throw new Error(ar ? "يوجد دفتر بهذا الاسم في نفس المجلد." : "A notebook with this title already exists in this folder.");
  item.meta = { ...item.meta, ...next, updatedAt: new Date().toISOString() };
  writeItems(items);
}
