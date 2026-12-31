// =============================================================================
// rich-input/rich-input.js
// Vanilla-JS port of the 21st.dev "Rich Markdown AI Input Field" (Tiptap):
// formatting toolbar (headings, bold/italic/underline/strike, inline code,
// lists, quote), fenced code blocks with language menu / copy / collapse,
// per-block RTL/LTR, model menu, send / stop.
//
// Tiptap + lowlight are loaded lazily from /assets/vendor/tiptap/tiptap.js
// (built by runtimes/build.mjs, target "tiptap-vendor"), together with the
// optional extra highlight.js grammars in hljs-extra.js (target "hljs-extra":
// MATLAB, PowerShell, Dockerfile, Scala, Dart, Elixir, Haskell, Assembly), so
// pages only pay for them when the AI window is actually opened. Everything in this folder is
// plain, editable source.
//
// Shared component: used by the AI Agent chat and by the essay answer fields of
// the quiz and lesson pages (see essay-field.js). It must not import from any
// one feature — feature-specific data is injected through options.
//
// SOURCE MODE ({ sourceMode: true }) — used by the create-quiz / create-lesson
// authoring fields. The field is a chrome-less, flat text surface (no toolbar,
// no bottom bar, no border of its own: the page's field wrapper draws the box,
// and the page's single global markdown bar formats it). The document is the
// markdown *source*, one paragraph per line, verbatim: no markdown input rules,
// no typography substitutions, nothing is parsed or re-serialised, so `value`
// and `markdown` are both the exact text the author typed (LaTeX, tables,
// ==highlights==, raw media tags… all survive). `host.replaceRange()` does
// undoable range edits for the global bar.
//
// INTEGRATION CONTRACT
//   const rich = createRichInput({ placeholder, getCommands, getMentions, onSubmit });
//   rich.el          -> mount this
//   rich.startSlot   -> .rmci-bar-start  (append the "+" button etc.)
//   rich.endSlot     -> .rmci-bar-end    (append mic / send etc.)
//   rich.textarea    -> a <textarea>-compatible adapter (see below)
//   rich.getMarkdown(), rich.clear(), rich.focus(), rich.setModels({...})
//
// The adapter is the `.rmci-host` element itself, extended with the textarea
// members the chat panel / @-mention / slash menus use: value, selectionStart,
// selectionEnd, setSelectionRange(), focus(), disabled. `value` is the plain
// text (blocks joined by "\n"); assigning to it performs a minimal text diff
// so formatting elsewhere in the draft survives (e.g. picking an @mention).
// Programmatic changes never fire "input" (like a real textarea); user edits
// fire one synthetic "input" event per document change. "keydown" listeners
// are registered in the capture phase so menus can intercept arrows/Enter/Esc
// before ProseMirror sees them.
// =============================================================================
import { icon } from "./icons.js";
import { toMarkdown } from "./markdown-serializer.js";
import { buildExtensions } from "./extensions.js";
import { parseMarkdown } from "./markdown-parser.js";

const VENDOR_URL = globalThis.__RMCI_VENDOR_URL__ || "/assets/vendor/tiptap/tiptap.js"; // override hook: tests
// Sits next to tiptap.js (same folder, so it follows the test override too).
const EXTRA_LANGS_URL = globalThis.__RMCI_EXTRA_LANGS_URL__ || VENDOR_URL.replace(/[^/]*$/, "hljs-extra.js");
const RTL_CHARS = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
let vendorPromise = null;

function loadVendor() {
  if (!vendorPromise) {
    vendorPromise = import(/* @vite-ignore */ VENDOR_URL).catch((err) => {
      vendorPromise = null;
      throw err;
    });
  }
  return vendorPromise;
}

let extraLanguagesPromise = null;

/** Extra highlight.js grammars (name -> grammar). Optional: a failed load only costs highlighting for those languages. */
function loadExtraLanguages() {
  if (!extraLanguagesPromise) {
    extraLanguagesPromise = import(/* @vite-ignore */ EXTRA_LANGS_URL).catch(() => ({}));
  }
  return extraLanguagesPromise;
}

let stylesRequested = false;
/** The component's stylesheet, added once (pages other than the AI window never link it themselves). */
function ensureStyles() {
  if (stylesRequested || typeof document === "undefined") return;
  stylesRequested = true;
  const href = new URL("./rich-input.css", import.meta.url).href;
  const present = [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => /rich-input\.css(\?|$)/.test(l.getAttribute("href") || ""));
  if (present) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const textToHtml = (text) => text.split("\n").map((l) => `<p>${escapeHtml(l)}</p>`).join("");
/** Verbatim doc (one paragraph per line, whitespace and blank lines intact) for source mode. */
const textToDoc = (text) => ({
  type: "doc",
  content: String(text).split("\n").map((l) => (l ? { type: "paragraph", content: [{ type: "text", text: l }] } : { type: "paragraph" })),
});

/** All text blocks of a doc with their start position and length. */
function textBlocks(doc) {
  const out = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      out.push({ start: pos + 1, len: node.content.size, node });
      return false;
    }
    return true;
  });
  return out;
}

function plainTextOf(doc) {
  return textBlocks(doc).map((b) => b.node.textBetween(0, b.node.content.size, "", "\n")).join("\n");
}

function offsetToPos(doc, off) {
  const blocks = textBlocks(doc);
  if (!blocks.length) return 1;
  let base = 0;
  for (const b of blocks) {
    if (off <= base + b.len) return b.start + Math.max(0, off - base);
    base += b.len + 1;
  }
  const last = blocks[blocks.length - 1];
  return last.start + last.len;
}

function posToOffset(doc, pos) {
  let base = 0;
  for (const b of textBlocks(doc)) {
    if (pos <= b.start + b.len) return base + Math.min(b.len, Math.max(0, pos - b.start));
    base += b.len + 1;
  }
  return base > 0 ? base - 1 : 0;
}

