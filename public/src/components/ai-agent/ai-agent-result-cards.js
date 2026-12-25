import { ATTACHMENT_KIND_LABEL_AR, ATTACHMENT_NOTEBOOK_ICON_SVG, ATTACHMENT_YOUTUBE_ICON_SVG } from "./core/chat-attachments.js";
import { formatBytes } from "./ai-agent-attachment-preview.js";
import { creatorCardModelSummary } from "./ai-agent-creator-tools.js";
import {
  ICON_COPY,
  ICON_DOWNLOAD,
  copyGeneratedFile,
  downloadGeneratedFile,
  openGeneratedFilePreview,
} from "./ai-agent-file-preview.js";

const ITEM_CARD_PREFIX = "[PLATFORM_ITEM_CARD]";
const FLASHCARD_DECK_PREFIX = "[FLASHCARD_DECK]";
export const GENERATED_FILE_CARD_PREFIX = "[GENERATED_FILE_CARD]";

export function createItemCardResult(item) {
  return `${ITEM_CARD_PREFIX}${JSON.stringify(item)}`;
}

export function createFlashcardDeckResult(deck) {
  return `${FLASHCARD_DECK_PREFIX}${JSON.stringify(deck)}`;
}

export function createGeneratedFileCardResult(file) {
  return `${GENERATED_FILE_CARD_PREFIX}${JSON.stringify(file)}`;
}

// Base64 characters of generated PDFs kept per saved conversation (about 3 MB of files).
const MAX_STORED_PDF_CHARS = 4 * 1024 * 1024;

/**
 * Drops the binary of older PDFs before saving (the newest is always kept).
 * sourceMarkdown stays, so a pruned PDF is regenerated on demand.
 */
export function prunePdfPayloads(messages, limit = MAX_STORED_PDF_CHARS) {
  let used = 0;
  return [...messages].reverse().map((message) => {
    const file = parseResult(message.content, GENERATED_FILE_CARD_PREFIX);
    if (!file?.base64 || file.kind !== "pdf" || !file.sourceMarkdown) return message;
    const fits = used === 0 || used + file.base64.length <= limit;
    used += file.base64.length;
    if (fits) return message;
    const { base64, ...rest } = file;
    return { ...message, content: createGeneratedFileCardResult(rest) };
  }).reverse();
}

function parseResult(value, prefix) {
  if (typeof value !== "string" || !value.startsWith(prefix)) return null;
  try {
    return JSON.parse(value.slice(prefix.length));
  } catch {
    return null;
  }
}

function itemCardSummaryEn(item) {
  const names = { quiz: "quiz", lesson: "lesson", notebook: "notebook", folder: "folder", course: "course", youtube_video: "YouTube video", youtube_playlist: "YouTube playlist" };
  const noun = names[item.kind] || "item";
  const title = item.title || "Untitled";
  if (item.existing) return `The ${noun} "${title}" already exists in the user's library (no new copy was added); a card that opens it was shown in the chat.`;
  if (item.kind === "youtube_video" || item.kind === "youtube_playlist") return `The ${noun} "${title}" was added to the user's library; a card that opens it was shown in the chat.`;
  return `The ${noun} "${title}" was created and added to the user's library; a card that opens it was shown in the chat.${itemChecksSuffix(item.outline)}`;
}

/** Linter / verification findings the model must act on (the card alone never reaches it). */
function itemChecksSuffix(outline) {
  let out = "";
  if (outline?.lintWarnings?.length) out += ` Lint warnings (fix with edit_item before concluding): ${outline.lintWarnings.join("; ")}`;
  if (outline?.verification) out += ` Code verification (fix errors with edit_item before concluding): ${outline.verification}`;
  return out;
}

export function platformItemCardModelSummary(value, { lang = "ar" } = {}) {
  const item = parseResult(value, ITEM_CARD_PREFIX);
  if (!item) return value;
  if (item.kind === "skill") {
    return lang === "en"
      ? `The skill /${item.id} was ${item.updated ? "updated" : "created and enabled"}; a card that opens it was shown in the chat.`
      : `تم ${item.updated ? "تحديث" : "إنشاء وتفعيل"} المهارة /${item.id}، وظهرت بطاقة تفتحها في المحادثة.`;
  }
  if (lang === "en") return itemCardSummaryEn(item);
  const names = { quiz: "الامتحان", lesson: "الدرس", notebook: "الدفتر", folder: "المجلد", course: "المادة" };
  if (item.kind === "youtube_video" || item.kind === "youtube_playlist") {
    if (item.existing) {
      return `${item.kind === "youtube_video" ? "الفيديو" : "قائمة التشغيل"} «${item.title || "بدون عنوان"}» موجود بالفعل في مكتبة المستخدم (لم يُضف نسخة جديدة)، وظهرت بطاقة تفتحه في المحادثة.`;
    }
    const noun = item.kind === "youtube_video" ? "الفيديو" : "قائمة التشغيل";
    return `تمت إضافة ${noun} «${item.title || "بدون عنوان"}» إلى مكتبة المستخدم، وظهرت بطاقة تفتحه في المحادثة.`;
  }
  return `تم إنشاء ${names[item.kind] || "العنصر"} «${item.title || "بدون عنوان"}» وإضافته إلى مكتبة المستخدم.`;
}

