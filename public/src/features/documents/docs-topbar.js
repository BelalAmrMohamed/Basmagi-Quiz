// apple.com-style top bar for the doc pages: every page, with its sections in a fly-out (behaviour only).
// Its stylesheet (docs-topbar.css) is linked in each page's <head> so the bar never flashes unstyled.
// Phones: a menu button opens a full-screen list whose rows expand to the sections.
export function mountDocsTopbar() {
  // the markup is already in the page (scripts/build-docs.mjs, from docsBarHtml() in docs-nav.js)
  const bar = document.querySelector(".docs-bar");
  if (!bar) return;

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
