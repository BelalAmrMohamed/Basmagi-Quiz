// =============================================================================
// public/src/features/home/youtube-study-parts.js
// DOM building blocks of the study window (youtube-study-pane.js): icons, the
// course ribbon, the side tabs, chapters, the description and the notes panel.
// All text from YouTube or the user is set with textContent.
// =============================================================================

import {
  CLOCK_SOURCE, NOTE_MAX_CHARS, clockOf, clockToSeconds, chapterAt, notesFor, addNote, removeNote, notesMarkdown, ribbonWeights,
} from "./youtube-course-model.js";
import { isWatched, progressPercent } from "./youtube-progress.js";
import { readNotes, writeNotes } from "./youtube-study-store.js";

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

const svg = (body, fill = false) => `<svg viewBox="0 0 24 24" aria-hidden="true" ${fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'}>${body}</svg>`;
// Media arrows follow the RTL reading order: "next" points left.
export const ICONS = {
  next: svg('<path d="M14 6l-8 6 8 6V6zM18 5h-2v14h2V5z"/>', true),
  prev: svg('<path d="M10 6l8 6-8 6V6zM6 5h2v14H6V5z"/>', true),
  play: svg('<path d="M8 5v14l11-7z"/>', true),
  check: svg('<path d="M5 13l4 4L19 7"/>'),
  note: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  panel: svg('<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'),
  sync: svg('<path d="M20 11A8 8 0 0 0 6 6L4 8M4 4v4h4M4 13a8 8 0 0 0 14 5l2-2M20 20v-4h-4"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'),
};

/** A button with an icon and a label; the label hides on narrow windows, the name stays. */
export function button(className, icon, label) {
  const b = el("button", className);
  b.type = "button";
  b.innerHTML = icon;
  b.append(el("span", "ytw-label", label));
  b.setAttribute("aria-label", label);
  b.title = label;
  return b;
}

export function setButton(b, label, icon) {
  if (icon) b.querySelector("svg").outerHTML = icon;
  b.querySelector(".ytw-label").textContent = label;
  b.setAttribute("aria-label", label);
  b.title = label;
}

// ── Course ribbon ───────────────────────────────────────────────────────────
/**
 * One segment per lecture, as wide as the lecture is long, filled by how much was watched.
 * For the keyboard it is a single slider; a click jumps to a lecture.
 */
