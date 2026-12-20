import { isQuizDataResult } from "./model-context.js";
import { groupTurnThinking } from "./thinking-turns.js";

/** Heading of the thinking entry in an export (Arabic UI; the exports are Arabic documents). */
export const EXPORT_THINKING_LABEL = "تفكير";

/** The thinking of a turn as one text: its steps in order, separated by a thin rule. */
export const joinThinkingParts = (parts) => (parts || []).map((p) => String(p ?? "").trim()).filter(Boolean).join("\n\n---\n\n");

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

export function createExportHelpers({ getHistory, creatorCardModelSummary, resultCardModelSummary }) {
  function extractQuizTitle(value) {
    if (!value || typeof value !== "object") return "امتحان";
    for (const key of ["title", "name", "quizTitle", "quizName"]) {
      if (typeof value[key] === "string" && value[key].trim()) return value[key].trim();
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") {
        const title = extractQuizTitle(child);
        if (title !== "امتحان") return title;
      }
    }
    return "امتحان";
  }

  function sanitizeToolOutput(content) {
    if (typeof content !== "string") return String(content ?? "");
    if (content.startsWith("[CREATOR_CARD]")) return creatorCardModelSummary(content);
    const resultSummary = resultCardModelSummary(content);
    if (resultSummary !== content) return resultSummary;
    const trimmed = content.trim();
    const looksLikeQuizPayload = isQuizDataResult(trimmed) ||
      (trimmed.startsWith("{") && /questions|quiz|امتحان/i.test(trimmed)) ||
      (trimmed.length > 800 && /questions|quiz|امتحان|أسئلة/i.test(trimmed));
    if (!looksLikeQuizPayload) return content;
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    const jsonCandidate = firstBrace >= 0 && lastBrace > firstBrace
      ? trimmed.slice(firstBrace, lastBrace + 1)
      : trimmed.replace(/^(?:بيانات الامتحان|Quiz data)\s*:?\s*/i, "");
    try { return `[تم الحصول على بيانات امتحان: ${extractQuizTitle(JSON.parse(jsonCandidate))}]`; }
    catch {
      const titleMatch = content.match(/(?:title|name|اسم الامتحان)\s*["'=:]+\s*([^,"'{}\n]+)/i);
      return `[تم الحصول على بيانات امتحان: ${titleMatch?.[1]?.trim() || "امتحان"}]`;
    }
  }

  /**
   * @param {{includeThinking?: boolean}} [options] includeThinking adds ONE entry per turn ({role: "thinking"}, all of the
   *   turn's steps) right where the display draws the turn's single block; off by default.
   */
  function getExportMessages({ includeThinking = false } = {}) {
    const history = getHistory();
    const groups = includeThinking ? groupTurnThinking(history) : null;
    const out = [];
    history.forEach((message, index) => {
      const group = groups?.get(index);
      const text = group ? joinThinkingParts(group.parts) : "";
      if (text) out.push({ role: "thinking", content: text, thinkingMs: group.durationMs || undefined });
      out.push({
        role: message.role,
        type: message.type || undefined,
        toolName: message.toolName || undefined,
        content: message.type === "tool-result" ? sanitizeToolOutput(message.content) : String(message.content ?? ""),
      });
    });
    return out;
  }
  const labelFor = (message) => (message.role === "thinking" ? EXPORT_THINKING_LABEL : message.type === "tool-result" ? "النظام" : message.role === "user" ? "أنت" : "الباشــمبصمج");
  function getTranscript(options) {
    return getExportMessages(options).map((message) => {
      if (message.role === "thinking") return `💭 ${EXPORT_THINKING_LABEL}:\n${message.content.replace(/^/gm, "> ")}`;
      const label = message.type === "tool-result" ? "🔧 النظام" : message.role === "user" ? "أنت" : "الباشــمبصمج";
      return `${label}: ${message.content}`;
    }).join("\n\n");
  }
  function getHtmlExport(options) {
    const body = getExportMessages(options).map((message) =>
      message.role === "thinking"
        ? `<article class="thinking"><strong>${EXPORT_THINKING_LABEL}</strong><blockquote>${escapeHtml(message.content).replace(/\n/g, "<br>")}</blockquote></article>`
        : `<article><strong>${escapeHtml(labelFor(message))}</strong><p>${escapeHtml(message.content).replace(/\n/g, "<br>")}</p></article>`
    ).join("");
    return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>محادثة الباشــمبصمج</title><style>body{font:16px/1.8 sans-serif;max-width:800px;margin:40px auto;padding:0 20px;color:#1f2937}article{border-bottom:1px solid #ddd;padding:12px 0}strong{color:#2563eb}.thinking{color:#6b7280}.thinking blockquote{margin:6px 0;padding-inline-start:12px;border-inline-start:3px solid #d1d5db}</style><body>${body}</body></html>`;
  }
  function getJsonExport(options) { return JSON.stringify({ version: 1, messages: getExportMessages(options) }, null, 2); }
  return { extractQuizTitle, sanitizeToolOutput, getExportMessages, getTranscript, getHtmlExport, getJsonExport };
}