/** Opens a fixed-position popup menu next to `trigger`; returns a close fn. */
function openMenu(trigger, build, { align = "start", rtl = false, width } = {}) {
  const menu = document.createElement("div");
  menu.className = "rmci-menu";
  menu.setAttribute("role", "menu");
  menu.dir = rtl ? "rtl" : "ltr";
  if (width) menu.style.width = `${width}px`;
  const close = () => {
    menu.remove();
    trigger.setAttribute("aria-expanded", "false");
    trigger.classList.remove("is-open");
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("mousedown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", close);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("aiw:close-popups", close);
    window.removeEventListener("blur", close);
  };
  const onDown = (e) => {
    const isSub = e.target.closest && e.target.closest(".rmci-submenu");
    if (!menu.contains(e.target) && !trigger.contains(e.target) && !isSub) close();
  };
  const onScroll = (e) => {
    if (menu.contains(e.target) || e.target.closest?.(".rmci-submenu")) return;
    close();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      const sub = document.querySelector(".rmci-submenu");
      if (sub) {
        sub.remove();
        const activeSub = document.querySelector(".rmci-menu-item--submenu.is-active");
        activeSub?.setAttribute("aria-expanded", "false");
        activeSub?.classList.remove("is-active");
        activeSub?.focus();
      } else {
        close();
        trigger.focus();
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const container = document.querySelector(".rmci-submenu") || menu;
      const focusable = Array.from(container.querySelectorAll('button.rmci-menu-item:not(:disabled)'));
      if (!focusable.length) return;
      e.preventDefault();
      const idx = focusable.indexOf(document.activeElement);
      const next = e.key === "ArrowDown"
        ? (idx + 1) % focusable.length
        : (idx <= 0 ? focusable.length - 1 : idx - 1);
      focusable[next].focus();
    }
  };
  build(menu, close);
  document.body.appendChild(menu);

  const r = trigger.getBoundingClientRect();
  const mw = menu.offsetWidth;
  menu.style.position = "fixed";
  let left = align === "end" ? r.right - mw : r.left;
  left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
  menu.style.left = `${left}px`;
  const mh = menu.offsetHeight;
  const above = r.top;
  if (r.bottom + mh + 8 > window.innerHeight && above > mh + 8) menu.style.top = `${r.top - mh - 6}px`;
  else menu.style.top = `${r.bottom + 6}px`;

  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("mousedown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", close);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("aiw:close-popups", close);
  window.addEventListener("blur", close);
  trigger.setAttribute("aria-expanded", "true");
  trigger.classList.add("is-open");
  return close;
}

/** One provider row of the usage flyout: name + "% left" + reset line + ring. */
function usageRow(g, formatReset) {
  const pct = Math.max(0, Math.min(100, Number(g.percentLeft) || 0));
  const row = document.createElement("div");
  row.className = `rmci-usage-row${pct <= 10 ? " is-low" : pct <= 30 ? " is-warn" : ""}`;
  row.setAttribute("role", "group");
  const R = 8, C = 2 * Math.PI * R;
  row.innerHTML =
    '<span class="rmci-usage-text"><span class="rmci-usage-top"><span class="rmci-usage-name"></span><span class="rmci-usage-pct"></span></span><span class="rmci-usage-sub"></span></span>' +
    `<svg class="rmci-usage-ring" width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="${R}" class="rmci-usage-ring-bg"/><circle cx="11" cy="11" r="${R}" class="rmci-usage-ring-fg" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - pct / 100)).toFixed(2)}" transform="rotate(-90 11 11)"/></svg>`;
  row.querySelector(".rmci-usage-name").textContent = g.label;
  row.querySelector(".rmci-usage-pct").textContent = `المتبقي ${pct}%`;
  row.querySelector(".rmci-usage-sub").textContent = g.resetsAt && formatReset ? formatReset(g.resetsAt) : "الحد الأسبوعي";
  return row;
}

function menuItem({ iconHtml = "", label, hint = "", badge = "", caps = [], selected = false, locked = false, leadingCheck = false, onClick }) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = `rmci-menu-item${locked ? " is-locked" : ""}`;
  item.setAttribute("role", "menuitem");

  let leading = "";
  let trailing = "";

  if (locked) {
    leading = `<span class="rmci-menu-lock">${icon("lock", 15)}</span>`;
  } else if (leadingCheck) {
    if (selected) {
      leading = `<span class="rmci-menu-check">${icon("check", 16)}</span>`;
    } else {
      leading = `<span class="rmci-menu-spacer" aria-hidden="true"></span>`;
    }
  } else if (iconHtml) {
    leading = `<span class="rmci-menu-icon">${iconHtml}</span>`;
    if (selected) {
      trailing = `<span class="rmci-menu-check">${icon("check", 16)}</span>`;
    }
  } else if (selected) {
    trailing = `<span class="rmci-menu-check">${icon("check", 16)}</span>`;
  }

  item.innerHTML =
    leading +
    `<span class="rmci-menu-text"><span class="rmci-menu-label"></span>${hint ? '<span class="rmci-menu-hint"></span>' : ""}</span>` +
    trailing;
  item.querySelector(".rmci-menu-label").textContent = label;
  if (badge) {
    const badgeEl = document.createElement("span");
    badgeEl.className = "rmci-menu-badge";
    badgeEl.textContent = badge;
    item.querySelector(".rmci-menu-label").appendChild(badgeEl);
  }
  if (hint) item.querySelector(".rmci-menu-hint").textContent = hint;
  if (Array.isArray(caps) && caps.length) {
    const capsWrap = document.createElement("span");
    capsWrap.className = "rmci-menu-caps";
    caps.forEach((cap) => {
      const chip = document.createElement("span");
      chip.className = "rmci-menu-cap";
      chip.textContent = cap;
      capsWrap.appendChild(chip);
    });
    item.querySelector(".rmci-menu-text").appendChild(capsWrap);
  }
  item.addEventListener("mousedown", (e) => e.preventDefault());
  item.addEventListener("click", onClick);
  return item;
}

/**
 * @param {object} [options]
 * @param {string} [options.placeholder]
 * @param {"auto"|"ltr"|"rtl"} [options.direction]
 * @param {number} [options.maxHeight] px before the editor scrolls
 * @param {string} [options.hint] small line under the field ("" hides it)
 * @param {() => Array} [options.getCommands] slash commands to highlight
 * @param {() => Array} [options.getMentions] @mention tokens to highlight
 * @param {() => boolean} [options.onSubmit] Ctrl/Cmd+Enter
 * @param {(markdown: string) => void} [options.onChange]
 * @param {string} [options.initialMarkdown] saved markdown to load (formatting restored)
 * @param {boolean} [options.hideControlsWhenDisabled] hide toolbar + bottom bar while
 *   disabled, leaving a read-only rendering of the content (locked essay answers)
 */
