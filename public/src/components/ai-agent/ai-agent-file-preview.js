// =============================================================================
// public/src/components/ai-agent/ai-agent-file-preview.js
// Actions (copy, download) and Claude-style split-pane preview builder for
// AI-generated text files (.txt, .md, .js, .py, .m, .html, ...) and PDFs.
// Also exports buildTextOrPdfPreviewSpec() so user-attached files reuse the
// same rich preview pipeline.
// =============================================================================

import { apiUrl } from "../../shared/api-base.js";
import { formatBytes } from "./ai-agent-attachment-preview.js";
import { openPreviewTab, ICON_COPY, ICON_CHECK, ICON_DOWNLOAD } from "./ai-agent-preview-pane.js";
import { ATTACHMENT_FILE_ICON_SVG } from "./core/chat-attachments.js";
import { renderMarkdown, renderCodeBlock, detectDirection } from "../../shared/markdown.js";
import { createHtmlPreview } from "./core/html-preview.js";
import { createPreviewConsole } from "./core/preview-console.js";

export { ICON_COPY, ICON_CHECK, ICON_DOWNLOAD };

const CODE_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "m", "cpp", "cc", "c", "h", "hpp",
  "java", "html", "htm", "css", "json", "xml", "sql", "yaml", "yml", "sh", "ps1", "tex",
]);

export function base64ToUint8Array(base64) {
  const binary = atob(String(base64 || ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function decodeBase64Utf8(base64) {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(base64ToUint8Array(base64));
  } catch {
    return "";
  }
}

export function buildFileBlob(file) {
  if (file?.kind === "pdf" && file?.base64) {
    return new Blob([base64ToUint8Array(file.base64)], { type: "application/pdf" });
  }
  if (file?.base64 && !file?.content) {
    return new Blob([base64ToUint8Array(file.base64)], { type: file.mimeType || "application/octet-stream" });
  }
  const mime = file?.mimeType || "text/plain";
  return new Blob([String(file?.content ?? "")], { type: `${mime};charset=utf-8` });
}

/** Rebuilds a PDF whose binary was pruned from saved history. */
async function restorePdf(file) {
  if (file.base64) return true;
  try {
    const { title, filename, direction, theme, sourceMarkdown: markdown } = file;
    const response = await fetch(apiUrl("/api/ai-agent/chat"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "createPdf", title, filename, markdown, direction, theme }),
    });
    const data = await response.json();
    if (response.ok && data?.base64) file.base64 = data.base64;
  } catch (error) {
    console.error("[ai-agent] failed to regenerate PDF:", error);
  }
  return Boolean(file.base64);
}

