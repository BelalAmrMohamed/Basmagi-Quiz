// apple.com-style top bar for the doc pages: every page, with its sections in a fly-out.
// Its stylesheet (docs-topbar.css) is linked in each page's <head> so the bar never flashes unstyled.
// Phones: a menu button opens a full-screen list whose rows expand to the sections.
import { DOCS_LINKS, DOCS_SECTIONS } from "./docs-nav.js";

const CHEVRON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;

export function mountDocsTopbar() {
  const host = document.querySelector("main");
  if (!host || document.querySelector(".docs-bar")) return;

  const here = window.location.pathname.replace(/\.html$/, "");
  const items = DOCS_LINKS.map(({ href, label }, i) => {
    const sections = DOCS_SECTIONS[href] || [];
    const flyout = sections.length
      ? `<button type="button" class="docs-bar__more" aria-expanded="false" aria-controls="docsBarSub${i}" aria-label="أقسام ${label}">${CHEVRON}</button>
         <div class="docs-bar__flyout" id="docsBarSub${i}">${sections.map(([hash, text]) => `<a href="${href}${hash}">${text}</a>`).join("")}</div>`
      : "";
    const current = href === here ? ' aria-current="page"' : "";
    return `<li class="docs-bar__item"><a class="docs-bar__link" href="${href}"${current}>${label}</a>${flyout}</li>`;
  }).join("");

  const bar = document.createElement("nav");
  bar.className = "docs-bar";
  bar.dir = "rtl";
  bar.setAttribute("aria-label", "مستندات المنصة");
  bar.innerHTML = `<button type="button" class="docs-bar__toggle" aria-expanded="false"><span>الأدلة</span>${CHEVRON}</button><ul class="docs-bar__list">${items}</ul>`;
  host.before(bar);

  const toggle = bar.querySelector(".docs-bar__toggle");
  const rows = [...bar.querySelectorAll(".docs-bar__item")];
  const hoverable = () => window.matchMedia("(hover: hover) and (min-width: 901px)").matches;
  let timer = 0;

  function setOpen(row) {
    for (const other of rows) {
      const open = other === row;
      other.classList.toggle("is-open", open);
      other.querySelector(".docs-bar__more")?.setAttribute("aria-expanded", String(open));
    }
  }
  function setMenu(open) {
    bar.classList.toggle("is-menu-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    if (!open) setOpen(null);
  }

  for (const row of rows) {
    const more = row.querySelector(".docs-bar__more");
    more?.addEventListener("click", () => setOpen(row.classList.contains("is-open") ? null : row));
    row.addEventListener("pointerenter", () => {
      if (!hoverable()) return;
      clearTimeout(timer);
      setOpen(more ? row : null);
    });
  }
  bar.addEventListener("pointerleave", () => {
    if (hoverable()) timer = setTimeout(() => setOpen(null), 200);
  });
  toggle.addEventListener("click", () => setMenu(!bar.classList.contains("is-menu-open")));
  bar.addEventListener("click", (e) => e.target.closest("a") && setMenu(false));
  document.addEventListener("click", (e) => !bar.contains(e.target) && setMenu(false));
  document.addEventListener("keydown", (e) => e.key === "Escape" && setMenu(false));
}
