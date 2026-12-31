// =============================================================================
// public/src/components/side-menu/account-switcher-ui.js
// Multi-account switcher UI. The logic lives in shared/accountSwitcher.js.
//
// Layout (so many accounts never crowd a menu):
//   * In the profile dropdown (desktop) and the side-menu list (phones) the
//     switcher is ONE compact row: an avatar stack, "تبديل الحساب" and a count.
//     With no other account stored it is just "إضافة حساب آخر".
//   * The row opens a sheet: a popover next to the dropdown on desktop, a bottom
//     sheet on phones. The sheet has a scrollable list (search from 6 accounts),
//     the current account marked, and per-account "forget" and "add account".
// Everything is built with textContent (emails are user data). Styles: .bq-acct-*
// in side-menu.css, theme tokens only.
// =============================================================================

import { listAccounts, removeAccount } from "../../shared/adminAccounts.js";
import { switchAccount, finishSwitch, refreshAccountProfiles } from "../../shared/accountSwitcher.js";
import { showNotification } from "../notifications/notifications.js";

const SEARCH_FROM = 6; // show the search box from this many accounts
const STACK_MAX = 3;

const ICON = {
  add: '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/></svg>',
  chevron: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
  check: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  back: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
  close: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
};

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const initial = (a) => (a.displayName || a.email).trim().charAt(0).toUpperCase() || "?";
const roleLabel = (a) => (a.isOwner ? "مطوّر" : "مشرف");
const nameOf = (a) => a.displayName || a.email.split("@")[0];

/** The account's real profile picture when we have one, otherwise its initial. */
function avatar(account, size = "sm") {
  const node = el("span", `bq-acct-avatar bq-acct-avatar--${size}`);
  node.setAttribute("aria-hidden", "true");
  const showInitial = () => {
    node.replaceChildren();
    node.textContent = initial(account);
  };
  if (account.avatarUrl) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", showInitial, { once: true });
    img.src = account.avatarUrl;
    node.append(img);
  } else {
    showInitial();
  }
  return node;
}

function avatarStack(accounts) {
  const stack = el("span", "bq-acct-stack");
  stack.setAttribute("aria-hidden", "true");
  accounts.slice(0, STACK_MAX).forEach((a) => stack.append(avatar(a)));
  if (accounts.length > STACK_MAX) stack.append(el("span", "bq-acct-avatar bq-acct-avatar--sm bq-acct-more", `+${accounts.length - STACK_MAX}`));
  return stack;
}

/**
 * Draws the compact switcher row into `container` (hidden when nobody is signed in).
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {"dropdown"|"mobile"} options.variant
 * @param {boolean} options.signedIn
 * @param {() => void} options.onAdd - opens the sign-in dialog
 * @param {() => void} [options.onOpenSheet] - e.g. close the menu the row lives in
 * @param {() => void} [options.onBeforeSwitch]
 * @param {() => DOMRect|null} [options.getAnchorRect] - desktop: where the popover sits
 */
export function renderAccountSwitcher(container, options) {
  if (!container) return;
  const { variant, signedIn, onAdd } = options;
  container.replaceChildren();
  container.hidden = !signedIn;
  if (!signedIn) return;

  const accounts = listAccounts();
  const row = el("button", variant === "mobile" ? "menu-item mobile-only-menu-item bq-acct-trigger" : "side-menu-profile-dropdown-item bq-acct-trigger");
  row.type = "button";
  if (variant === "dropdown") row.setAttribute("role", "menuitem");

  if (accounts.length <= 1) {
    row.insertAdjacentHTML("afterbegin", ICON.add);
    row.append(el("span", variant === "mobile" ? "bq-acct-label menu-label" : "bq-acct-label", "إضافة حساب آخر"));
    row.addEventListener("click", () => onAdd());
  } else {
    row.append(avatarStack(accounts), el("span", variant === "mobile" ? "bq-acct-label menu-label" : "bq-acct-label", "تبديل الحساب"), el("span", "bq-acct-count", String(accounts.length)));
    row.insertAdjacentHTML("beforeend", ICON.chevron);
    row.setAttribute("aria-haspopup", "dialog");
    row.addEventListener("click", () => {
      const rect = options.getAnchorRect?.() || null;
      options.onOpenSheet?.();
      openAccountSheet(options, rect, () => renderAccountSwitcher(container, options));
    });
  }
  container.append(row);

  // Pictures/names arrive after the first paint; redraw once when they do.
  if (!container._bqProfilesRequested) {
    container._bqProfilesRequested = true;
    refreshAccountProfiles().then((changed) => {
      container._bqProfilesRequested = false;
      if (changed) renderAccountSwitcher(container, options);
    });
  }
}

