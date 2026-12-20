// =============================================================================
// public/src/components/ai-agent/ai-agent-attachment-preview.js
// Claude-style split-pane preview for ALL user attachments:
//   - image files: contain-fitted preview + dimensions + Download
//   - PDF / text / code / markdown / HTML files: rich document/code preview + Copy + Download
//   - notebooks: rendered markdown & code cells + JSON toggle + Open
//   - quizzes: questions, options, correct markers, explanations + JSON toggle + Open
//   - lessons: sections, markdown blocks, embedded questions + JSON toggle + Open
//   - folders & courses: hierarchical tree of subfolders/items + JSON toggle
//   - YouTube videos & playlists: metadata + video list + Open
// All text goes in through textContent; only static icon strings & renderMarkdown output use innerHTML.
// =============================================================================

import { ATTACHMENT_KIND_LABEL_AR, iconForAttachment, labelForAttachment } from "./core/chat-attachments.js";
import { isYoutubeAttachment, formatDuration } from "./core/youtube-attachment.js";
import { nodeToAttachment } from "./core/platform-attachment.js";
import { canRefreshAttachment, hydrationNote } from "./core/attachment-refs.js";
import { pick } from "./core/ui-strings.js";
import { openPreviewTab } from "./ai-agent-preview-pane.js";
import {
  buildTextOrPdfPreviewSpec,
  decodeBase64Utf8,
  downloadGeneratedFile,
} from "./ai-agent-file-preview.js";
import { renderMarkdown, detectDirection } from "../../shared/markdown.js";

const svg = (body, size = 18, sw = 2) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
const ICON_IMAGE = svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>', 18);

const OPEN_LABEL = {
  quiz: "افتح الامتحان", lesson: "افتح الدرس", notebook: "افتح الدفتر",
  youtube_video: "شغّل الفيديو", youtube_playlist: "افتح القائمة",
};

const TEXT_FILE_EXTS = new Set([
  "txt", "md", "markdown", "html", "htm", "css", "js", "mjs", "cjs", "ts", "tsx", "jsx",
  "py", "m", "cpp", "cc", "c", "h", "hpp", "java", "json", "csv", "tsv", "xml", "svg",
  "sql", "yaml", "yml", "sh", "ps1", "tex", "ini", "env", "log",
]);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function isImageAttachment(att) {
  return att?.kind === "file" && String(att.mimeType || "").startsWith("image/") && !!att.base64;
}

function isPdfAttachment(att) {
  const ext = /\.([a-z0-9]{1,12})$/i.exec(String(att?.name || ""))?.[1]?.toLowerCase() || "";
  return att?.kind === "file" && (String(att.mimeType || "").includes("pdf") || ext === "pdf");
}

function isTextAttachment(att) {
  if (att?.kind !== "file") return false;
  const mime = String(att.mimeType || "").toLowerCase();
  const ext = /\.([a-z0-9]{1,12})$/i.exec(String(att.name || ""))?.[1]?.toLowerCase() || "";
  return mime.startsWith("text/") || mime === "application/json" || mime === "application/xml" || TEXT_FILE_EXTS.has(ext);
}

function kindKey(att) {
  if (isYoutubeAttachment(att)) return att.itemType === "youtube_playlist" ? "youtube_playlist" : "youtube_video";
  if (att.kind === "file") return isImageAttachment(att) ? "image" : "file";
  if (att.itemType === "notebook") return "notebook";
  return att.kind || "file";
}

function kindLabel(att, key) {
  if (key === "image") return "صورة";
  return ATTACHMENT_KIND_LABEL_AR[att.itemType] || ATTACHMENT_KIND_LABEL_AR[att.kind] || "مرفق";
}