export function flashcardDeckModelSummary(value, { lang = "ar" } = {}) {
  const deck = parseResult(value, FLASHCARD_DECK_PREFIX);
  if (!deck) return value;
  const count = Array.isArray(deck.cards) ? deck.cards.length : 0;
  if (lang === "en") return `An interactive deck of ${count} review flashcards titled "${deck.title || "Lesson cards"}" was shown in the chat.`;
  return `تم عرض ${count} بطاقة مراجعة تفاعلية بعنوان «${deck.title || "بطاقات الدرس"}» داخل المحادثة.`;
}

export function generatedFileModelSummary(value, { lang = "ar" } = {}) {
  const file = parseResult(value, GENERATED_FILE_CARD_PREFIX);
  if (!file) return value;
  const size = formatBytes(file.sizeBytes);
  const name = file.filename || file.title || (lang === "en" ? "file" : "ملف");
  if (lang === "en") {
    const lint = file.lintWarnings?.length ? ` Lint warnings (fix with edit_pdf before concluding): ${file.lintWarnings.join("; ")}` : "";
    return `The file "${name}"${size ? ` (${size})` : ""} was created and its card (preview, copy, download) was shown to the user.${lint}`;
  }
  return `تم إنشاء الملف «${name}»${size ? ` (${size})` : ""} وعرض بطاقته للمستخدم للمعاينة والنسخ والتحميل.`;
}

// Stroke icons (24x24, currentColor). Static strings: never built from model output.
const svg = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
const ITEM_KIND_ICONS = {
  // clipboard with a check: an exam
  quiz: svg('<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>'),
  // open book: a lesson
  lesson: svg('<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>'),
  // notebook / YouTube: the same icons the attachment chips use
  notebook: ATTACHMENT_NOTEBOOK_ICON_SVG,
  youtube_video: ATTACHMENT_YOUTUBE_ICON_SVG,
  youtube_playlist: ATTACHMENT_YOUTUBE_ICON_SVG,
  // folder
  folder: svg('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/>'),
  // stacked layers: a skill
  skill: svg('<path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>'),
  // graduation cap: a course
  course: svg('<path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 2 9 2 12 0v-5"/><path d="M22 10v6"/>'),
};
const LINK_ARROW_ICON = svg('<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>');

const CARD_KINDS = ["quiz", "lesson", "notebook", "folder", "course", "youtube_video", "youtube_playlist", "skill"];

async function openYoutubeItem(item) {
  try {
    const { findLibraryItem } = await import("../../features/home/youtube-library.js");
    const entry = findLibraryItem(item.id);
    if (!entry) {
      const { showNotification } = await import("../notifications/notifications.js");
      showNotification("غير موجود", "لم يعد هذا العنصر في «محتواي».", "warning", 6);
      return;
    }
    if (item.kind === "youtube_playlist") {
      const { openYoutubePlaylistWindow } = await import("../../features/home/youtube-playlist-window.js");
      openYoutubePlaylistWindow(entry);
    } else {
      const { openYoutubeVideoPlayer } = await import("../../features/home/youtube-player-window.js");
      openYoutubeVideoPlayer(entry);
    }
  } catch (err) {
    console.error("[ai-agent] failed to open YouTube item", err);
  }
}

/**
 * Compact one-row card: [icon] [title / label] [link].
 * Rendered in a group below the response text (see appendResultCardsGroup in
 * ai-agent-chat.js), never inline between the tool cards and the answer.
 */