function openAccountSheet(options, anchorRect, rerender) {
  document.querySelector(".bq-acct-sheet")?.remove();
  const { variant, onAdd, onBeforeSwitch } = options;
  const isMobile = variant === "mobile";

  const dialog = el("dialog", `bq-acct-sheet bq-acct-sheet--${isMobile ? "mobile" : "dropdown"}`);
  dialog.setAttribute("aria-label", "الحسابات على هذا المتصفح");
  const card = el("div", "bq-acct-card");

  // Header: title + how many accounts + back to profile dropdown
  const head = el("div", "bq-acct-head");
  const titles = el("div", "bq-acct-titles");
  const title = el("span", "bq-acct-title", "الحسابات");
  const subtitle = el("span", "bq-acct-subtitle");
  titles.append(title, subtitle);
  const backBtn = el("button", "bq-acct-back");
  backBtn.type = "button";
  if (typeof options.onBack === "function") {
    backBtn.setAttribute("aria-label", "رجوع إلى قائمة الحساب");
    backBtn.title = "رجوع";
    backBtn.innerHTML = ICON.back;
    backBtn.addEventListener("click", () => {
      dialog.close();
      options.onBack();
    });
  } else {
    backBtn.setAttribute("aria-label", "إغلاق");
    backBtn.innerHTML = ICON.close;
    backBtn.addEventListener("click", () => dialog.close());
  }
  head.append(titles, backBtn);
  card.append(head);

  // Current account: a hero block, never a button
  const hero = el("div", "bq-acct-hero");
  card.append(hero);

  let search = null;
  const sectionLabel = el("div", "bq-acct-section");
  const list = el("ul", "bq-acct-list");

  const foot = el("div", "bq-acct-foot");
  const addBtn = el("button", "bq-acct-add");
  addBtn.type = "button";
  addBtn.insertAdjacentHTML("afterbegin", ICON.add);
  addBtn.append(el("span", "", "إضافة حساب آخر"));
  addBtn.addEventListener("click", () => {
    dialog.close();
    onAdd();
  });
  foot.append(addBtn);

  function drawHero(current) {
    hero.replaceChildren();
    hero.hidden = !current;
    if (!current) return;
    const text = el("div", "bq-acct-hero-text");
    const nameRow = el("div", "bq-acct-hero-name");
    nameRow.append(el("span", "bq-acct-name", nameOf(current)), el("span", `bq-acct-chip${current.isOwner ? " is-owner" : ""}`, roleLabel(current)));
    text.append(nameRow, el("span", "bq-acct-email", current.email), el("span", "bq-acct-live", "الحساب الحالي"));
    hero.append(avatar(current, "lg"), text);
  }

  function drawList() {
    const accounts = listAccounts();
    const current = accounts.find((a) => a.active) || null;
    const others = accounts.filter((a) => !a.active);
    subtitle.textContent = `${accounts.length} على هذا المتصفح`;
    drawHero(current);

    if (!search && others.length >= SEARCH_FROM - 1) {
      search = el("input", "bq-acct-search");
      search.type = "search";
      search.placeholder = "ابحث بالاسم أو البريد";
      search.setAttribute("aria-label", "بحث في الحسابات");
      search.addEventListener("input", drawList);
      sectionLabel.before(search);
    }
    const q = (search?.value || "").trim().toLowerCase();
    const shown = others.filter((a) => !q || a.email.toLowerCase().includes(q) || nameOf(a).toLowerCase().includes(q));

    sectionLabel.hidden = !others.length;
    sectionLabel.textContent = "التبديل إلى";
    list.hidden = !others.length;
    list.replaceChildren();
    if (others.length && !shown.length) list.append(el("li", "bq-acct-empty", "لا توجد نتائج"));

    for (const account of shown) {
      const item = el("li", "bq-acct-item");
      const main = el("button", "bq-acct-row");
      main.type = "button";
      const text = el("span", "bq-acct-text");
      const nameRow = el("span", "bq-acct-name-row");
      nameRow.append(el("span", "bq-acct-name", nameOf(account)), el("span", `bq-acct-chip${account.isOwner ? " is-owner" : ""}`, roleLabel(account)));
      const meta = el("span", "bq-acct-email", account.email);
      text.append(nameRow, meta);
      main.append(avatar(account, "md"), text);
      main.addEventListener("click", async () => {
        main.disabled = true;
        meta.textContent = "جارٍ التحقق من الحساب…";
        meta.classList.add("is-busy");
        onBeforeSwitch?.();
        const result = await switchAccount(account.email);
        if (result.ok) {
          finishSwitch(result.isOwner);
          return;
        }
        showNotification("تعذّر التبديل", result.message, "error", 6);
        drawList();
      });
      const forget = el("button", "bq-acct-remove");
      forget.type = "button";
      forget.title = "إزالة من هذا المتصفح";
      forget.setAttribute("aria-label", `إزالة ${account.email} من هذا المتصفح`);
      forget.innerHTML = ICON.close;
      forget.addEventListener("click", () => {
        removeAccount(account.email);
        if (listAccounts().length <= 1) dialog.close();
        else drawList();
        rerender();
      });
      item.append(main, forget);
      list.append(item);
    }
  }

  card.append(sectionLabel, list, foot);
  drawList();
  refreshAccountProfiles().then((changed) => changed && dialog.isConnected && drawList());

  // Arrow keys move between rows.
  dialog.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...dialog.querySelectorAll(".bq-acct-row:not(:disabled)")];
    if (!rows.length) return;
    e.preventDefault();
    const i = rows.indexOf(document.activeElement);
    const next = e.key === "ArrowDown" ? rows[(i + 1) % rows.length] : rows[(i - 1 + rows.length) % rows.length];
    next.focus();
  });
  // A click on the backdrop (the dialog element itself) closes it.
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove());

  dialog.append(card);
  document.body.append(dialog);
  dialog.showModal();

  if (!isMobile && anchorRect) {
    // Opens to the left of the sidebar, level with the profile button, kept on screen.
    dialog.style.right = `${Math.max(8, window.innerWidth - anchorRect.left + 10)}px`;
    dialog.style.left = "auto";
    const top = Math.min(anchorRect.top, window.innerHeight - dialog.offsetHeight - 8);
    dialog.style.top = `${Math.max(8, top)}px`;
  }
  (search || dialog.querySelector(".bq-acct-row:not(:disabled)") || addBtn).focus({ preventScroll: true });
}
