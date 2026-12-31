// =============================================================================
// public/src/features/home/admin-bulk-move.js
// Admin toolbar of a course / folder view (published content):
//   selection mode (started from an item's «إدارة» ▸ «تحديد») + bulk bar (count · نقل · حذف · تحديد الكل · إلغاء التحديد · إنهاء التحديد)
//   refreshYoutubeMetadata(): manual refresh, used per item from the «إدارة» menu
// Both are admin-only UX; the server (move-items / refresh-youtube-metadata) is the real gate.
// =============================================================================

import { isAdminAuthenticated } from "../../shared/adminAuth.js";
import { showNotification } from "../../components/notifications/notifications.js";
import {
  canManageItem, postAdminAction, refreshSharedArea, resolveItemType, resolveItemId, openSharedBulkMoveDialog, deleteSharedItems,
} from "./admin-item-actions.js";
import { setSelectHandler } from "./admin-select-bridge.js";
import {
  BULK_MOVE_MAX, REFRESH_POST_MAX, chunk, summarizeRefresh, collectFreshYoutube,
} from "./admin-bulk-model.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function getYoutubeJson(query) {
  // `r` busts the CDN copy (the endpoint is s-maxage cached): a refresh must see YouTube's current answer.
  const qs = new URLSearchParams({ ...query, r: String(Date.now()) });
  const res = await fetch(`/api/youtube?${qs}`, { headers: { Accept: "application/json" } });
  let body = null;
  try { body = await res.json(); } catch { /* keep null */ }
  return { ok: res.ok, status: res.status, body };
}

/** Runs the manual refresh for published YouTube items. Resolves with the combined counts. */
export async function refreshYoutubeMetadata(items, onProgress) {
  const rows = items.map((i) => ({ id: i.id, kind: i.kind, youtubeId: i.youtubeId, playlistId: i.playlistId }));
  const counts = { updated: 0, unavailable: 0, restored: 0, stillUnavailable: 0, failed: 0, added: 0 };
  for (const group of chunk(rows, REFRESH_POST_MAX)) {
    const base = counts.updated + counts.unavailable + counts.restored + counts.stillUnavailable + counts.failed;
    const { items: fresh, failed } = await collectFreshYoutube(group, getYoutubeJson, {
      onProgress: (done) => onProgress?.(base + done, rows.length),
    });
    counts.failed += failed.length;
    if (!fresh.length) continue;
    const res = await postAdminAction("refresh-youtube-metadata", { items: fresh });
    if (!res) { counts.failed += fresh.length; continue; }
    for (const k of ["updated", "unavailable", "restored", "stillUnavailable", "failed", "added"]) counts[k] += Number(res[k]) || 0;
  }
  return counts;
}

/**
 * @param {Array<{card: HTMLElement, item: object}>} entries every card of the view with its item
 * @param {HTMLElement} container the grid that holds the cards (gets .admin-select-mode)
 * @returns {{toolbar: HTMLElement, bar: HTMLElement}|null} null for visitors / nothing manageable
 */