export function renderPlatformItemCard(value) {
  const item = parseResult(value, ITEM_CARD_PREFIX);
  if (!item || !CARD_KINDS.includes(item.kind)) return null;

  const labelByKind = {
    skill: item.updated ? "مهارة محدَّثة" : "مهارة جديدة",
    quiz: "امتحان جديد", lesson: "درس جديد", notebook: "دفتر جديد", folder: "مجلد جديد", course: "مادة جديدة",
    youtube_video: ATTACHMENT_KIND_LABEL_AR.youtube_video, youtube_playlist: ATTACHMENT_KIND_LABEL_AR.youtube_playlist,
  };
  const actionByKind = {
    skill: "افتح المهارة",
    quiz: "ابدأ الامتحان", lesson: "افتح الدرس", notebook: "افتح الدفتر", folder: "افتح المجلد", course: "افتح المادة",
    youtube_video: "شغّل الفيديو", youtube_playlist: "افتح القائمة",
  };
  const isYoutube = item.kind === "youtube_video" || item.kind === "youtube_playlist";
  const card = document.createElement("article");
  card.className = `ai-agent-created-item ai-agent-created-item--${item.kind}`;
  card.dir = "rtl";

  const icon = document.createElement("span");
  icon.className = "ai-agent-created-item-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = ITEM_KIND_ICONS[item.kind];

  const copy = document.createElement("div");
  copy.className = "ai-agent-created-item-copy";
  const title = document.createElement("h3");
  title.className = "ai-agent-created-item-title";
  title.dir = "auto";
  title.textContent = item.title || "عنصر بدون عنوان";
  title.title = title.textContent;
  const label = document.createElement("span");
  label.className = "ai-agent-created-item-label";
  label.textContent = item.existing ? "موجود مسبقًا" : labelByKind[item.kind];
  copy.append(title, label);

  card.append(icon, copy);

  if (item.kind === "skill") {
    const open = document.createElement("button");
    open.type = "button";
    open.className = "ai-agent-created-item-action";
    open.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("ai-agent:open-plugins", { detail: { skillName: item.id, anchor: open } }));
    });
    const text = document.createElement("span");
    text.textContent = actionByKind.skill;
    open.appendChild(text);
    open.insertAdjacentHTML("beforeend", LINK_ARROW_ICON);
    card.appendChild(open);
  } else if (isYoutube && item.id) {
    // YouTube items open in their floating window (no route), loaded on demand.
    const open = document.createElement("button");
    open.type = "button";
    open.className = "ai-agent-created-item-action";
    open.addEventListener("click", () => { void openYoutubeItem(item); });
    const text = document.createElement("span");
    text.textContent = actionByKind[item.kind];
    open.appendChild(text);
    open.insertAdjacentHTML("beforeend", LINK_ARROW_ICON);
    card.appendChild(open);
  } else if (item.href) {
    // A button, not an <a href>: items the agent creates live only in this
    // browser (محتواي), so there must be no copyable/shareable link to them.
    const link = document.createElement("button");
    link.type = "button";
    link.className = "ai-agent-created-item-action";
    link.addEventListener("click", () => { window.location.href = item.href; });
    const text = document.createElement("span");
    text.textContent = actionByKind[item.kind];
    link.appendChild(text);
    link.insertAdjacentHTML("beforeend", LINK_ARROW_ICON);
    card.appendChild(link);
  }

  if (item.outline && Array.isArray(item.outline.items) && item.outline.items.length) {
    const details = document.createElement("details");
    details.className = "ai-agent-created-item-outline";
    const summary = document.createElement("summary");
    summary.className = "ai-agent-created-item-outline__summary";
    const parts = [];
    if (item.kind === "quiz" && item.outline.types) {
      const t = item.outline.types;
      if (t.mcq) parts.push(`${t.mcq} اختيار من متعدد`);
      if (t.complete) parts.push(`${t.complete} أكمل`);
      if (t.essay) parts.push(`${t.essay} مقالي`);
    }
    const warnCount = Array.isArray(item.outline.lintWarnings) ? item.outline.lintWarnings.length : 0;
    const labelText = item.kind === "quiz" ? "معاينة الأسئلة" : "معاينة الأقسام";
    summary.textContent = `${labelText}${parts.length ? ` (${parts.join(" · ")})` : ""}${warnCount ? ` · ⚠ ${warnCount}` : ""}`;
    details.appendChild(summary);

    if (warnCount) {
      const warnBox = document.createElement("ul");
      warnBox.className = "ai-agent-created-item-outline__warnings";
      for (const w of item.outline.lintWarnings) {
        const li = document.createElement("li");
        li.textContent = w;
        warnBox.appendChild(li);
      }
      details.appendChild(warnBox);
    }

    const list = document.createElement("ol");
    list.className = "ai-agent-created-item-outline__list";
    for (const line of item.outline.items) {
      const li = document.createElement("li");
      li.dir = "auto";
      li.textContent = line;
      list.appendChild(li);
    }
    details.appendChild(list);
    if (item.outline.count > item.outline.items.length) {
      const more = document.createElement("div");
      more.className = "ai-agent-created-item-outline__more";
      more.textContent = `+ ${item.outline.count - item.outline.items.length} عناصر إضافية`;
      details.appendChild(more);
    }
    card.appendChild(details);
    card.classList.add("has-outline");
  }

  if (item.outline?.verification) {
    const note = document.createElement("div");
    note.className = "ai-agent-created-item-verification";
    note.dir = "auto";
    note.textContent = item.outline.verification;
    card.appendChild(note);
    card.classList.add("has-outline");
  }

  return card;
}