export function createRichInput(options = {}) {
  const opts = {
    placeholder: "",
    direction: "auto",
    maxHeight: 320,
    hint: "",
    initialMarkdown: "",
    hideControlsWhenDisabled: false,
    sourceMode: false,
    ...options,
  };
  const source = !!opts.sourceMode;
  ensureStyles();
  const rtlPlaceholder = opts.direction === "rtl" || (opts.direction === "auto" && RTL_CHARS.test(opts.placeholder));

  // ── DOM shell ────────────────────────────────────────────────────────────
  const root = document.createElement("div");
  root.className = `rmci-root${rtlPlaceholder ? " rmci-ph-rtl" : ""}${opts.hideControlsWhenDisabled ? " rmci-root--lockable" : ""}${source ? " rmci-root--source" : ""}`;

  const shell = document.createElement("div");
  shell.className = "rmci-editor";

  const toolbarSlot = document.createElement("div");
  toolbarSlot.className = "rmci-toolbar-slot";
  toolbarSlot.hidden = true;

  const scroller = document.createElement("div");
  scroller.className = "rmci-scroll";
  scroller.style.maxHeight = `${opts.maxHeight}px`;

  const host = document.createElement("div");
  host.className = "rmci-host";
  scroller.appendChild(host);

  const bar = document.createElement("div");
  bar.className = "rmci-bar";
  const startSlot = document.createElement("div");
  startSlot.className = "rmci-bar-start";
  const endSlot = document.createElement("div");
  endSlot.className = "rmci-bar-end";

  const formatBtn = document.createElement("button");
  formatBtn.type = "button";
  formatBtn.className = "rmci-icon-btn";
  formatBtn.title = "إظهار التنسيق";
  formatBtn.setAttribute("aria-label", "إظهار التنسيق");
  formatBtn.setAttribute("aria-pressed", "false");
  formatBtn.innerHTML = icon("type", 16);
  formatBtn.addEventListener("mousedown", (e) => e.preventDefault());
  startSlot.appendChild(formatBtn);

  const modelSlot = document.createElement("div");
  modelSlot.className = "rmci-model-slot";
  endSlot.appendChild(modelSlot);

  bar.append(startSlot, endSlot);
  // Source mode is just the text surface: no toolbar slot, no bottom bar.
  if (source) shell.append(scroller);
  else shell.append(toolbarSlot, scroller, bar);
  root.appendChild(shell);

  if (opts.hint) {
    const hint = document.createElement("p");
    hint.className = "rmci-hint";
    hint.textContent = opts.hint;
    root.appendChild(hint);
  }

  // Only the padding area focuses the editor; never steal focus from controls.
  scroller.addEventListener("mousedown", (e) => {
    if (e.target === scroller || (source && e.target === host)) {
      e.preventDefault();
      focus("end");
    }
  });

  // ── State ────────────────────────────────────────────────────────────────
  let editor = null;
  let silent = 0;
  let pendingValue = "";
  let pendingMarkdown = null; // markdown waiting for the editor to boot
  let disabled = false;
  let wantFocus = null;
  let destroyed = false;
  let toolbarEl = null;
  let toolbarOpen = false;

  const withSilent = (fn) => {
    silent++;
    try { return fn(); } finally { silent--; }
  };

  const getText = () => (editor ? plainTextOf(editor.state.doc) : pendingValue);
  const isEmpty = () => (editor ? editor.isEmpty : pendingValue.trim() === "");
  const getMarkdown = () => (source ? getText() : editor ? toMarkdown(editor.getJSON()) : (pendingMarkdown ?? pendingValue).trim());

  /** Replaces the whole document with `md`, formatting included. Never fires "input". */
  function setMarkdown(md) {
    md = String(md ?? "");
    if (source) { host.value = md; return; }
    if (!editor) { pendingMarkdown = md; pendingValue = md; return; }
    withSilent(() => editor.commands.setContent(parseMarkdown(md), { emitUpdate: false }));
  }
  if (opts.initialMarkdown) setMarkdown(opts.initialMarkdown);

  function focus(where) {
    if (!editor) { wantFocus = where || true; return; }
    if (disabled) return;
    editor.commands.focus(where);
  }

  // ── <textarea> adapter (on the host element itself) ──────────────────────
  const nativeAdd = host.addEventListener.bind(host);
  const nativeRemove = host.removeEventListener.bind(host);
  const capOpt = (type, o) => (type === "keydown" ? (typeof o === "object" && o ? { ...o, capture: true } : true) : o);

  // Real (trusted) `input` events come from the contenteditable and don't cover
  // ProseMirror-handled edits; we emit one synthetic event per doc change instead.
  nativeAdd("input", (e) => { if (e.isTrusted) e.stopImmediatePropagation(); });
  host.addEventListener = (type, fn, o) => nativeAdd(type, fn, capOpt(type, o));
  host.removeEventListener = (type, fn, o) => nativeRemove(type, fn, capOpt(type, o));

  Object.defineProperties(host, {
    value: {
      get: getText,
      set(v) {
        v = String(v ?? "");
        if (!editor) { pendingValue = v; pendingMarkdown = null; return; }
        const cur = getText();
        if (cur === v) return;
        withSilent(() => {
          if (v === "") {
            editor.commands.clearContent(false);
            return;
          }
          let p = 0;
          while (p < cur.length && p < v.length && cur[p] === v[p]) p++;
          let s = 0;
          while (s < cur.length - p && s < v.length - p && cur[cur.length - 1 - s] === v[v.length - 1 - s]) s++;
          const ins = v.slice(p, v.length - s);
          if (ins.includes("\n")) {
            editor.commands.setContent(source ? textToDoc(v) : textToHtml(v), { emitUpdate: false });
            return;
          }
          const doc = editor.state.doc;
          const from = offsetToPos(doc, p);
          const to = offsetToPos(doc, cur.length - s);
          const tr = editor.state.tr;
          if (ins) tr.insertText(ins, from, to);
          else tr.delete(from, to);
          editor.view.dispatch(tr);
        });
      },
    },
    // The draft as markdown (formatting kept). `value` stays the plain text.
    markdown: { get: getMarkdown, set: setMarkdown },
    selectionStart: {
      get: () => (editor ? posToOffset(editor.state.doc, editor.state.selection.from) : pendingValue.length),
    },
    selectionEnd: {
      get: () => (editor ? posToOffset(editor.state.doc, editor.state.selection.to) : pendingValue.length),
    },
    disabled: {
      get: () => disabled,
      set(v) {
        disabled = !!v;
        root.classList.toggle("is-disabled", disabled);
        editor?.setEditable(!disabled);
        formatBtn.disabled = disabled;
      },
    },
    setSelectionRange: {
      value(a, b = a) {
        if (!editor) return;
        const doc = editor.state.doc;
        editor.commands.setTextSelection({ from: offsetToPos(doc, a), to: offsetToPos(doc, b) });
      },
    },
    focus: { value: (o) => focus(o && typeof o === "string" ? o : undefined) },
    replaceRange: { value: replaceRange },
    // Editor history for the page's own undo / redo buttons ("undo" | "redo").
    canHistory: { value: (kind) => !!editor && !disabled && (kind === "redo" ? editor.can().redo() : editor.can().undo()) },
    runHistory: { value: (kind) => !!editor && (kind === "redo" ? editor.commands.redo() : editor.commands.undo()) },
  });

  /**
   * Source mode: replaces the plain-text range [start, end) with `text` as ONE
   * undoable edit (only the touched lines are rewritten), fires "input" like a
   * keystroke would, and leaves the caret after the inserted text.
   */
  function replaceRange(start, end, text) {
    text = String(text ?? "");
    if (!editor || disabled) return false;
    const cur = getText();
    start = Math.max(0, Math.min(start, cur.length));
    end = Math.max(start, Math.min(end, cur.length));
    const doc = editor.state.doc;
    const blocks = textBlocks(doc);
    // Lines (blocks) touched by the range.
    let base = 0, first = 0, last = blocks.length - 1;
    const starts = blocks.map((b) => { const s0 = base; base += b.len + 1; return s0; });
    for (let i = 0; i < blocks.length; i++) {
      if (start >= starts[i] && start <= starts[i] + blocks[i].len) { first = i; break; }
    }
    for (let i = first; i < blocks.length; i++) {
      if (end >= starts[i] && end <= starts[i] + blocks[i].len) { last = i; break; }
    }
    const head = cur.slice(starts[first], start);
    const tail = cur.slice(end, starts[last] + blocks[last].len);
    const merged = head + text + tail;
    const { schema } = editor.state;
    const paras = merged.split("\n").map((l) => schema.nodes.paragraph.create(null, l ? schema.text(l) : null));
    const from = blocks[first].start - 1;
    const to = blocks[last].start + blocks[last].len + 1;
    const tr = editor.state.tr.replaceWith(from, to, paras);
    editor.view.dispatch(tr);
    const caret = start + text.length;
    editor.commands.setTextSelection(offsetToPos(editor.state.doc, caret));
    return true;
  }

  /** Enter must keep its editor meaning (list item, code fence, code block…) instead of sending. */
  function enterIsStructural() {
    if (!editor) return false;
    const { $from, empty } = editor.state.selection;
    const parent = $from.parent;
    if (editor.isActive("codeBlock") || editor.isActive("bulletList") || editor.isActive("orderedList") || editor.isActive("blockquote")) return true;
    return empty && parent.type.name === "paragraph" && /^```[\w+#.-]*$/.test(parent.textContent);
  }

  // ── Formatting toolbar ───────────────────────────────────────────────────
  const TOOLBAR_BUTTONS = [
    { id: "bold", icon: "bold", label: "عريض (Ctrl+B)", active: (e) => e.isActive("bold"), run: (c) => c.toggleBold() },
    { id: "italic", icon: "italic", label: "مائل (Ctrl+I)", active: (e) => e.isActive("italic"), run: (c) => c.toggleItalic() },
    { id: "underline", icon: "underline", label: "تحته خط (Ctrl+U)", active: (e) => e.isActive("underline"), run: (c) => c.toggleUnderline() },
    { id: "strike", icon: "strike", label: "يتوسطه خط", active: (e) => e.isActive("strike"), run: (c) => c.toggleStrike() },
    { id: "code", icon: "code", label: "كود مضمّن", active: (e) => e.isActive("code"), run: (c) => c.toggleCode() },
    "|",
    { id: "bullet", icon: "list", label: "قائمة نقطية", active: (e) => e.isActive("bulletList"), run: (c) => c.toggleBulletList() },
    { id: "ordered", icon: "listOrdered", label: "قائمة مرقّمة", active: (e) => e.isActive("orderedList"), run: (c) => c.toggleOrderedList() },
    { id: "quote", icon: "quote", label: "اقتباس", active: (e) => e.isActive("blockquote"), run: (c) => c.toggleBlockquote() },
    { id: "codeBlock", icon: "codeBlock", label: "كتلة كود", active: (e) => e.isActive("codeBlock"), run: (c) => c.toggleCodeBlock() },
  ];
  const HEADINGS = [
    { level: 0, icon: "type", label: "فقرة", hint: "" },
    { level: 1, icon: "h1", label: "عنوان 1", hint: "# " },
    { level: 2, icon: "h2", label: "عنوان 2", hint: "## " },
    { level: 3, icon: "h3", label: "عنوان 3", hint: "### " },
  ];

  function buildToolbar() {
    const tb = document.createElement("div");
    tb.className = "rmci-toolbar";
    tb.setAttribute("role", "toolbar");
    tb.setAttribute("aria-label", "التنسيق");
    tb.dir = "ltr";

    const headingBtn = document.createElement("button");
    headingBtn.type = "button";
    headingBtn.className = "rmci-heading-btn";
    headingBtn.title = "نمط النص";
    headingBtn.setAttribute("aria-label", "نمط النص");
    headingBtn.setAttribute("aria-haspopup", "menu");
    headingBtn.setAttribute("aria-expanded", "false");
    headingBtn.addEventListener("mousedown", (e) => e.preventDefault());
    const currentLevel = () => [1, 2, 3].find((l) => editor.isActive("heading", { level: l })) || 0;
    let closeHeadingMenu = null;
    headingBtn.addEventListener("click", () => {
      // The menu's outside-click handler ignores its own trigger, so a second
      // press must close it here (toggle).
      if (headingBtn.classList.contains("is-open")) { closeHeadingMenu?.(); return; }
      const cur = currentLevel();
      closeHeadingMenu = openMenu(headingBtn, (menu, close) => {
        HEADINGS.forEach((h) => {
          menu.appendChild(menuItem({
            iconHtml: icon(h.icon, 16), label: h.label, hint: h.hint, selected: cur === h.level,
            onClick: () => {
              const chain = editor.chain().focus();
              (h.level === 0 ? chain.setParagraph() : chain.setHeading({ level: h.level })).run();
              close();
            },
          }));
        });
      }, { rtl: true, width: 190 });
    });
    tb.appendChild(headingBtn);

    const buttons = [];
    const divider = () => { const d = document.createElement("span"); d.className = "rmci-divider"; d.setAttribute("aria-hidden", "true"); return d; };
    tb.appendChild(divider());
    for (const def of TOOLBAR_BUTTONS) {
      if (def === "|") { tb.appendChild(divider()); continue; }
      const b = document.createElement("button");
      b.type = "button";
      b.className = "rmci-icon-btn";
      b.title = def.label;
      b.setAttribute("aria-label", def.label);
      b.setAttribute("aria-pressed", "false");
      b.innerHTML = icon(def.icon, 16);
      b.addEventListener("mousedown", (e) => e.preventDefault());
      b.addEventListener("click", () => def.run(editor.chain().focus()).run());
      tb.appendChild(b);
      buttons.push([def, b]);
    }

    tb.update = () => {
      if (!editor) return;
      const level = currentLevel();
      const h = HEADINGS.find((x) => x.level === level);
      headingBtn.innerHTML = `${icon(h.icon, 16)}${icon("chevronDown", 12)}`;
      headingBtn.classList.toggle("is-active", level > 0);
      for (const [def, b] of buttons) {
        const on = def.active(editor);
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", String(on));
      }
    };
    return tb;
  }

  function setToolbar(open) {
    toolbarOpen = open;
    formatBtn.classList.toggle("is-active", open);
    formatBtn.setAttribute("aria-pressed", String(open));
    const label = open ? "إخفاء التنسيق" : "إظهار التنسيق";
    formatBtn.title = label;
    formatBtn.setAttribute("aria-label", label);
    if (open && editor && !toolbarEl) {
      toolbarEl = buildToolbar();
      toolbarSlot.appendChild(toolbarEl);
    }
    toolbarSlot.hidden = !open || !editor;
    if (open) toolbarEl?.update();
  }
  formatBtn.addEventListener("click", () => setToolbar(!toolbarOpen));

  // ── Model menu ───────────────────────────────────────────────────────────
  /**
   * @param {{ items: Array<{id:string,label:string,description?:string,locked?:boolean}>, value: string,
   *           effortLevels?: Array<{id:string,label:string,hint?:string}>, selectedEffort?: string,
   *           disabled?: boolean, disabledReason?: string, onChange?: (id:string)=>void,
   *           onLockedClick?: (item:object)=>void,
   *           onEffortChange?: (effortId:string)=>void }} cfg
   */
  function setModels(cfg) {
    modelSlot.innerHTML = "";
    const items = cfg?.items || [];
    if (!items.length) return;
    const active = items.find((m) => m.id === cfg.value) || items[0];
    const wrap = document.createElement("span");
    wrap.className = "rmci-model-wrap";
    if (cfg.disabled && cfg.disabledReason) wrap.title = cfg.disabledReason;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rmci-model-btn";
    btn.disabled = !!cfg.disabled;
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-label", cfg.disabled && cfg.disabledReason ? cfg.disabledReason : "اختر النموذج");
    btn.innerHTML = `<span class="rmci-model-key-dot" aria-hidden="true" hidden></span><span class="rmci-model-label"></span>${icon("chevronDown", 12)}`;

    const syncBtnLabel = (c) => {
      const list = c.items || [];
      const act = list.find((m) => m.id === c.value) || list[0];
      let text = act ? act.label : "";
      if (c.effortLevels && c.selectedEffort && c.selectedEffort !== "auto") {
        const activeEffort = c.effortLevels.find((e) => e.id === c.selectedEffort);
        if (activeEffort) text += ` · ${activeEffort.id.toUpperCase()}`;
      }
      btn.querySelector(".rmci-model-label").textContent = text;
      const dot = btn.querySelector(".rmci-model-key-dot");
      if (dot) {
        const isOwn = c.keySource === "own";
        dot.hidden = !isOwn;
        dot.title = isOwn ? "تستخدم مفتاح API الخاص بك" : "";
      }
    };
    syncBtnLabel(cfg);

    btn.addEventListener("mousedown", (e) => e.preventDefault());
    let closeModelMenu = null;
    btn.addEventListener("click", () => {
      if (btn.classList.contains("is-open")) { closeModelMenu?.(); return; } // toggle
      closeModelMenu = openMenu(btn, (menu, close) => {
        let curCfg = cfg;
        let submenuEl = null;
        let closeSubmenuTimer = null;
        let activeTrigger = null; // which menu row currently owns the flyout
        const isInlineSub = () => window.innerWidth < 520 || !!root.closest(".aiw-narrow");

        const cancelCloseSubmenu = () => {
          if (closeSubmenuTimer) {
            clearTimeout(closeSubmenuTimer);
            closeSubmenuTimer = null;
          }
        };

        const closeSubmenu = () => {
          cancelCloseSubmenu();
          if (submenuEl) {
            submenuEl.remove();
            submenuEl = null;
          }
          if (activeTrigger) {
            activeTrigger.setAttribute("aria-expanded", "false");
            activeTrigger.classList.remove("is-active");
            activeTrigger = null;
          }
        };

        const scheduleCloseSubmenu = () => {
          if (isInlineSub()) return;
          cancelCloseSubmenu();
          closeSubmenuTimer = setTimeout(() => {
            closeSubmenu();
          }, 240);
        };

        // Shared submenu builder: side flyout on desktop RTL, inline accordion on narrow/touch screens.
        const openSubmenu = (trigger, fill) => {
          cancelCloseSubmenu();
          if (submenuEl && activeTrigger === trigger) return;
          if (submenuEl) closeSubmenu();
          activeTrigger = trigger;
          submenuEl = document.createElement("div");
          const inline = isInlineSub();
          submenuEl.className = `rmci-menu rmci-submenu${inline ? " rmci-submenu--inline" : ""}`;
          submenuEl.setAttribute("role", "menu");
          submenuEl.dir = "rtl";

          const place = () => {
            if (!submenuEl || inline) return;
            const tr = trigger.getBoundingClientRect();
            const mr = menu.getBoundingClientRect();
            const sw = submenuEl.offsetWidth || 220;
            const sh = submenuEl.offsetHeight || 160;

            let left = mr.left - sw - 4;
            if (left < 8) left = mr.right + 4;
            left = Math.max(8, Math.min(left, window.innerWidth - sw - 8));

            let top = tr.bottom - sh;
            if (top < 8) top = Math.max(8, mr.top);
            if (top + sh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - sh - 8);

            submenuEl.style.left = `${left}px`;
            submenuEl.style.top = `${top}px`;
          };

          if (inline) {
            trigger.insertAdjacentElement("afterend", submenuEl);
          } else {
            submenuEl.addEventListener("mouseenter", cancelCloseSubmenu);
            submenuEl.addEventListener("mouseleave", scheduleCloseSubmenu);
            submenuEl.style.position = "fixed";
            document.body.appendChild(submenuEl);
          }

          fill(submenuEl, place);
          place();

          trigger.setAttribute("aria-expanded", "true");
          trigger.classList.add("is-active");
        };

        const fillProviders = (el, place) => {
          const renderList = (list) => {
            el.replaceChildren();
            if (!list.length) {
              el.innerHTML = '<div class="rmci-usage-note">لا توجد مزوّدات مفعّلة.</div>';
              place();
              return;
            }
            list.forEach((p) => {
              el.appendChild(menuItem({
                label: p.label,
                hint: p.sub || "",
                badge: p.hasOwnKey ? "مفتاحك" : p.hasPlatformKey ? "المنصة" : "",
                selected: p.id === curCfg.selectedProvider,
                leadingCheck: true,
                onClick: (e) => {
                  e.stopPropagation();
                  if (p.id === curCfg.selectedProvider) { closeSubmenu(); return; }
                  const nextCfg = curCfg.onProviderChange?.(p.id);
                  if (nextCfg && Array.isArray(nextCfg.items)) {
                    curCfg = nextCfg;
                    cfg = nextCfg;
                    syncBtnLabel(curCfg);
                    closeSubmenu();
                    renderMainMenu();
                  } else {
                    closeSubmenu();
                    close();
                  }
                },
              }));
            });
            place();
          };
          renderList(curCfg.providers || []);
          if (typeof curCfg.loadProviders === "function") {
            Promise.resolve(curCfg.loadProviders()).then((list) => {
              if (!submenuEl || !el.isConnected || !Array.isArray(list)) return;
              curCfg = { ...curCfg, providers: list };
              renderList(list);
            }).catch(() => {});
          }
        };

        const fillEffort = (el) => {
          const curEffort = curCfg.selectedEffort || "auto";
          (curCfg.effortLevels || []).forEach((eff) => {
            el.appendChild(menuItem({
              label: eff.label,
              hint: eff.hint || "",
              selected: eff.id === curEffort,
              leadingCheck: true,
              onClick: (e) => {
                e.stopPropagation();
                closeSubmenu();
                close();
                curCfg.onEffortChange?.(eff.id);
              },
            }));
          });
        };

        // "View Usage" flyout:
        //   - Own API key active: ONLY show own key status + toggle + note (no platform pool bars/quota).
        //   - Platform key active: show BOTH personal daily quota AND platform pool bars.
        const fillUsage = (el, place) => {
          const head = document.createElement("div");
          head.className = "rmci-usage-head";
          head.textContent = "الاستخدام";
          el.appendChild(head);

          const own = curCfg.usage.source === "own";
          const src = document.createElement("div");
          src.className = `rmci-usage-source ${own ? "is-own" : "is-platform"}`;
          src.innerHTML = '<span class="rmci-usage-source-label">المفتاح المستخدم الآن</span><span class="rmci-usage-source-value"></span>';
          src.querySelector(".rmci-usage-source-value").textContent = own ? "مفتاح API الخاص بك" : "مفتاح المنصة (مشترك)";
          el.appendChild(src);

          let platformBtn = null;
          let switchNote = null;
          if (curCfg.usage.hasSavedKey && typeof curCfg.usage.onSourceChange === "function") {
            const switchRow = document.createElement("div");
            switchRow.className = "rmci-usage-switch";
            switchRow.setAttribute("role", "group");
            switchRow.setAttribute("aria-label", "تبديل مصدر مفتاح API");

            const ownBtn = document.createElement("button");
            ownBtn.type = "button";
            ownBtn.className = `rmci-usage-switch-btn${own ? " is-active" : ""}`;
            ownBtn.setAttribute("aria-pressed", String(own));
            ownBtn.textContent = "مفتاحي الخاص";
            ownBtn.addEventListener("mousedown", (e) => e.preventDefault());
            ownBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              if (own) return;
              closeSubmenu();
              close();
              curCfg.usage.onSourceChange("own");
            });

            platformBtn = document.createElement("button");
            platformBtn.type = "button";
            platformBtn.className = `rmci-usage-switch-btn${!own ? " is-active" : ""}`;
            platformBtn.setAttribute("aria-pressed", String(!own));
            platformBtn.textContent = "مفتاح المنصة";
            platformBtn.disabled = true;
            platformBtn.addEventListener("mousedown", (e) => e.preventDefault());
            platformBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              if (!own || platformBtn.disabled) return;
              closeSubmenu();
              close();
              curCfg.usage.onSourceChange("platform");
            });

            switchRow.append(ownBtn, platformBtn);
            el.appendChild(switchRow);

            switchNote = document.createElement("div");
            switchNote.className = "rmci-usage-note rmci-usage-switch-note";
            switchNote.hidden = true;
            el.appendChild(switchNote);
          }

          if (own) {
            const note = document.createElement("div");
            note.className = "rmci-usage-note";
            note.textContent = "طلباتك تُرسل بمفتاح API الخاص بك ولا تُحتسب ضمن حد المنصة. يمكنك متابعة استهلاكك من لوحة تحكم المزوّد.";
            el.appendChild(note);
            if (platformBtn) {
              Promise.resolve(curCfg.usage.load()).then((data) => {
                if (!submenuEl || !el.isConnected) return;
                const groups = data?.groups || [];
                const ok = groups.some((g) => g.id === curCfg.usage.provider);
                platformBtn.disabled = !ok;
                if (!ok && switchNote) {
                  switchNote.textContent = "لا يتوفر مفتاح منصة لهذا المزوّد حالياً.";
                  switchNote.hidden = false;
                }
                place();
              }).catch(() => {
                if (!el.isConnected) return;
                platformBtn.disabled = true;
                if (switchNote) {
                  switchNote.textContent = "تعذّر التحقق من توفر مفتاح المنصة.";
                  switchNote.hidden = false;
                }
                place();
              });
            }
            return;
          }

          const body = document.createElement("div");
          body.className = "rmci-usage-body";
          body.innerHTML = '<div class="rmci-usage-skeleton" role="status" aria-label="جارٍ تحميل الاستخدام">' +
            '<div class="rmci-usage-skeleton__row"><span class="rmci-usage-skeleton__text"><i></i><i></i></span><b></b></div>'.repeat(3) +
            "</div>";
          el.appendChild(body);

          Promise.resolve(curCfg.usage.load()).then((data) => {
            if (!submenuEl || !el.isConnected) return;
            body.replaceChildren();
            body.classList.add("is-loaded");
            const groups = data?.groups || [];
            const platformHasProvider = groups.some((g) => g.id === curCfg.usage.provider);
            if (platformBtn) {
              platformBtn.disabled = !platformHasProvider;
              if (!platformHasProvider && switchNote) {
                switchNote.textContent = "لا يتوفر مفتاح منصة لهذا المزوّد حالياً.";
                switchNote.hidden = false;
              }
            }
            const uq = data?.userQuota;
            if (uq) {
              const qBox = document.createElement("div");
              qBox.className = "rmci-usage-quota";
              if (uq.unlimited) {
                qBox.innerHTML = '<div class="rmci-usage-quota-top"><span>استخدامك اليوم</span><strong>غير محدود (مشرف)</strong></div>';
              } else {
                const used = Number(uq.used) || 0;
                const limit = Math.max(1, Number(uq.limit) || 1);
                const pct = Math.min(100, Math.round((used / limit) * 100));
                const stateCls = pct >= 90 ? "is-low" : pct >= 70 ? "is-warn" : "";
                qBox.innerHTML =
                  `<div class="rmci-usage-quota-top"><span>استخدامك اليوم</span><strong>${used} / ${limit}</strong></div>` +
                  `<div class="rmci-usage-quota-bar"><i class="${stateCls}" style="width:${pct}%"></i></div>`;
              }
              body.appendChild(qBox);
            }
            if (!groups.length) {
              body.insertAdjacentHTML("beforeend", '<div class="rmci-usage-note">لا توجد بيانات استخدام متاحة.</div>');
            }
            groups.forEach((g) => {
              const row = usageRow(g, curCfg.usage.formatReset);
              if (g.id === curCfg.usage.provider) row.classList.add("is-current");
              body.appendChild(row);
            });
            const foot = document.createElement("div");
            foot.className = "rmci-usage-note";
            foot.textContent = "مفتاح المنصة المشترك بين جميع المستخدمين";
            body.appendChild(foot);
            place();
          }).catch(() => {
            if (!el.isConnected) return;
            if (platformBtn && switchNote) {
              platformBtn.disabled = true;
              switchNote.textContent = "تعذّر التحقق من توفر مفتاح المنصة لهذا المزوّد.";
              switchNote.hidden = false;
            }
            body.innerHTML = '<div class="rmci-usage-note">تعذّر تحميل الاستخدام الآن.</div>';
            place();
          });
        };

        const renderMainMenu = () => {
          closeSubmenu();
          menu.replaceChildren();
          const curItems = curCfg.items || [];
          const curActive = curItems.find((m) => m.id === curCfg.value) || curItems[0];

          curItems.forEach((m) => {
            menu.appendChild(menuItem({
              label: m.label,
              hint: m.description || "",
              badge: m.badge || "",
              caps: m.caps || [],
              selected: curActive && m.id === curActive.id,
              locked: !!m.locked,
              leadingCheck: true,
              onClick: () => {
                if (m.locked) {
                  closeSubmenu();
                  close();
                  curCfg.onLockedClick?.(m);
                } else {
                  closeSubmenu();
                  close();
                  curCfg.onChange?.(m.id);
                }
              },
            }));
          });

          const hasExtra = (curCfg.effortLevels && curCfg.effortLevels.length) ||
            (curCfg.providers && curCfg.providers.length > 0) ||
            (curCfg.usage && typeof curCfg.usage.load === "function");
          if (hasExtra) {
            const div = document.createElement("div");
            div.className = "rmci-menu-divider";
            menu.appendChild(div);
          }

          if (curCfg.effortLevels && curCfg.effortLevels.length) {
            const subTrigger = document.createElement("button");
            subTrigger.type = "button";
            subTrigger.className = "rmci-menu-item rmci-menu-item--submenu";
            subTrigger.setAttribute("role", "menuitem");
            subTrigger.setAttribute("aria-haspopup", "menu");
            subTrigger.setAttribute("aria-expanded", "false");
            subTrigger.innerHTML = `
              <span class="rmci-menu-label">مستوى التفكير (Thinking level)</span>
              <span class="rmci-menu-arrow">${icon("chevronLeft", 14)}</span>
            `;
            subTrigger.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse" && !isInlineSub()) openSubmenu(subTrigger, fillEffort); });
            subTrigger.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") scheduleCloseSubmenu(); });
            subTrigger.addEventListener("click", (e) => {
              e.stopPropagation();
              cancelCloseSubmenu();
              if (submenuEl && activeTrigger === subTrigger) closeSubmenu();
              else openSubmenu(subTrigger, fillEffort);
            });
            menu.appendChild(subTrigger);
          }

          if (Array.isArray(curCfg.providers) && curCfg.providers.length > 0) {
            const curProv = curCfg.providers.find((p) => p.id === curCfg.selectedProvider);
            const provTrigger = document.createElement("button");
            provTrigger.type = "button";
            provTrigger.className = "rmci-menu-item rmci-menu-item--submenu";
            provTrigger.setAttribute("role", "menuitem");
            provTrigger.setAttribute("aria-haspopup", "menu");
            provTrigger.setAttribute("aria-expanded", "false");
            provTrigger.innerHTML = `
              <span class="rmci-menu-label">المزوّد</span>
              <span class="rmci-menu-provider-current">${curProv ? curProv.label : ""}</span>
              <span class="rmci-menu-arrow">${icon("chevronLeft", 14)}</span>
            `;
            provTrigger.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse" && !isInlineSub()) openSubmenu(provTrigger, fillProviders); });
            provTrigger.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") scheduleCloseSubmenu(); });
            provTrigger.addEventListener("click", (e) => {
              e.stopPropagation();
              cancelCloseSubmenu();
              if (submenuEl && activeTrigger === provTrigger) closeSubmenu();
              else openSubmenu(provTrigger, fillProviders);
            });
            menu.appendChild(provTrigger);
          }

          if (curCfg.usage && typeof curCfg.usage.load === "function") {
            const usageTrigger = document.createElement("button");
            usageTrigger.type = "button";
            usageTrigger.className = "rmci-menu-item rmci-menu-item--submenu rmci-menu-item--usage";
            usageTrigger.setAttribute("role", "menuitem");
            usageTrigger.setAttribute("aria-haspopup", "menu");
            usageTrigger.setAttribute("aria-expanded", "false");
            usageTrigger.innerHTML = `
              <span class="rmci-menu-usage-lead">${icon("gauge", 16)}<span class="rmci-menu-label">عرض الاستخدام</span></span>
              <span class="rmci-menu-arrow">${icon("chevronLeft", 14)}</span>
            `;
            usageTrigger.addEventListener("mousedown", (e) => e.preventDefault());
            usageTrigger.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse" && !isInlineSub()) openSubmenu(usageTrigger, fillUsage); });
            usageTrigger.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") scheduleCloseSubmenu(); });
            usageTrigger.addEventListener("click", (e) => {
              e.stopPropagation();
              cancelCloseSubmenu();
              if (submenuEl && activeTrigger === usageTrigger) closeSubmenu();
              else openSubmenu(usageTrigger, fillUsage);
            });
            menu.appendChild(usageTrigger);
          }
        };

        renderMainMenu();

        const origRemove = menu.remove.bind(menu);
        menu.remove = () => {
          closeSubmenu();
          origRemove();
        };
      }, { rtl: true, align: "end", width: 268 });
    });
    wrap.appendChild(btn);
    modelSlot.appendChild(wrap);
  }

  // ── Editor boot (lazy) ───────────────────────────────────────────────────
  const ready = (async () => {
    const [T, extraLanguages] = await Promise.all([loadVendor(), loadExtraLanguages()]);
    if (destroyed) return null;
    const extensions = buildExtensions(T, {
      extraLanguages,
      placeholder: opts.placeholder,
      direction: opts.direction,
      sourceMode: source,
      getCommands: opts.getCommands,
      getMentions: opts.getMentions,
      onSubmit: () => {
        if (disabled) return true;
        host.dispatchEvent(new CustomEvent("rmci-submit"));
        opts.onSubmit?.();
        return true;
      },
    });
    editor = new T.Editor({
      element: host,
      extensions,
      content: source
        ? textToDoc(pendingValue)
        : pendingMarkdown !== null ? parseMarkdown(pendingMarkdown) : pendingValue ? textToHtml(pendingValue) : "",
      autofocus: false,
      editable: !disabled,
      editorProps: {
        // Source mode pastes plain text only, line for line (ProseMirror's own
        // text parser would drop blank lines and keep pasted rich formatting).
        ...(source ? {
          handlePaste: (view, event) => {
            const t = event.clipboardData?.getData("text/plain");
            if (t == null || t === "") return false;
            const text = t.replace(/\r\n?/g, "\n");
            event.preventDefault();
            replaceRange(posToOffset(view.state.doc, view.state.selection.from), posToOffset(view.state.doc, view.state.selection.to), text);
            return true;
          },
        } : {}),
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          dir: opts.direction,
          "aria-label": opts.placeholder,
        },
      },
      onUpdate: () => {
        if (silent) return;
        host.dispatchEvent(new Event("input", { bubbles: true }));
        opts.onChange?.(getMarkdown());
      },
      onTransaction: () => toolbarEl?.update(),
    });
    pendingValue = "";
    pendingMarkdown = null;
    root.classList.add("is-ready");
    if (toolbarOpen) setToolbar(true);
    if (wantFocus && !disabled) editor.commands.focus(wantFocus === true ? undefined : wantFocus);
    wantFocus = null;
    host.dispatchEvent(new CustomEvent("rmci-ready"));
    return editor;
  })().catch((err) => {
    console.error("[rich-input] failed to load the editor:", err);
    root.classList.add("is-error");
    return null;
  });

  function clear() {
    host.value = "";
  }

  function destroy() {
    destroyed = true;
    editor?.destroy();
    editor = null;
    root.remove();
  }

  return {
    el: root,
    host,
    textarea: host,
    startSlot,
    endSlot,
    ready,
    getMarkdown,
    setMarkdown,
    getText,
    isEmpty,
    clear,
    focus,
    destroy,
    setModels,
    /** Opens the model menu; false when there is no usable model button. */
    openModelMenu() {
      const button = modelSlot.querySelector(".rmci-model-btn");
      if (!button || button.disabled) return false;
      if (!button.classList.contains("is-open")) button.click();
      return true;
    },
    enterIsStructural,
    setToolbar,
    get editor() { return editor; },
  };
}
