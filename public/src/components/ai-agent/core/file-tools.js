// =============================================================================
// public/src/components/ai-agent/core/file-tools.js
// Pure (DOM-free) handlers for standalone file & PDF creation tools.
// =============================================================================

import { lintMarkdown } from "./lesson-lint.js";
import { createGeneratedFileCardResult, GENERATED_FILE_CARD_PREFIX } from "../ai-agent-result-cards.js";
import { formatCompactDiff } from "./compact-diff.js";

const MAX_TEXT_FILE_BYTES = 500 * 1024;
const MAX_PDF_MARKDOWN_BYTES = 200 * 1024;
const BINARY_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff",
  "mp3", "wav", "ogg", "m4a", "mp4", "webm", "mov", "avi",
  "zip", "rar", "7z", "tar", "gz", "exe", "dll", "so", "bin",
  "wasm", "ttf", "otf", "woff", "woff2", "docx", "xlsx", "pptx",
]);

const TEXT_MIME_BY_EXT = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  ts: "text/typescript",
  tsx: "text/tsx",
  jsx: "text/jsx",
  py: "text/x-python",
  m: "text/x-matlab",
  cpp: "text/x-c++src",
  cc: "text/x-c++src",
  c: "text/x-csrc",
  h: "text/x-chdr",
  hpp: "text/x-c++hdr",
  java: "text/x-java-source",
  json: "application/json",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  xml: "application/xml",
  svg: "image/svg+xml",
  sql: "application/sql",
  yaml: "text/yaml",
  yml: "text/yaml",
  sh: "text/x-shellscript",
  ps1: "text/plain",
  tex: "application/x-tex",
  ini: "text/plain",
  env: "text/plain",
  log: "text/plain",
};

export function sanitizeGeneratedFilename(rawName, fallback = "file.txt") {
  const cleaned = String(rawName || "")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .replace(/\.{2,}/g, ".")
    .trim();
  return cleaned || fallback;
}

export function extractFileExtension(filename) {
  const match = /\.([a-z0-9]{1,12})$/i.exec(String(filename || ""));
  return match ? match[1].toLowerCase() : "";
}

/**
 * Client handler for create_file tool.
 * @param {{name: string, input: object}} toolCall
 * @returns {Promise<string>}
 */
export async function handleCreateFileToolCall(toolCall) {
  const input = toolCall?.input || {};
  const filename = sanitizeGeneratedFilename(input.filename, "notes.txt");
  const extension = extractFileExtension(filename);

  if (extension === "pdf") {
    const err = new Error("create_file cannot create .pdf files directly.");
    err.agentMessage = "Use create_pdf (not create_file) to generate .pdf documents.";
    err.userMessage = "لإنشاء ملف PDF، يجب استخدام أداة إنشاء PDF المخصصة.";
    throw err;
  }

  if (extension && BINARY_EXTENSIONS.has(extension)) {
    const err = new Error(`Unsupported binary extension: .${extension}`);
    err.agentMessage = `create_file only supports text-based files; '.${extension}' is a binary format.`;
    err.userMessage = `صيغة .${extension} غير مدعومة كملف نصي.`;
    throw err;
  }

  if (typeof input.content !== "string") {
    const err = new Error("create_file: 'content' must be a string.");
    err.agentMessage = "Missing 'content' string for create_file.";
    err.userMessage = "محتوى الملف مطلوب.";
    throw err;
  }

  const content = input.content;
  const sizeBytes = new Blob([content]).size;
  if (sizeBytes > MAX_TEXT_FILE_BYTES) {
    const err = new Error(`File exceeds ${MAX_TEXT_FILE_BYTES} bytes.`);
    err.agentMessage = `File size (${sizeBytes} bytes) exceeds the 500 KB limit.`;
    err.userMessage = "حجم الملف يتجاوز الحد الأقصى المسموح به (500 كيلوبايت).";
    throw err;
  }

  const mimeType = TEXT_MIME_BY_EXT[extension] || "text/plain";
  const title = String(input.title || "").trim() || filename;
  const language = String(input.language || "").trim().toLowerCase() || extension || "text";

  return createGeneratedFileCardResult({
    kind: "text",
    filename,
    title,
    mimeType,
    extension: extension || "txt",
    language,
    sizeBytes,
    content,
  });
}

/**
 * Client handler for create_pdf tool.
 * @param {{name: string, input: object}} toolCall
 * @param {{ apiUrl?: string }} [opts]
 * @returns {Promise<string>}
 */