export function renderFlashcardDeck(value) {
  const deck = parseResult(value, FLASHCARD_DECK_PREFIX);
  const cards = Array.isArray(deck?.cards)
    ? deck.cards.map((card) => ({
      question: String(card?.question || "").trim().slice(0, 1200),
      answer: String(card?.answer || "").trim().slice(0, 2000),
    })).filter((card) => card.question && card.answer).slice(0, 30)
    : [];
  if (!deck || !cards.length) return null;

  const section = document.createElement("section");
  section.className = "ai-agent-flashcard-deck";
  section.dir = "rtl";
  section.setAttribute("aria-label", `بطاقات مراجعة: ${String(deck.title || "بطاقات الدرس")}`);

  const header = document.createElement("header");
  header.className = "ai-agent-flashcard-deck-header";
  const headingWrap = document.createElement("div");
  const eyebrow = document.createElement("span");
  eyebrow.className = "ai-agent-flashcard-deck-eyebrow";
  eyebrow.textContent = "مراجعة تفاعلية";
  const title = document.createElement("h3");
  title.textContent = String(deck.title || "بطاقات من هذا الدرس").slice(0, 140);
  headingWrap.append(eyebrow, title);
  const count = document.createElement("span");
  count.className = "ai-agent-flashcard-deck-count";
  count.textContent = `${cards.length} ${cards.length === 1 ? "بطاقة" : "بطاقات"}`;
  header.append(headingWrap, count);

  const grid = document.createElement("div");
  grid.className = "ai-agent-flashcard-grid";
  cards.forEach((data, index) => {
    const flip = document.createElement("button");
    flip.type = "button";
    flip.className = "ai-agent-flashcard";
    flip.setAttribute("aria-pressed", "false");
    flip.setAttribute("aria-label", `البطاقة ${index + 1}: اعرض الإجابة`);

    const inner = document.createElement("span");
    inner.className = "ai-agent-flashcard-inner";
    const front = document.createElement("span");
    front.className = "ai-agent-flashcard-face ai-agent-flashcard-front";
    const frontLabel = document.createElement("span");
    frontLabel.className = "ai-agent-flashcard-label";
    frontLabel.textContent = `السؤال ${String(index + 1).padStart(2, "0")}`;
    const question = document.createElement("span");
    question.className = "ai-agent-flashcard-text";
    question.textContent = data.question;
    question.dir = "auto";
    const flipHint = document.createElement("span");
    flipHint.className = "ai-agent-flashcard-hint";
    flipHint.textContent = "اضغط لعرض الإجابة · ↻";
    front.append(frontLabel, question, flipHint);

    const back = document.createElement("span");
    back.className = "ai-agent-flashcard-face ai-agent-flashcard-back";
    back.setAttribute("aria-hidden", "true");
    const backLabel = document.createElement("span");
    backLabel.className = "ai-agent-flashcard-label";
    backLabel.textContent = "الإجابة";
    const answer = document.createElement("span");
    answer.className = "ai-agent-flashcard-text";
    answer.textContent = data.answer;
    answer.dir = "auto";
    const backHint = document.createElement("span");
    backHint.className = "ai-agent-flashcard-hint";
    backHint.textContent = "اضغط للعودة إلى السؤال · ↻";
    back.append(backLabel, answer, backHint);
    inner.append(front, back);
    flip.appendChild(inner);
    flip.addEventListener("click", () => {
      const isFlipped = flip.classList.toggle("is-flipped");
      flip.setAttribute("aria-pressed", String(isFlipped));
      flip.setAttribute("aria-label", `البطاقة ${index + 1}: ${isFlipped ? "اعرض السؤال" : "اعرض الإجابة"}`);
      front.setAttribute("aria-hidden", String(isFlipped));
      back.setAttribute("aria-hidden", String(!isFlipped));
      front.toggleAttribute("inert", isFlipped);
      back.toggleAttribute("inert", !isFlipped);
    });
    grid.appendChild(flip);
  });

  const note = document.createElement("p");
  note.className = "ai-agent-flashcard-deck-note";
  note.textContent = "اضغط على أي بطاقة لتقلبها. هذه البطاقات للمراجعة ولا تُحفظ ضمن محتواي.";
  section.append(header, grid, note);
  return section;
}