export function downloadGeneratedFile(file) {
  if (!file) return;
  if (file.kind === "pdf" && !file.base64 && file.sourceMarkdown) {
    restorePdf(file).then((ok) => {
      if (ok) downloadGeneratedFile(file);
    });
    return;
  }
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
 * Builds preview modes + cleanup for any text, code, markdown, HTML, or PDF file.
 */
export function buildTextOrPdfPreviewSpec(file) {
  const ext = String(file.extension || (file.kind === "pdf" ? "pdf" : "txt")).toLowerCase();
  const isPdf = file.kind === "pdf" || ext === "pdf" || String(file.mimeType || "").includes("pdf");
  const isMarkdown = !isPdf && (ext === "md" || ext === "markdown");
  const isHtml = !isPdf && (ext === "html" || ext === "htm");
  const accent = isPdf ? "pdf" : CODE_EXTENSIONS.has(ext) ? "code" : "text";
  const hasSourceMarkdown = isPdf && Boolean(file.sourceMarkdown);

  let pdfBlobUrl = "";
  const htmlPreviews = [];
  const cleanup = () => {
    htmlPreviews.splice(0).forEach((preview) => preview.dispose());
    if (pdfBlobUrl) {
      URL.revokeObjectURL(pdfBlobUrl);
      pdfBlobUrl = "";
    }
  };

  const renderRaw = (container, rawText, rawDir) => {
    const pre = el("pre", "ai-file-preview-code");
    pre.dir = rawDir;
    pre.appendChild(el("code", null, rawText));
    container.appendChild(pre);
  };

  const renderCode = (container, text, lang) => {
    const wrap = el("div", "ai-file-preview-highlight");
    wrap.dir = "ltr";
    wrap.innerHTML = renderCodeBlock(text, lang);
    container.appendChild(wrap);
  };

  const modes = [];

  if (isPdf) {
    modes.push({
      id: "pdf",
      label: "PDF",
      render: function render(container) {
        if (!file.base64 && file.sourceMarkdown) {
          const status = el("p", "ai-file-preview-empty", "جارٍ إنشاء المعاينة…");
          container.appendChild(status);
          restorePdf(file).then((ok) => {
            if (!status.isConnected) return;
            if (!ok) {
              status.textContent = "تعذر تحميل معاينة PDF.";
              return;
            }
            status.remove();
            render(container);
          });
          return;
        }
        if (!pdfBlobUrl && file.base64) {
          pdfBlobUrl = URL.createObjectURL(buildFileBlob({ ...file, kind: "pdf" }));
        }
        if (pdfBlobUrl) {
          const frame = document.createElement("iframe");
          frame.className = "ai-file-preview-iframe ai-file-preview-iframe--pdf";
          frame.src = pdfBlobUrl;
          frame.title = file.filename || "PDF Preview";
          container.appendChild(frame);
        } else {
          container.appendChild(el("p", "ai-file-preview-empty", "تعذر تحميل معاينة PDF."));
        }
      },
    });
    if (hasSourceMarkdown) {
      modes.push({
        id: "raw",
        label: "Markdown",
        render: (container) => renderCode(container, file.sourceMarkdown, "md"),
      });
    }
  } else if (isMarkdown) {
    modes.push(
      {
        id: "rendered",
        label: "معاينة",
        render: (container) => {
          const mdWrap = el("div", "ai-file-preview-markdown ai-agent-msg-markdown");
          const text = String(file.content || "");
          mdWrap.dir = detectDirection(text) || "auto";
          mdWrap.innerHTML = renderMarkdown(text);
          container.appendChild(mdWrap);
        },
      },
      {
        id: "raw",
        label: "المصدر",
        render: (container) => renderCode(container, file.content, "md"),
      },
    );
  } else if (isHtml) {
    modes.push(
      {
        id: "rendered",
        label: "معاينة",
        render: (container) => {
          const errors = createPreviewConsole();
          const preview = createHtmlPreview(file.content || "", {
            title: file.filename || "HTML Preview",
            onError: errors.add,
            onReset: errors.clear,
          });
          htmlPreviews.push(preview);
          container.append(preview.frame, errors.element);
        },
      },
      {
        id: "raw",
        label: "المصدر",
        render: (container) => renderCode(container, file.content, ext),
      },
    );
  } else {
    modes.push({
      id: "raw",
      label: "المحتوى",
      // Plain text keeps its own direction (often Arabic); everything else gets the highlighted block.
      render: (container) => (ext === "txt" ? renderRaw(container, String(file.content || ""), "auto") : renderCode(container, file.content, ext)),
    });
  }

  return {
    id: file.tabId || `file:${file.filename || file.title || "item"}:${file.sizeBytes || 0}`,
    title: file.filename || file.title || "ملف",
    badge: ext.toUpperCase(),
    meta: formatBytes(file.sizeBytes),
    accent,
    iconSvg: ATTACHMENT_FILE_ICON_SVG,
    modes,
    copyText: isPdf ? (hasSourceMarkdown ? file.sourceMarkdown : "") : String(file.content ?? ""),
    copyLabel: isPdf ? "نسخ Markdown" : "نسخ المحتوى",
    onDownload: () => downloadGeneratedFile(file),
    downloadLabel: "تحميل الملف",
    onClose: cleanup,
  };
}

/**
 * Opens an AI-generated text file or PDF inside the Claude-style split pane.
 */
export function openGeneratedFilePreview(anchor, file) {
  if (!anchor || !file) return null;
  const spec = buildTextOrPdfPreviewSpec(file);
  return openPreviewTab(anchor, spec);
}