export function createAdminCategoryToolbar(entries, container) {
  if (!isAdminAuthenticated()) return null;
  const manageable = entries.filter((e) => resolveItemType(e.item) && resolveItemId(e.item) && canManageItem(e.item));
  if (!manageable.length) return null;

  const selected = new Map(); // item id -> entry
  const idOf = (e) => `${resolveItemType(e.item)}:${resolveItemId(e.item)}`;

  const toolbar = el("div", "admin-category-toolbar");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "أدوات المشرف");
  // The toolbar itself is empty now: «تحديد» and «تحديث بيانات يوتيوب» live in each item's «إدارة» menu.
  toolbar.hidden = true;

  // ── Bulk bar (sticky at the bottom of the grid; removed with the grid on re-render) ──
  const bar = el("div", "admin-bulk-bar");
  bar.hidden = true;
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "إجراءات التحديد");
  const count = el("span", "admin-bulk-count");
  count.setAttribute("aria-live", "polite");
  const moveBtn = el("button", "admin-tool-btn admin-tool-btn--primary", "نقل");
  const allBtn = el("button", "admin-tool-btn", "تحديد الكل");
  const deleteBtn = el("button", "admin-tool-btn admin-tool-btn--danger", "حذف");
  const clearBtn = el("button", "admin-tool-btn", "إلغاء التحديد");
  const doneBtn = el("button", "admin-tool-btn", "إنهاء التحديد");
  for (const b of [moveBtn, deleteBtn, allBtn, clearBtn, doneBtn]) b.type = "button";
  bar.append(count, moveBtn, deleteBtn, allBtn, clearBtn, doneBtn);

  const checkboxes = new Map();
  const sync = () => {
    count.textContent = `${selected.size} محدد`;
    moveBtn.disabled = selected.size === 0;
    deleteBtn.disabled = selected.size === 0;
    clearBtn.disabled = selected.size === 0;
    allBtn.disabled = selected.size >= BULK_MOVE_MAX || manageable.every((e) => selected.has(idOf(e)));
    for (const [key, box] of checkboxes) {
      box.checked = selected.has(key);
      box.closest(".item-card")?.classList.toggle("is-selected", box.checked);
    }
  };
  const toggle = (entry) => {
    const key = idOf(entry);
    if (selected.has(key)) selected.delete(key);
    else if (selected.size >= BULK_MOVE_MAX) showNotification("الحد الأقصى", `يمكن تحديد ${BULK_MOVE_MAX} عنصراً كحد أقصى في المرة الواحدة.`, "warning");
    else selected.set(key, entry);
    sync();
  };

  for (const entry of manageable) {
    const key = idOf(entry);
    const box = el("input", "admin-select-checkbox");
    box.type = "checkbox";
    box.setAttribute("aria-label", `تحديد ${entry.item.title || entry.item.name || "العنصر"}`);
    box.addEventListener("click", (e) => { e.stopPropagation(); toggle(entry); });
    checkboxes.set(key, box);
    entry.card.append(box);
    // Capture phase: in selection mode a click selects instead of opening the card.
    entry.card.addEventListener("click", (e) => {
      if (!container.classList.contains("admin-select-mode") || e.target === box) return;
      e.preventDefault(); e.stopImmediatePropagation();
      toggle(entry);
    }, true);
    entry.card.addEventListener("keydown", (e) => {
      if (!container.classList.contains("admin-select-mode") || e.target !== entry.card || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault(); e.stopImmediatePropagation();
      toggle(entry);
    }, true);
  }

  const setMode = (on) => {
    container.classList.toggle("admin-select-mode", on);
    bar.hidden = !on;
    if (!on) selected.clear();
    sync();
  };
  doneBtn.addEventListener("click", () => setMode(false));
  deleteBtn.addEventListener("click", () => {
    if (!selected.size) return;
    void deleteSharedItems([...selected.values()].map((e) => e.item), { onDone: () => setMode(false) });
  });
  // «تحديد» in an item's «إدارة» menu: enter selection mode with that item selected.
  setSelectHandler((item) => {
    const key = `${resolveItemType(item)}:${resolveItemId(item)}`;
    const entry = manageable.find((e) => idOf(e) === key);
    setMode(true);
    if (entry && !selected.has(key)) toggle(entry);
  }, () => container.isConnected);
  allBtn.addEventListener("click", () => {
    for (const e of manageable) { if (selected.size >= BULK_MOVE_MAX) break; selected.set(idOf(e), e); }
    if (manageable.length > BULK_MOVE_MAX) showNotification("الحد الأقصى", `تم تحديد أول ${BULK_MOVE_MAX} عنصراً فقط.`, "info");
    sync();
  });
  clearBtn.addEventListener("click", () => { selected.clear(); sync(); });
  moveBtn.addEventListener("click", () => {
    if (!selected.size) return;
    void openSharedBulkMoveDialog([...selected.values()].map((e) => e.item), { onDone: () => setMode(false) });
  });
  sync();
  return { toolbar, bar };
}