const FILE_KIND_ICONS = {
  pdf: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15v-2h1.5a1.5 1.5 0 0 1 0 3H9z"/><path d="M15 13v4"/>'),
  code: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="m10 13-2 2 2 2"/><path d="m14 17 2-2-2-2"/>'),
  text: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>'),
};
const CODE_EXTENSIONS = new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "m", "cpp", "cc", "c", "h", "hpp", "java", "html", "htm", "css", "json", "xml", "sql", "yaml", "yml", "sh", "ps1"]);

export function renderGeneratedFileCard(value) {
  const file = parseResult(value, GENERATED_FILE_CARD_PREFIX);
  if (!file) return null;

  const isPdf = file.kind === "pdf" || String(file.extension || "").toLowerCase() === "pdf";
  const ext = String(file.extension || (isPdf ? "pdf" : "txt")).toLowerCase();
  const iconKind = isPdf ? "pdf" : CODE_EXTENSIONS.has(ext) ? "code" : "text";

  const card = document.createElement("article");
  card.className = `ai-agent-created-item ai-agent-created-file ai-agent-created-file--${iconKind}`;
  card.dir = "rtl";
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute("aria-label", `معاينة الملف ${file.filename || file.title || ""}`);

  const icon = document.createElement("span");
  icon.className = "ai-agent-created-item-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = FILE_KIND_ICONS[iconKind];

  const copy = document.createElement("div");
  copy.className = "ai-agent-created-item-copy";
  const title = document.createElement("h3");
  title.className = "ai-agent-created-item-title";
  title.dir = "auto";
  title.textContent = file.filename || file.title || "ملف";
  title.title = title.textContent;

  const sizeText = formatBytes(file.sizeBytes);
  const label = document.createElement("span");
  label.className = "ai-agent-created-item-label";
  label.textContent = [ext.toUpperCase(), sizeText, "معاينة"].filter(Boolean).join(" · ");
  copy.append(title, label);

  const actions = document.createElement("div");
  actions.className = "ai-agent-created-file-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "ai-agent-created-file-icon-btn";
  copyBtn.innerHTML = ICON_COPY;
  copyBtn.title = isPdf ? "نسخ Markdown" : "نسخ المحتوى";
  copyBtn.setAttribute("aria-label", copyBtn.title);
  copyBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void copyGeneratedFile(file, copyBtn);
  });

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "ai-agent-created-file-icon-btn";
  downloadBtn.innerHTML = ICON_DOWNLOAD;
  downloadBtn.title = "تحميل الملف";
  downloadBtn.setAttribute("aria-label", "تحميل الملف");
  downloadBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    downloadGeneratedFile(file);
  });

  actions.append(copyBtn, downloadBtn);
  if (isPdf) {
    const quizBtn = document.createElement("button");
    quizBtn.type = "button";
    quizBtn.className = "ai-agent-created-file-quiz";
    quizBtn.textContent = "أنشئ امتحان";
    quizBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      quizBtn.dispatchEvent(new CustomEvent("aiagent:make-quiz", { bubbles: true, detail: { filename: file.filename } }));
    });
    quizBtn.addEventListener("keydown", (e) => e.stopPropagation());
    actions.append(quizBtn);
  }
  card.append(icon, copy, actions);

  const openPreview = () => {
    const anchor = card.closest(".ai-agent-panel") || card;
    openGeneratedFilePreview(anchor, file, { returnFocus: card });
  };
  card.addEventListener("click", openPreview);
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openPreview();
    }
  });

  return card;
}

/** `lang: "en"` is the wording the MODEL reads (the wire); the default Arabic one is for people (chat export). */
export function resultCardModelSummary(value, options = {}) {
  if (platformItemCardModelSummary(value, options) !== value) return platformItemCardModelSummary(value, options);
  if (flashcardDeckModelSummary(value, options) !== value) return flashcardDeckModelSummary(value, options);
  return generatedFileModelSummary(value, options);
}

export function renderResultCard(value) {
  return renderPlatformItemCard(value) || renderFlashcardDeck(value) || renderGeneratedFileCard(value);
}

/** What the MODEL reads for a tool result: card results (item, flashcards, file, creator) become one English line. */
export function toolResultForModel(value) {
  return creatorCardModelSummary(resultCardModelSummary(value, { lang: "en" }), { lang: "en" });
}