export function createRibbon(onPick) {
  const root = el("div", "ytw-ribbon");
  const track = el("div", "ytw-ribbon-track");
  const tip = el("div", "ytw-ribbon-tip");
  tip.hidden = true;
  tip.dir = "auto";
  root.append(track, tip);
  root.tabIndex = 0;
  root.setAttribute("role", "slider");
  root.setAttribute("aria-label", "موضعك في القائمة");
  root.setAttribute("aria-valuemin", "1");

  let items = [];
  let segments = [];
  let current = 0;

  const indexOf = (target) => {
    const seg = target instanceof Element ? target.closest(".ytw-seg") : null;
    return seg ? segments.indexOf(seg) : -1;
  };
  track.addEventListener("click", (e) => {
    const i = indexOf(e.target);
    if (i >= 0) onPick(i);
  });
  track.addEventListener("pointermove", (e) => {
    const i = indexOf(e.target);
    if (i < 0) return;
    tip.textContent = `${i + 1}. ${items[i].title}`;
    tip.hidden = false;
    const box = root.getBoundingClientRect();
    const x = e.clientX - box.left;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(x, half), Math.max(half, box.width - half))}px`;
  });
  track.addEventListener("pointerleave", () => { tip.hidden = true; });
  root.addEventListener("keydown", (e) => {
    const to = { ArrowLeft: current + 1, ArrowRight: current - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (to >= 0 && to < items.length && to !== current) onPick(to);
  });

  return {
    el: root,
    setItems(next) {
      items = next;
      const weights = ribbonWeights(next);
      segments = next.map((_, i) => {
        const seg = el("span", "ytw-seg");
        seg.style.flexGrow = String(weights[i]);
        return seg;
      });
      track.replaceChildren(...segments);
      track.classList.toggle("is-dense", next.length > 60);
      root.setAttribute("aria-valuemax", String(next.length));
    },
    update(index, progress) {
      current = index;
      segments.forEach((seg, i) => {
        const entry = progress[items[i].videoId];
        seg.style.setProperty("--p", `${isWatched(entry) ? 100 : progressPercent(entry)}%`);
        seg.classList.toggle("is-done", isWatched(entry));
        seg.classList.toggle("is-current", i === index);
      });
      root.setAttribute("aria-valuenow", String(index + 1));
      root.setAttribute("aria-valuetext", `${index + 1} من ${items.length}: ${items[index]?.title || ""}`);
    },
  };
}

// ── Side tabs ───────────────────────────────────────────────────────────────
let tabSeq = 0;
/** tabs: [{id, label, panel}] */
export function createTabs(tabs, onSelect) {
  const root = el("div", "ytw-tabs");
  const bar = el("div", "ytw-tablist");
  bar.setAttribute("role", "tablist");
  const prefix = `ytw-tab-${++tabSeq}`;
  const parts = tabs.map(({ id, label, panel }) => {
    const tab = el("button", "ytw-tab");
    tab.type = "button";
    tab.id = `${prefix}-${id}`;
    tab.setAttribute("role", "tab");
    const count = el("span", "ytw-tab-count");
    count.hidden = true;
    tab.append(el("span", "", label), count);
    panel.classList.add("ytw-panel");
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    tab.addEventListener("click", () => select(id));
    bar.append(tab);
    return { id, tab, panel, count };
  });
  let active = parts[0].id;
  function select(id) {
    active = id;
    for (const p of parts) {
      const on = p.id === id;
      p.tab.setAttribute("aria-selected", String(on));
      p.tab.tabIndex = on ? 0 : -1;
      p.panel.hidden = !on;
    }
    onSelect?.(id);
  }
  bar.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.key === "ArrowLeft" ? 1 : -1; // RTL
    const next = parts[(parts.findIndex((p) => p.id === active) + step + parts.length) % parts.length];
    select(next.id);
    next.tab.focus();
  });
  root.append(bar, ...parts.map((p) => p.panel));
  select(active);
  return {
    el: root,
    select,
    active: () => active,
    setCount(id, n) {
      const part = parts.find((p) => p.id === id);
      if (!part) return;
      part.count.textContent = String(n);
      part.count.hidden = !n;
    },
  };
}

// ── Chapters ────────────────────────────────────────────────────────────────
export function createChapters(seek) {
  const root = el("div", "ytw-chapters");
  root.setAttribute("aria-label", "فصول الفيديو");
  root.setAttribute("role", "group");
  root.hidden = true;
  let chapters = [];
  let chips = [];
  let active = -1;
  return {
    el: root,
    set(next) {
      chapters = next;
      active = -1;
      chips = next.map((c) => {
        const chip = el("button", "ytw-chapter");
        chip.type = "button";
        const label = el("span", "ytw-chapter-label", c.label);
        label.dir = "auto";
        chip.append(el("span", "ytw-time", clockOf(c.t)), label);
        chip.addEventListener("click", () => seek(c.t));
        return chip;
      });
      root.replaceChildren(...chips);
      root.hidden = !next.length;
      root.scrollLeft = 0;
    },
    setTime(t) {
      const next = chapterAt(chapters, t);
      if (next === active) return;
      active = next;
      chips.forEach((c, i) => c.classList.toggle("is-active", i === active));
      const chip = chips[active];
      // Scroll the strip only: scrollIntoView would also scroll the phone layout under the reader.
      if (chip) root.scrollBy({ left: chip.getBoundingClientRect().left - root.getBoundingClientRect().left - 24 });
    },
  };
}

// ── Description ─────────────────────────────────────────────────────────────
const RICH = new RegExp(`(https?:\\/\\/[^\\s<>"']+)|(?<![\\d:])(${CLOCK_SOURCE})(?![\\d:])`, "g");

/** The description as text, with links and clickable timestamps. */
export function renderDescription(text, seek) {
  const box = el("div", "ytw-desc");
  box.dir = "auto";
  const value = String(text || "").trim();
  if (!value) {
    box.textContent = "لا يوجد وصف لهذا الفيديو.";
    return box;
  }
  let last = 0;
  for (const m of value.matchAll(RICH)) {
    box.append(value.slice(last, m.index));
    if (m[1]) {
      const a = el("a", "yt-link", m[1]);
      a.href = m[1];
      a.target = "_blank";
      a.rel = "noopener noreferrer nofollow ugc";
      a.dir = "ltr";
      box.append(a);
    } else {
      const b = el("button", "ytw-time", m[2]);
      b.type = "button";
      b.addEventListener("click", () => seek(clockToSeconds(m[2])));
      box.append(b);
    }
    last = m.index + m[0].length;
  }
  box.append(value.slice(last));
  return box;
}

// ── Notes ───────────────────────────────────────────────────────────────────
/**
 * Notes tied to the second of the video they were written at, kept on this device.
 * @param {{video: () => {videoId,title}, time: () => number, seek: (t:number) => void,
 *   allVideos: () => object[], heading: () => string, onCount: (n:number) => void}} api
 */
export function createNotesPanel({ video, time, seek, allVideos, heading, onCount }) {
  const root = el("div", "ytw-notes");
  const composer = el("form", "ytw-note-form");
  const input = el("textarea", "ytw-note-input");
  input.rows = 2;
  input.maxLength = NOTE_MAX_CHARS;
  input.placeholder = "ما الذي تريد تذكّره من هذه اللحظة؟";
  input.setAttribute("aria-label", "ملاحظة جديدة");
  input.dir = "auto";
  const save = el("button", "ytw-btn-solid");
  save.type = "submit";
  const status = el("p", "ytw-hint");
  status.setAttribute("role", "status");
  composer.append(input, save);

  const list = el("ul", "ytw-note-list");
  const copy = button("ytw-chipbtn ytw-copy", ICONS.copy, "نسخ الملاحظات");
  root.append(composer, status, list, copy);

  // The moment is taken when typing starts, so a slow note still points at what caused it.
  let pinned = null;
  const paintSave = () => { save.textContent = `حفظ عند ${clockOf(pinned ?? time())}`; };

  function render() {
    const store = readNotes();
    const current = video();
    const mine = notesFor(store, current?.videoId);
    list.replaceChildren(...mine.map((note) => {
      const li = el("li", "ytw-note");
      const at = el("button", "ytw-time", clockOf(note.t));
      at.type = "button";
      at.title = "اذهب إلى هذه اللحظة";
      at.addEventListener("click", () => seek(note.t));
      const body = el("p", "ytw-note-text", note.text);
      body.dir = "auto";
      const del = el("button", "ytw-iconbtn");
      del.type = "button";
      del.innerHTML = ICONS.trash;
      del.setAttribute("aria-label", "حذف الملاحظة");
      del.addEventListener("click", () => {
        writeNotes(removeNote(readNotes(), current.videoId, note.id));
        render();
        input.focus({ preventScroll: true });
      });
      li.append(at, body, del);
      return li;
    }));
    if (!mine.length) list.append(el("li", "ytw-empty", "اكتب ملاحظة وسنربطها باللحظة الحالية من الفيديو، لتعود إليها بضغطة وقت المراجعة."));
    copy.hidden = !allVideos().some((v) => notesFor(store, v.videoId).length);
    onCount(mine.length);
  }

  input.addEventListener("input", () => {
    if (!input.value.trim()) pinned = null;
    else if (pinned === null) pinned = time();
    status.textContent = "";
    paintSave();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      composer.requestSubmit();
    }
  });
  composer.addEventListener("submit", (e) => {
    e.preventDefault();
    const current = video();
    const before = readNotes();
    const after = addNote(before, current?.videoId, { t: pinned ?? time(), text: input.value });
    if (after === before) {
      status.textContent = input.value.trim() ? "بلغت الحد الأقصى لملاحظات هذا الفيديو." : "اكتب الملاحظة أولاً.";
      return;
    }
    if (!writeNotes(after)) {
      status.textContent = "تعذّر الحفظ: مساحة التخزين ممتلئة أو محجوبة.";
      return;
    }
    input.value = "";
    pinned = null;
    paintSave();
    render();
  });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(notesMarkdown(heading(), allVideos(), readNotes()));
      status.textContent = "تم نسخ الملاحظات مع روابط توقيتها.";
    } catch {
      status.textContent = "تعذّر النسخ من هذا المتصفح.";
    }
  });

  return {
    el: root,
    refresh() {
      input.value = "";
      pinned = null;
      status.textContent = "";
      paintSave();
      render();
    },
    tick: () => { if (pinned === null) paintSave(); },
    focus: () => input.focus({ preventScroll: true }),
  };
}
