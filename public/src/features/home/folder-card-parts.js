// =============================================================================
// public/src/features/home/folder-card-parts.js
// DOM pieces of the glass folder card (see folder-card.css): the pocket with its files, the frosted
// front panel, the count chips. What they show comes from folder-card-model.js; item-card.js assembles.
// =============================================================================

const svg = (inner) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/** One glyph per kind of content: exam, lesson, notebook, YouTube, subfolder. */
export const KIND_ICON_SVG = {
  quiz: svg('<rect x="5" y="4" width="14" height="17" rx="2.5"/><path d="M9 4.5h6M9 12.5l2 2 4-4.5"/>'),
  lesson: svg('<path d="M12 6.5C10 5 7 4.6 4 5v13c3-.4 6 0 8 1.5 2-1.5 5-1.9 8-1.5V5c-3-.4-6 0-8 1.5zM12 6.5v13"/>'),
  notebook: svg('<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>'),
  youtube: svg('<rect x="3" y="5.5" width="18" height="13" rx="3.5"/><path d="M10.5 9.5v5l4-2.5z" fill="currentColor"/>'),
  folder: svg('<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'),
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** The recess behind the files — drawn even when there are none (an empty folder shows an empty pocket). */
export function createPocket() {
  const pocket = el("span", "fc-pocket");
  pocket.setAttribute("aria-hidden", "true");
  return pocket;
}

/** The files peeking from the pocket. `kinds` is front-most first; they are appended back-most first so they stack right. */
export function createFiles(kinds) {
  const files = el("div", "fc-files");
  files.setAttribute("aria-hidden", "true");
  kinds.map((kind, depth) => ({ kind, depth })).reverse().forEach(({ kind, depth }) => {
    const file = el("span", "fc-file");
    file.dataset.kind = kind;
    file.dataset.depth = String(depth);
    file.append(el("span", "fc-file-line"));
    const ico = el("span", "fc-file-ico");
    ico.innerHTML = KIND_ICON_SVG[kind] || "";
    file.append(ico);
    files.append(file);
  });
  return files;
}

/** Compact count chips (icon + number). The full wording lives in the card's aria-label. */
export function createChips(chips) {
  const row = el("div", "fc-chips");
  row.setAttribute("aria-hidden", "true");
  for (const c of chips) {
    const chip = el("span", "fc-chip");
    chip.dataset.kind = c.kind;
    chip.innerHTML = KIND_ICON_SVG[c.kind] || "";
    chip.append(el("b", null, c.text));
    row.append(chip);
  }
  return row;
}

/** The front glass: backdrop blur + tint (CSS), a rim that follows its shape, and the slot for the label. */
export function createFront() {
  const front = el("div", "fc-front");
  const rim = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  rim.setAttribute("class", "fc-rim");
  rim.setAttribute("viewBox", "0 0 340 158");
  rim.setAttribute("preserveAspectRatio", "none");
  rim.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M0 20A20 20 0 0 1 20 0L118 0C144 0 146 28 172 28L320 28A20 20 0 0 1 340 48L340 138A20 20 0 0 1 320 158L20 158A20 20 0 0 1 0 138Z");
  rim.append(path);
  const content = el("div", "fc-content");
  front.append(rim, content);
  return { front, content };
}
