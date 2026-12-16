// =============================================================================
// public/src/components/ai-agent/ai-agent-file-preview.js
// Actions (copy, download) and in-window preview layer (openWindowLayer) for
// AI-generated text files (.txt, .md, .js, .py, .m, .html, ...) and PDFs.
// =============================================================================

import { openWindowLayer } from "./ai-agent-window.js";
import { formatBytes } from "./ai-agent-attachment-preview.js";
import { renderMarkdown, detectDirection } from "../../shared/markdown.js";

const svg = (body, size = 16, sw = 2) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

export const ICON_COPY = svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 16);
export const ICON_CHECK = svg('<path d="M20 6 9 17l-5-5"/>', 16, 2.25);
export const ICON_DOWNLOAD = svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', 16);
const ICON_CLOSE = svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', 18, 2.25);

export function base64ToUint8Array(base64) {
  const binary = atob(String(base64 || ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function buildFileBlob(file) {
  if (file?.kind === "pdf" && file?.base64) {
    return new Blob([base64ToUint8Array(file.base64)], { type: "application/pdf" });
  }
  const mime = file?.mimeType || "text/plain";
  return new Blob([String(file?.content ?? "")], { type: `${mime};charset=utf-8` });
}

export function downloadGeneratedFile(file) {
  if (!file) return;
  const blob = buildFileBlob(file);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.filename || (file.kind === "pdf" ? "document.pdf" : "file.txt");
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyGeneratedFile(file, buttonEl) {
  const text = file?.kind === "pdf" ? String(file?.sourceMarkdown ?? "") : String(file?.content ?? "");
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    if (buttonEl) {
      const prevHtml = buttonEl.dataset.prevHtml || buttonEl.innerHTML;
      buttonEl.dataset.prevHtml = prevHtml;
      buttonEl.innerHTML = ICON_CHECK;
      buttonEl.classList.add("is-copied");
      clearTimeout(buttonEl._copyTimer);
      buttonEl._copyTimer = setTimeout(() => {
        buttonEl.innerHTML = prevHtml;
        buttonEl.classList.remove("is-copied");
      }, 1500);
    }
    return true;
  } catch (err) {
    console.error("[ai-agent] failed to copy generated file", err);
    return false;
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/**
 * Opens an in-window preview layer for a generated text file or PDF.
 */
export function openGeneratedFilePreview(anchor, file, opts = {}) {
  if (!anchor || !file) return null;

  const ext = String(file.extension || (file.kind === "pdf" ? "pdf" : "txt")).toLowerCase();
  const isPdf = file.kind === "pdf" || ext === "pdf";
  const isMarkdown = !isPdf && (ext === "md" || ext === "markdown");
  const isHtml = !isPdf && (ext === "html" || ext === "htm");
  const hasToggle = isPdf || isMarkdown || isHtml;

  let mode = "rendered"; // "rendered" | "raw"
  let pdfBlobUrl = "";
  let layer = null;

  const cleanup = () => {
    if (pdfBlobUrl) {
      URL.revokeObjectURL(pdfBlobUrl);
      pdfBlobUrl = "";
    }
  };
  const close = () => {
    cleanup();
    layer?.close?.();
  };

  const root = el("div", "ai-file-preview");
  root.dir = "rtl";

  // ── Header ──
  const head = el("div", "ai-file-preview-head");
  const titleWrap = el("div", "ai-file-preview-title-wrap");
  const nameEl = el("h2", "ai-file-preview-name", file.filename || file.title || "ملف");
  nameEl.dir = "auto";
  const sizeText = formatBytes(file.sizeBytes);
  const metaEl = el("span", "ai-file-preview-meta", [ext.toUpperCase(), sizeText].filter(Boolean).join(" · "));
  titleWrap.append(nameEl, metaEl);

  const controls = el("div", "ai-file-preview-controls");

  let toggleBtn = null;
  if (hasToggle) {
    toggleBtn = el("button", "ai-file-preview-toggle");
    toggleBtn.type = "button";
    controls.appendChild(toggleBtn);
  }

  const copyBtn = el("button", "ai-file-preview-icon-btn");
  copyBtn.type = "button";
  copyBtn.innerHTML = ICON_COPY;
  copyBtn.title = isPdf ? "نسخ نص Markdown" : "نسخ المحتوى";
  copyBtn.setAttribute("aria-label", copyBtn.title);
  copyBtn.addEventListener("click", () => { void copyGeneratedFile(file, copyBtn); });

  const downloadBtn = el("button", "ai-file-preview-icon-btn");
  downloadBtn.type = "button";
  downloadBtn.innerHTML = ICON_DOWNLOAD;
  downloadBtn.title = "تحميل الملف";
  downloadBtn.setAttribute("aria-label", "تحميل الملف");
  downloadBtn.addEventListener("click", () => downloadGeneratedFile(file));

  const closeBtn = el("button", "ai-file-preview-icon-btn ai-file-preview-close");
  closeBtn.type = "button";
  closeBtn.innerHTML = ICON_CLOSE;
  closeBtn.title = "إغلاق";
  closeBtn.setAttribute("aria-label", "إغلاق المعاينة");
  closeBtn.addEventListener("click", close);

  controls.append(copyBtn, downloadBtn, closeBtn);
  head.append(titleWrap, controls);

  // ── Body ──
  const body = el("div", "ai-file-preview-body");

  const renderBody = () => {
    body.innerHTML = "";
    if (toggleBtn) {
      if (isPdf) toggleBtn.textContent = mode === "rendered" ? "عرض Markdown" : "عرض PDF";
      else toggleBtn.textContent = mode === "rendered" ? "عرض المصدر" : "معاينة منسّقة";
    }

    if (isPdf && mode === "rendered") {
      if (!pdfBlobUrl && file.base64) {
        pdfBlobUrl = URL.createObjectURL(buildFileBlob(file));
      }
      if (pdfBlobUrl) {
        const frame = document.createElement("iframe");
        frame.className = "ai-file-preview-iframe ai-file-preview-iframe--pdf";
        frame.src = pdfBlobUrl;
        frame.title = file.filename || "PDF Preview";
        body.appendChild(frame);
      } else {
        body.appendChild(el("p", "ai-file-preview-empty", "تعذر تحميل معاينة PDF."));
      }
      return;
    }

    if (isMarkdown && mode === "rendered") {
      const mdWrap = el("div", "ai-file-preview-markdown ai-agent-msg-markdown");
      const text = String(file.content || "");
      mdWrap.dir = detectDirection(text) || "auto";
      mdWrap.innerHTML = renderMarkdown(text);
      body.appendChild(mdWrap);
      return;
    }

    if (isHtml && mode === "rendered") {
      const frame = document.createElement("iframe");
      frame.className = "ai-file-preview-iframe";
      frame.setAttribute("sandbox", "");
      frame.srcdoc = String(file.content || "");
      frame.title = file.filename || "HTML Preview";
      body.appendChild(frame);
      return;
    }

    // Raw text / code / source Markdown view
    const rawText = isPdf ? String(file.sourceMarkdown || "") : String(file.content || "");
    const pre = el("pre", "ai-file-preview-code");
    pre.dir = ext === "txt" || isPdf ? "auto" : "ltr";
    const code = el("code", null, rawText);
    pre.appendChild(code);
    body.appendChild(pre);
  };

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      mode = mode === "rendered" ? "raw" : "rendered";
      renderBody();
    });
  }

  renderBody();
  root.append(head, body);

  layer = openWindowLayer(anchor, {
    content: root,
    label: `معاينة الملف: ${file.filename || file.title || ""}`,
    variant: "pop",
    className: "aiw-layer--file-preview",
    initialFocus: closeBtn,
    returnFocus: opts.returnFocus,
    onClose: cleanup,
  });
  return layer;
}