export async function handleCreatePdfToolCall(toolCall, { apiUrl = "/api/ai-agent/chat" } = {}) {
  const input = toolCall?.input || {};
  const markdown = typeof input.markdown === "string" ? input.markdown : "";
  if (!markdown.trim()) {
    const err = new Error("create_pdf: 'markdown' is required.");
    err.agentMessage = "Missing 'markdown' content for create_pdf.";
    err.userMessage = "محتوى Markdown مطلوب لإنشاء ملف PDF.";
    throw err;
  }

  const mdBytes = new Blob([markdown]).size;
  if (mdBytes > MAX_PDF_MARKDOWN_BYTES) {
    const err = new Error(`Markdown exceeds ${MAX_PDF_MARKDOWN_BYTES} bytes.`);
    err.agentMessage = "Markdown content exceeds the 200 KB limit for PDF generation.";
    err.userMessage = "محتوى الملف يتجاوز الحد الأقصى المسموح به (200 كيلوبايت).";
    throw err;
  }

  let filename = sanitizeGeneratedFilename(input.filename || input.title || "document.pdf", "document.pdf");
  if (!filename.toLowerCase().endsWith(".pdf")) filename = `${filename}.pdf`;
  const title = String(input.title || filename.replace(/\.pdf$/i, "")).trim();
  const direction = ["auto", "rtl", "ltr"].includes(input.direction) ? input.direction : "auto";
  const theme = input.theme === "dark" ? "dark" : "light";

  const endpoint = typeof apiUrl === "function"
    ? apiUrl("/api/ai-agent/chat")
    : (apiUrl || "/api/ai-agent/chat");

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "createPdf", title, filename, markdown, direction, theme }),
    });
  } catch (networkErr) {
    const msg = `تعذر الاتصال بالخادم لإنشاء ملف PDF (${networkErr?.message || "Network error"}).`;
    const err = new Error(msg);
    err.userMessage = msg;
    err.agentMessage = `PDF generation network error: ${networkErr?.message || "Network error"}`;
    throw err;
  }

  const rawText = await response.text().catch(() => "");
  let data = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = {};
  }

  if (!response.ok || !data?.base64) {
    const detail = data?.error || (rawText && rawText.length < 240 ? rawText.replace(/<[^>]+>/g, " ").trim() : "") || `HTTP ${response.status}`;
    const msg = detail.includes("PDF") ? detail : `تعذر إنشاء ملف PDF (${detail}).`;
    const err = new Error(msg);
    err.userMessage = msg;
    err.agentMessage = `PDF generation failed (${response.status}): ${detail}`;
    throw err;
  }

  const lintWarnings = lintMarkdown(markdown).slice(0, 6);
  return createGeneratedFileCardResult({
    kind: "pdf",
    filename: data.filename || filename,
    title: title || data.filename || filename,
    mimeType: "application/pdf",
    extension: "pdf",
    sizeBytes: Number(data.sizeBytes) || 0,
    base64: data.base64,
    sourceMarkdown: markdown,
    direction,
    theme,
    ...(lintWarnings.length ? { lintWarnings } : {}),
    ...(input.diffSummary ? { diffSummary: input.diffSummary } : {}),
  });
}

function fail(userMessage, agentMessage) {
  const err = new Error(userMessage);
  err.userMessage = userMessage;
  err.agentMessage = agentMessage;
  return err;
}

/** Every PDF of the chat in conversation order: attached by the user, or generated by create_pdf / edit_pdf. */
export function listChatPdfs(history = []) {
  return history.flatMap((m) => {
    const own = m?.attachments || [];
    const content = m?.content;
    if (typeof content !== "string" || !content.startsWith(GENERATED_FILE_CARD_PREFIX)) return own;
    try {
      const file = JSON.parse(content.slice(GENERATED_FILE_CARD_PREFIX.length));
      if (file.kind !== "pdf" || !file.base64) return own;
      return [...own, { name: file.filename, mimeType: "application/pdf", base64: file.base64 }];
    } catch {
      return own;
    }
  });
}

/** The newest generated PDF with this name in the conversation. */
function findPdf(history, filename) {
  const wanted = String(filename || "").toLowerCase().replace(/\.pdf$/, "");
  for (let i = (history?.length || 0) - 1; i >= 0; i -= 1) {
    const content = history[i]?.content;
    if (typeof content !== "string" || !content.startsWith(GENERATED_FILE_CARD_PREFIX)) continue;
    const file = JSON.parse(content.slice(GENERATED_FILE_CARD_PREFIX.length));
    if (file.kind === "pdf" && file.filename.toLowerCase().replace(/\.pdf$/, "") === wanted) return file;
  }
  return null;
}

export async function handleEditPdfToolCall(toolCall, opts = {}) {
  const { filename, edits } = toolCall?.input || {};
  const file = findPdf(opts.history ?? opts.ctx?.history, filename);
  if (!file?.sourceMarkdown) {
    throw fail("لم يتم العثور على ملف PDF المطلوب تعديله.", `No generated PDF named "${filename}" in this conversation. Use create_pdf.`);
  }
  if (!Array.isArray(edits) || !edits.length) throw fail("لا توجد تعديلات.", "'edits' must be a non-empty array.");
  const beforeMarkdown = file.sourceMarkdown;
  let markdown = beforeMarkdown;
  for (const { old_str: oldStr, new_str: newStr = "" } of edits) {
    const parts = oldStr ? markdown.split(oldStr) : [];
    if (parts.length !== 2) {
      throw fail("تعذر تطبيق التعديل على الملف.", `old_str must occur exactly once (found ${Math.max(0, parts.length - 1)}): ${String(oldStr).slice(0, 80)}`);
    }
    markdown = parts.join(String(newStr));
  }
  const diffSummary = formatCompactDiff(beforeMarkdown, markdown, 18);
  const { title, direction, theme } = file;
  return handleCreatePdfToolCall({ input: { filename: file.filename, title, direction, theme, markdown, diffSummary } }, opts);
}

/**
 * Handles built-in file tools centrally so every page gets them automatically.
 * Returns null if the tool is not a built-in file tool.
 */
export function handleBuiltinFileToolCall(toolCall, opts = {}) {
  if (toolCall?.name === "create_file") return handleCreateFileToolCall(toolCall);
  if (toolCall?.name === "edit_pdf") return handleEditPdfToolCall(toolCall, opts);
  if (toolCall?.name === "create_pdf") return handleCreatePdfToolCall(toolCall, opts);
  return null;
}