function base64Bytes(b64) {
  if (typeof b64 !== "string" || !b64) return null;
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "image/png" -> "PNG", "application/pdf" -> "PDF", falls back to the file extension. */
export function friendlyType(att) {
  const mime = String(att.mimeType || "");
  const sub = mime.split("/")[1]?.split(/[;+]/)[0];
  if (sub && !/^(octet-stream|plain|x-)/i.test(sub)) return sub.toUpperCase();
  const ext = /\.([a-z0-9]{1,6})$/i.exec(String(att.name || ""))?.[1];
  return (ext || mime.split("/")[0] || "ملف").toUpperCase();
}

function formatDate(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  try { return d.toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" }); } catch { return ""; }
}

/** "label: value — label: value" (how the attach launcher writes summaries) -> [[label, value], …]; null otherwise. */
export function parseFacts(summary, { allowSingle = true } = {}) {
  const parts = String(summary || "").split(/\s+—\s+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length || (!allowSingle && parts.length < 2)) return null;
  const facts = [];
  for (const part of parts) {
    const m = /^([^:：\n]{1,28})[:：]\s*([\s\S]+)$/.exec(part);
    if (!m) return null;
    facts.push([m[1].trim(), m[2].trim()]);
  }
  return facts;
}

function safeExternalUrl(url) {
  try {
    const u = new URL(String(url || ""));
    const host = u.hostname.toLowerCase();
    const ok = u.protocol === "https:" && (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be");
    return ok ? u.toString() : "";
  } catch {
    return "";
  }
}

/** Where "open" goes for quiz / lesson / notebook (local items live behind ?type=user). */
export function pageHrefFor(att) {
  if (!att?.id) return "";
  const id = encodeURIComponent(att.id);
  const suffix = att.source === "platform" ? "" : "?type=user";
  if (att.itemType === "notebook") return `/notebook/${id}${suffix}`;
  if (att.kind === "quiz") return `/quiz/${id}${suffix}`;
  if (att.kind === "lesson") return `/lesson/${id}${suffix}`;
  return "";
}

async function openYoutubeWindow(att) {
  try {
    const { findLibraryItem } = await import("../../features/home/youtube-library.js");
    const entry = att.id ? findLibraryItem(att.id) : null;
    if (!entry) return false;
    if (att.itemType === "youtube_playlist") {
      const { openYoutubePlaylistWindow } = await import("../../features/home/youtube-playlist-window.js");
      openYoutubePlaylistWindow(entry);
    } else {
      const { openYoutubeVideoPlayer } = await import("../../features/home/youtube-player-window.js");
      openYoutubeVideoPlayer(entry);
    }
    return true;
  } catch (err) {
    console.error("[ai-agent] failed to open YouTube attachment", err);
    return false;
  }
}

function factsList(rows) {
  const dl = el("dl", "ai-att-facts");
  for (const [label, value] of rows) {
    if (!value) continue;
    const row = el("div", "ai-att-fact");
    const dt = el("dt", null, label);
    const dd = el("dd", null, String(value));
    dd.dir = "auto";
    row.append(dt, dd);
    dl.appendChild(row);
  }
  return dl.childElementCount ? dl : null;
}

function textBlock(title, text) {
  const section = el("section", "ai-att-text");
  section.appendChild(el("h3", "ai-att-text-title", title));
  const p = el("p", "ai-att-text-body", text);
  p.dir = "auto";
  section.appendChild(p);
  return section;
}

function renderJsonStage(container, payload) {
  const pre = el("pre", "ai-file-preview-code");
  pre.dir = "ltr";
  pre.appendChild(el("code", null, JSON.stringify(payload, null, 2)));
  container.appendChild(pre);
}

function buildPrimaryAction(att, key) {
  const openLabel = OPEN_LABEL[key];
  if (!openLabel) return null;
  const href = isYoutubeAttachment(att) ? "" : pageHrefFor(att);
  if (!href && !isYoutubeAttachment(att)) return null;
  return {
    label: openLabel,
    onClick: async (btn) => {
      if (href) { window.location.href = href; return; }
      btn.disabled = true;
      const opened = await openYoutubeWindow(att);
      if (opened) return;
      const external = safeExternalUrl(att.payload?.url);
      if (external) { window.open(external, "_blank", "noopener,noreferrer"); return; }
      btn.disabled = false;
    },
  };
}

function renderNotebookPreview(container, att) {
  const nb = att.payload?.content || att.payload || {};
  const cells = Array.isArray(nb.cells) ? nb.cells : [];
  const wrap = el("div", "ai-att-doc");
  wrap.dir = "rtl";

  if (att.payload?.description || nb.description) {
    wrap.appendChild(textBlock("الوصف", att.payload?.description || nb.description));
  }
  if (!cells.length) {
    wrap.appendChild(el("p", "ai-file-preview-empty", att.summary || "لا توجد خلايا متاحة للعرض."));
    container.appendChild(wrap);
    return;
  }

  const runtime = nb.runtime === "cpp" ? "C++17" : "MATLAB";
  cells.forEach((cell, idx) => {
    const card = el("section", `ai-att-cell ai-att-cell--${cell.type === "code" ? "code" : "md"}`);
    const head = el("div", "ai-att-cell-head");
    head.append(
      el("span", "ai-att-cell-num", `#${cell.n || idx + 1}`),
      el("span", "ai-att-cell-kind", cell.type === "code" ? runtime : "Markdown"),
    );
    if (cell.challenge) head.appendChild(el("span", "ai-att-cell-badge", "تحدي برمجي"));
    card.appendChild(head);

    if (cell.type === "code") {
      const pre = el("pre", "ai-file-preview-code");
      pre.dir = "ltr";
      pre.appendChild(el("code", null, String(cell.source || "")));
      card.appendChild(pre);
      if (cell.challenge?.expectedOutput) {
        const exp = el("div", "ai-att-cell-expected");
        exp.appendChild(el("span", null, "الناتج المتوقع:"));
        const outPre = el("pre", "ai-file-preview-code");
        outPre.dir = "ltr";
        outPre.appendChild(el("code", null, String(cell.challenge.expectedOutput)));
        exp.appendChild(outPre);
        card.appendChild(exp);
      }
    } else {
      const md = el("div", "ai-file-preview-markdown ai-agent-msg-markdown");
      const src = String(cell.source || "");
      md.dir = detectDirection(src) || "auto";
      md.innerHTML = renderMarkdown(src);
      card.appendChild(md);
    }
    wrap.appendChild(card);
  });

  container.appendChild(wrap);
}

function renderQuizPreview(container, att) {
  const questions = Array.isArray(att.payload?.questions) ? att.payload.questions : [];
  const wrap = el("div", "ai-att-doc");
  wrap.dir = "rtl";

  if (att.summary) wrap.appendChild(textBlock("ملخص الامتحان", att.summary));
  if (!questions.length) {
    wrap.appendChild(el("p", "ai-file-preview-empty", "لا توجد أسئلة متاحة للمعاينة."));
    container.appendChild(wrap);
    return;
  }

  questions.forEach((q, idx) => {
    const card = el("section", "ai-att-qcard");
    const kind = q.questionKind || (Array.isArray(q.options) && q.options.length ? "mcq" : "essay");
    const kindLabelText = kind === "complete" ? "أكمل" : kind === "essay" ? "مقالي" : q.multiSelect ? "اختيار متعدد" : "اختيار من متعدد";

    const head = el("div", "ai-att-cell-head");
    head.append(
      el("span", "ai-att-cell-num", `سؤال ${idx + 1}`),
      el("span", "ai-att-cell-kind", kindLabelText),
    );
    card.appendChild(head);

    const promptText = String(q.q || q.prompt || "");
    const promptEl = el("div", "ai-att-qcard-prompt ai-agent-msg-markdown");
    promptEl.dir = detectDirection(promptText) || "auto";
    promptEl.innerHTML = renderMarkdown(promptText);
    card.appendChild(promptEl);

    const options = Array.isArray(q.options) ? q.options : [];
    const correctSet = new Set(
      Array.isArray(q.correct) ? q.correct.map(Number)
        : Array.isArray(q.correctIndexes) ? q.correctIndexes.map(Number)
          : Number.isInteger(q.correctIndex) ? [q.correctIndex] : [],
    );

    if (options.length) {
      const ul = el("ul", "ai-att-qcard-opts");
      options.forEach((opt, optIdx) => {
        const li = el("li", `ai-att-qcard-opt${correctSet.has(optIdx) ? " is-correct" : ""}`);
        li.dir = "auto";
        li.textContent = String(opt);
        ul.appendChild(li);
      });
      card.appendChild(ul);
    } else if (q.modelAnswer || q.answer) {
      const ans = el("div", "ai-att-qcard-answer");
      ans.dir = "auto";
      ans.textContent = `الإجابة: ${q.modelAnswer || q.answer}`;
      card.appendChild(ans);
    }

    if (q.explanation) {
      const exp = el("div", "ai-att-qcard-exp");
      exp.dir = "auto";
      exp.textContent = `التفسير: ${q.explanation}`;
      card.appendChild(exp);
    }

    wrap.appendChild(card);
  });

  container.appendChild(wrap);
}

function renderLessonPreview(container, att) {
  const payload = att.payload || {};
  const content = payload.content || payload;
  const sections = Array.isArray(content?.sections) ? content.sections : [];
  const wrap = el("div", "ai-att-doc");
  wrap.dir = "rtl";

  if (payload.description || att.summary) {
    wrap.appendChild(textBlock("الوصف", payload.description || att.summary));
  }

  if (payload.passwordProtected && !sections.length) {
    wrap.appendChild(el("p", "ai-file-preview-empty", "هذا الدرس محمي بكلمة مرور."));
    container.appendChild(wrap);
    return;
  }

  if (!sections.length) {
    wrap.appendChild(el("p", "ai-file-preview-empty", "لا توجد أقسام محملة للمعاينة."));
    container.appendChild(wrap);
    return;
  }

  sections.forEach((sec, idx) => {
    const secEl = el("section", "ai-att-section");
    const h = el("h3", "ai-att-section-title", sec.title || `القسم ${idx + 1}`);
    h.dir = "auto";
    secEl.appendChild(h);

    const blocks = Array.isArray(sec.blocks) ? sec.blocks : (sec.content ? [{ type: "markdown", body: sec.content }] : []);
    blocks.forEach((block) => {
      if (block.type === "question") {
        const qBox = el("div", "ai-att-qcard");
        const qText = String(block.prompt || block.q || "");
        const p = el("div", "ai-att-qcard-prompt ai-agent-msg-markdown");
        p.dir = detectDirection(qText) || "auto";
        p.innerHTML = renderMarkdown(qText);
        qBox.appendChild(p);
        if (Array.isArray(block.options) && block.options.length) {
          const ul = el("ul", "ai-att-qcard-opts");
          block.options.forEach((opt, i) => {
            const isCorrect = Number(block.correctIndex) === i || (Array.isArray(block.correctIndexes) && block.correctIndexes.includes(i));
            const li = el("li", `ai-att-qcard-opt${isCorrect ? " is-correct" : ""}`, String(opt));
            li.dir = "auto";
            ul.appendChild(li);
          });
          qBox.appendChild(ul);
        }
        secEl.appendChild(qBox);
      } else {
        const mdText = String(block.body || block.markdown || block.text || "");
        if (!mdText) return;
        const md = el("div", "ai-file-preview-markdown ai-agent-msg-markdown");
        md.dir = detectDirection(mdText) || "auto";
        md.innerHTML = renderMarkdown(mdText);
        secEl.appendChild(md);
      }
    });

    wrap.appendChild(secEl);
  });

  container.appendChild(wrap);
}

/** Short per-kind label for a tree row ("12 سؤال", "5 أقسام", "9 خلية", "1:02:05", …); "" when there is none. */
function treeNodeMeta(node) {
  if (node.kind === "quiz") return Number.isFinite(node.questionCount) ? `${node.questionCount} سؤال` : "";
  if (node.kind === "lesson") return node.sectionCount ? `${node.sectionCount} قسم` : "";
  if (node.kind === "notebook") return node.cellCount ? `${node.cellCount} خلية` : "";
  if (node.kind === "youtube") {
    if (node.itemType === "youtube_playlist") return node.videoCount ? `${node.videoCount} فيديو` : "قائمة تشغيل";
    return node.duration || "";
  }
  return "";
}

function renderTreeNodes(nodes, depth = 0, onAttach = null) {
  const ul = el("ul", "ai-att-tree");
  ul.style.setProperty("--tree-depth", String(depth));
  for (const node of nodes || []) {
    const li = el("li", `ai-att-tree-item ai-att-tree-item--${node.kind || "item"}`);
    const row = el("div", "ai-att-tree-row");
    const icon = el("span", "ai-att-tree-icon");
    icon.innerHTML = iconForAttachment({ kind: node.kind === "notebook" ? "lesson" : (node.kind || "folder"), itemType: node.kind === "notebook" ? "notebook" : node.itemType });
    const title = el("span", "ai-att-tree-title", node.title || node.name || "بدون عنوان");
    title.dir = "auto";
    row.append(icon, title);
    const meta = treeNodeMeta(node);
    if (meta) {
      row.appendChild(el("span", "ai-att-tree-meta", meta));
    } else if (Array.isArray(node.children)) {
      row.appendChild(el("span", "ai-att-tree-meta", `${node.children.length} عنصر`));
    }
    // Leaves (quiz / lesson / notebook / YouTube) can be attached to the message on their own.
    const leafAttachment = onAttach ? nodeToAttachment(node) : null;
    if (leafAttachment) {
      const add = el("button", "ai-att-tree-attach", "＋ إرفاق");
      add.type = "button";
      add.title = "إرفاق هذا العنصر وحده بالرسالة";
      add.addEventListener("click", (e) => {
        e.stopPropagation();
        if (onAttach(leafAttachment)) { add.textContent = "✓ أُرفق"; add.disabled = true; }
      });
      row.appendChild(add);
    }
    li.appendChild(row);
    if (Array.isArray(node.children) && node.children.length) {
      li.appendChild(renderTreeNodes(node.children, depth + 1, onAttach));
    }
    ul.appendChild(li);
  }
  return ul;
}

function renderFolderOrCoursePreview(container, att, anchor = null) {
  // The chat panel listens for this event on its root (the anchor chip lives inside it).
  const onAttach = anchor
    ? (attachment) => {
      const event = new CustomEvent("ai-agent:attach-item", { bubbles: true, cancelable: true, detail: { attachment } });
      anchor.dispatchEvent(event);
      return event.defaultPrevented; // the panel calls preventDefault() once it took the item
    }
    : null;
  const wrap = el("div", "ai-att-doc");
  wrap.dir = "rtl";
  const facts = parseFacts(att.summary, { allowSingle: true });
  const origin = att.source === "platform" ? "المنصة" : att.source === "local" ? "محتواي" : "";
  const list = factsList([...(facts || []), ["المصدر", origin]]);
  if (list) wrap.appendChild(list);

  const tree = Array.isArray(att.payload?.tree) ? att.payload.tree : [];
  if (tree.length) {
    wrap.appendChild(el("h3", "ai-att-section-title", "المحتويات"));
    wrap.appendChild(renderTreeNodes(tree, 0, onAttach));
  } else if (!facts && att.summary) {
    wrap.appendChild(textBlock("التفاصيل", att.summary));
  }
  container.appendChild(wrap);
}

function renderYoutubePreview(container, att, key) {
  const wrap = el("div", "ai-att-doc");
  wrap.dir = "rtl";
  const p = att.payload || {};
  const origin = att.source === "platform" ? "المنصة" : att.source === "local" ? "محتواي" : "";
  const rows = [["القناة", p.channel]];
  if (key === "youtube_playlist") rows.push(["عدد الفيديوهات", p.videoCount ? String(p.videoCount) : ""]);
  else rows.push(["المدة", p.duration || formatDuration(p.durationSeconds) || ""]);
  rows.push(["تاريخ النشر", formatDate(p.publishedAt)], ["المصدر", origin]);
  const list = factsList(rows);
  if (list) wrap.appendChild(list);

  if (key === "youtube_playlist" && Array.isArray(p.videoTitles) && p.videoTitles.length) {
    const section = el("section", "ai-att-text");
    section.appendChild(el("h3", "ai-att-text-title", "فيديوهات القائمة"));
    const ol = el("ol", "ai-att-videos");
    p.videoTitles.slice(0, 20).forEach((t) => { const li = el("li", null, String(t)); li.dir = "auto"; ol.appendChild(li); });
    section.appendChild(ol);
    const rest = (p.videoCount || p.videoTitles.length) - Math.min(20, p.videoTitles.length);
    if (rest > 0) section.appendChild(el("p", "ai-att-more", `و${rest.toLocaleString("ar-EG")} فيديو آخر`));
    wrap.appendChild(section);
  }
  if (p.description) wrap.appendChild(textBlock("الوصف", p.description));
  container.appendChild(wrap);
}

/**
 * Opens any user attachment inside the Claude-style split preview pane.
 * @param {HTMLElement} anchor
 * @param {object} att
 */
/** A skeleton with a spinner for a preview whose item is still being restored. Keeps aria-busy for assistive tech. */
export function buildPreviewLoading() {
  const box = el("div", "ai-att-loading");
  box.setAttribute("role", "status");
  box.setAttribute("aria-busy", "true");
  const spinner = el("span", "ai-att-loading-spinner");
  spinner.setAttribute("aria-hidden", "true");
  box.append(spinner, el("span", "ai-att-loading-text", pick({ ar: "جارِ تحميل المحتوى…", en: "Loading content…" })));
  for (let i = 0; i < 3; i++) {
    const line = el("span", "ai-att-skeleton-line");
    line.setAttribute("aria-hidden", "true");
    box.appendChild(line);
  }
  return box;
}

/** "Refresh" for a restored folder/course: re-reads it from the library and redraws the preview. */
function buildRefreshButton(att, anchor, container, redraw) {
  const btn = el("button", "ai-att-refresh-btn", pick({ ar: "تحديث المحتوى", en: "Refresh content" }));
  btn.type = "button";
  const status = el("span", "ai-att-refresh-status");
  status.setAttribute("role", "status");
  const row = el("div", "ai-att-refresh");
  row.append(btn, status);
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    row.setAttribute("aria-busy", "true");
    const { status: result } = await anchor.refreshAttachment(att);
    row.removeAttribute("aria-busy");
    container.replaceChildren();
    redraw(container);
    const message = {
      updated: pick({ ar: "تم تحديث المحتوى.", en: "Content refreshed." }),
      unchanged: pick({ ar: "المحتوى محدّث بالفعل.", en: "Already up to date." }),
      missing: pick({ ar: "العنصر لم يعد متاحًا.", en: "This item is no longer available." }),
      failed: pick({ ar: "تعذّر التحديث. حاول مرة أخرى.", en: "Could not refresh. Try again." }),
    }[result];
    const fresh = container.querySelector?.(".ai-att-refresh-status");
    if (fresh && message) fresh.textContent = message;
  });
  return row;
}

export function openAttachmentPreview(anchor, att) {
  if (!anchor || !att) return null;
  const key = kindKey(att);
  const label = labelForAttachment(att) || "بدون عنوان";
  const tabId = `att:${key}:${att.id || label}:${att.sizeBytes || att.base64?.length || 0}`;

  // 1. User-attached image
  if (key === "image") {
    const sizeText = formatBytes(base64Bytes(att.base64));
    return openPreviewTab(anchor, {
      id: tabId,
      title: label,
      badge: friendlyType(att),
      meta: sizeText,
      accent: "image",
      iconSvg: ICON_IMAGE,
      modes: [
        {
          id: "image",
          label: "الصورة",
          render: (container) => {
            const figure = el("figure", "ai-att-figure ai-att-figure--pane");
            const img = document.createElement("img");
            img.className = "ai-att-image";
            img.alt = label;
            img.decoding = "async";
            img.src = `data:${att.mimeType};base64,${att.base64}`;
            const dims = el("figcaption", "ai-att-caption-meta", sizeText);
            img.addEventListener("load", () => {
              dims.textContent = [friendlyType(att), sizeText, `${img.naturalWidth}×${img.naturalHeight}`].filter(Boolean).join(" · ");
            }, { once: true });
            figure.append(img, dims);
            container.appendChild(figure);
          },
        },
      ],
      onDownload: () => downloadGeneratedFile({
        filename: label,
        mimeType: att.mimeType,
        base64: att.base64,
      }),
      downloadLabel: "تحميل الصورة",
    });
  }

  // 2. User-attached PDF file
  if (isPdfAttachment(att) && att.base64) {
    const spec = buildTextOrPdfPreviewSpec({
      tabId,
      kind: "pdf",
      filename: label,
      mimeType: "application/pdf",
      extension: "pdf",
      sizeBytes: base64Bytes(att.base64),
      base64: att.base64,
    });
    return openPreviewTab(anchor, spec);
  }

  // 3. User-attached text/code/markdown/HTML file
  if (isTextAttachment(att) && (att.base64 || typeof att.content === "string")) {
    const content = typeof att.content === "string" ? att.content : decodeBase64Utf8(att.base64);
    const ext = /\.([a-z0-9]{1,12})$/i.exec(String(att.name || ""))?.[1]?.toLowerCase() || "txt";
    const spec = buildTextOrPdfPreviewSpec({
      tabId,
      kind: "text",
      filename: label,
      mimeType: att.mimeType || "text/plain",
      extension: ext,
      sizeBytes: base64Bytes(att.base64) ?? new Blob([content]).size,
      content,
    });
    return openPreviewTab(anchor, spec);
  }

  // 4. Other binary file attachment
  if (att.kind === "file") {
    const sizeText = formatBytes(base64Bytes(att.base64));
    return openPreviewTab(anchor, {
      id: tabId,
      title: label,
      badge: friendlyType(att),
      meta: sizeText,
      accent: "text",
      iconSvg: iconForAttachment(att),
      modes: [
        {
          id: "info",
          label: "التفاصيل",
          render: (container) => {
            const card = el("div", "ai-att-doc");
            card.dir = "rtl";
            const list = factsList([["الاسم", label], ["النوع", friendlyType(att)], ["الحجم", sizeText]]);
            if (list) card.appendChild(list);
            card.appendChild(el("p", "ai-file-preview-empty", "هذا النوع من الملفات غير قابل للمعاينة النصية المباشرة."));
            container.appendChild(card);
          },
        },
      ],
      ...(att.base64 ? {
        onDownload: () => downloadGeneratedFile({
          filename: label,
          mimeType: att.mimeType || "application/octet-stream",
          base64: att.base64,
        }),
        downloadLabel: "تحميل الملف",
      } : {}),
    });
  }

  // 5. Platform items: notebook, quiz, lesson, folder, course, youtube
  const primaryAction = buildPrimaryAction(att, key);
  const iconSvg = iconForAttachment(att.kind ? att : { kind: "file" });
  const badge = kindLabel(att, key);
  const payloadCopy = att.payload ? () => JSON.stringify(att.payload, null, 2) : null;

  const modes = [];
  if (key === "notebook") {
    modes.push({ id: "cells", label: "الخلايا", render: (c) => renderNotebookPreview(c, att) });
  } else if (key === "quiz") {
    modes.push({ id: "questions", label: "الأسئلة", render: (c) => renderQuizPreview(c, att) });
  } else if (key === "lesson") {
    modes.push({ id: "lesson", label: "المحتوى", render: (c) => renderLessonPreview(c, att) });
  } else if (key === "folder" || key === "course") {
    modes.push({ id: "tree", label: "المحتويات", render: (c) => renderFolderOrCoursePreview(c, att, anchor) });
  } else {
    modes.push({ id: "details", label: "التفاصيل", render: (c) => renderYoutubePreview(c, att, key) });
  }

  if (att.payload) {
    modes.push({ id: "json", label: "JSON", render: (c) => renderJsonStage(c, att.payload) });
  }

  // A saved chat whose item is gone, an old chat that could not be matched, or a failed lookup: say so above the
  // summary instead of showing an empty preview.
  // Every mode is wrapped once: while a restored item is still loading (att.previewLoading, set by the chat) it shows a
  // skeleton and draws itself when the load ends; the note / refresh button are read at draw time so they stay current.
  const canRefresh = canRefreshAttachment(att) && typeof anchor?.refreshAttachment === "function";
  modes.forEach((mode) => {
    const render = mode.render;
    const draw = (c) => {
      const note = hydrationNote(att);
      if (note) c.appendChild(el("p", "ai-file-preview-empty ai-att-hydration-note", note));
      if (canRefresh) c.appendChild(buildRefreshButton(att, anchor, c, draw));
      render(c);
    };
    mode.render = (c) => {
      if (!att.previewLoading) return draw(c);
      c.appendChild(buildPreviewLoading());
      att.previewLoading.then(() => { if (c.isConnected !== false) { c.replaceChildren(); draw(c); } });
    };
  });

  return openPreviewTab(anchor, {
    id: tabId,
    title: label,
    badge,
    meta: att.source === "platform" ? "المنصة" : att.source === "local" ? "محتواي" : "",
    accent: key,
    iconSvg,
    modes,
    copyText: payloadCopy,
    copyLabel: "نسخ البيانات (JSON)",
    primaryAction,
  });
}
