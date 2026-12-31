// ============================================================================
// public/src/features/home/category-sort-menu.js
// Builds the Windows-style nested "الترتيب" submenu placed inside a course or
// folder's "إدارة" (published) or "تعديل" (/my-content) dropdown submenu.
//   - Fields: الاسم | تاريخ التعديل | تاريخ الإنشاء | النوع
//   - Divider
//   - Directions: تصاعدي | تنازلي
// Active choices display a checkmark.
// ============================================================================

import {
  SORT_FIELDS,
  SORT_DIRECTIONS,
  normalizeSortPreference,
  defaultDirectionForField,
} from "./category-sort.js";
import { updateContainerSort } from "./admin-item-actions.js";
import { SORT_ICON_SVG, CHECK_ICON_SVG } from "./icons.js";
import { escapeHtml } from "./escape-html.js";

function createSortOptionButton({ label, active, onClick }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = active
    ? "exam-action-btn sort-option-btn is-active"
    : "exam-action-btn sort-option-btn";
  btn.setAttribute("role", "menuitemradio");
  btn.setAttribute("aria-checked", active ? "true" : "false");
  btn.innerHTML = `<span class="sort-option-check" aria-hidden="true">${active ? CHECK_ICON_SVG : ""}</span><span>${escapeHtml(label)}</span>`;
  btn.onclick = (e) => {
    e.stopPropagation();
    onClick();
  };
  return btn;
}

/**
 * Generic Windows-style nested "الترتيب" submenu action (`{ element }`)
 * compatible with `createActionGroupSubmenu()`'s `actions` array.
 */
export function createSortSubmenuAction({ sortBy, sortDir, onChange, closeDropdown, reposition }) {
  const current = normalizeSortPreference(sortBy, sortDir);

  const container = document.createElement("div");
  container.className = "submenu-container submenu-container--nested";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "exam-action-btn submenu-trigger";
  trigger.innerHTML = `<span class="submenu-trigger-label">${SORT_ICON_SVG}<span>الترتيب</span></span><svg class="submenu-caret" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`;

  const content = document.createElement("div");
  content.className = "submenu-content submenu-content--actions submenu-content--sort";
  content.setAttribute("role", "menu");

  for (const field of SORT_FIELDS) {
    const active = current.sortBy === field.id;
    content.appendChild(
      createSortOptionButton({
        label: field.label,
        active,
        onClick: () => {
          const nextDir = current.sortDir || defaultDirectionForField(field.id);
          closeDropdown?.();
          void onChange(field.id, nextDir);
        },
      }),
    );
  }

  const divider = document.createElement("div");
  divider.className = "exam-action-divider";
  content.appendChild(divider);

  for (const dir of SORT_DIRECTIONS) {
    const active = current.sortBy !== null && current.sortDir === dir.id;
    content.appendChild(
      createSortOptionButton({
        label: dir.label,
        active,
        onClick: () => {
          const nextField = current.sortBy || "name";
          closeDropdown?.();
          void onChange(nextField, dir.id);
        },
      }),
    );
  }

  container.appendChild(trigger);
  container.appendChild(content);

  function setOpen(open) {
    content.classList.toggle("show", open);
    container.classList.toggle("submenu-open", open);

    if (open) {
      content.style.left = "";
      content.style.right = "";
      content.style.top = "";

      const isStacked =
        window.matchMedia && window.matchMedia("(max-width: 480px)").matches;

      if (!isStacked) {
        const rect = content.getBoundingClientRect();
        const gap = 6;
        if (rect.left < gap) {
          const shift = gap - rect.left;
          content.style.right = `calc(100% + 8px - ${shift}px)`;
        }
        if (rect.bottom > window.innerHeight - gap) {
          const overflow = rect.bottom - (window.innerHeight - gap);
          content.style.top = `${-overflow}px`;
        }
      }
    }

    if (typeof reposition === "function") reposition();
  }

  if (
    window.matchMedia &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  ) {
    container.addEventListener("mouseenter", () => setOpen(true));
    container.addEventListener("mouseleave", () => setOpen(false));
  }

  trigger.onclick = (e) => {
    e.stopPropagation();
    setOpen(!content.classList.contains("show"));
  };
  content.onclick = (e) => e.stopPropagation();
  container.addEventListener("submenu-close", () => setOpen(false));

  return { element: container };
}

/**
 * Published (Supabase-backed) course/folder wrapper around `createSortSubmenuAction`.
 */
export function createContainerSortSubmenuAction(item, closeDropdown, reposition) {
  return createSortSubmenuAction({
    sortBy: item?.sort_by,
    sortDir: item?.sort_dir,
    closeDropdown,
    reposition,
    onChange: (nextSortBy, nextSortDir) => updateContainerSort(item, nextSortBy, nextSortDir),
  });
}
