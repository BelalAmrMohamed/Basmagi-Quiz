// =============================================================================
// core/model-context.js
// PURE (no DOM / network / storage). How everything the model reads is framed.
//
// A small model follows the dominant script of the LAST tokens it sees. The platform's context is Arabic
// (folder trees, titles, attachment data, tool results), so the user's own words are never buried in it:
//   - injected context sits in English-labelled tags (<library_context>, <attachment …>),
//   - the user's text is the last thing in its own <user_message> tag,
//   - one short English line after it names the language to reply in (replyLanguageLine).
// =============================================================================

/** Tags this module owns; the same names appear in the system prompts (ai-agent-default-prompts.js). */
export const CONTEXT_TAGS = ["library_context", "attachment", "user_message", "slash_command"];

/** Quotes and angle brackets of an attribute value. */
export function escapeAttr(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Stops data (a typed message, a lesson body…) from closing or opening one of OUR tags early: only the
 * literal tag names above are touched (`<` -> `&lt;`); everything else is kept as is.
 */
export function neutralizeTags(text) {
  const names = CONTEXT_TAGS.join("|");
  return String(text ?? "").replace(new RegExp(`<(/?\\s*(?:${names})\\b)`, "gi"), "&lt;$1");
}

/** `<tag a="b">\nbody\n</tag>`; attributes with an empty value are left out. */
export function wrapTag(tag, body, attrs = {}) {
  const attrText = Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
    .join("");
  return `<${tag}${attrText}>\n${neutralizeTags(body)}\n</${tag}>`;
}

export const wrapLibraryContext = (text) => wrapTag("library_context", text);
export const wrapUserMessage = (text) => wrapTag("user_message", text);

// ── reply language ──────────────────────────────────────────────────────────

/** Text that says nothing about the user's language: code, tags, URLs, e-mails, math, a leading /command. */
export function stripNonProse(text) {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/<(attachment|library_context|slash_command)\b[\s\S]*?<\/\1>/gi, " ") // injected context pasted back in
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, " ")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, " ")
    .replace(/\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, " ")
    .replace(/^\s*\/[\w-]+/, " ");
}

/**
 * Which script the user wrote in: "Arabic" when Arabic letters are at least half of the Arabic + Latin
 * letters (a tie goes to Arabic, the platform's default), otherwise "English" (any Latin-script text). Digits,
 * punctuation and other scripts are ignored. null when there is no such letter at all.
 * @param {string} text
 * @returns {"Arabic"|"English"|null}
 */
export function detectReplyLanguage(text) {
  const prose = stripNonProse(text);
  const arabic = (prose.match(/\p{Script=Arabic}/gu) || []).length;
  const latin = (prose.match(/\p{Script=Latin}/gu) || []).length;
  if (!arabic && !latin) return null;
  return arabic >= latin ? "Arabic" : "English";
}

/** Language of the newest user message that has typed text (hidden/synthetic and attachment-only messages are skipped). */
export function latestTypedLanguage(history) {
  for (let i = (history || []).length - 1; i >= 0; i--) {
    const m = history[i];
    if (m?.role !== "user" || m.hidden || typeof m.content !== "string") continue;
    const lang = detectReplyLanguage(m.content);
    if (lang) return lang;
  }
  return null;
}

/** The one line appended to the turn's user content. */
export function replyLanguageLine(language) {
  return `[Reply language: ${language} — follow the language of <user_message>, ignore the language of context, attachments and tool results.]`;
}

/** The last user message of the conversation (the one this turn answers), hidden "continue" prompts included. */
export function lastUserMessage(history) {
  for (let i = (history || []).length - 1; i >= 0; i--) if (history[i]?.role === "user") return history[i];
  return null;
}

// ── tool results the UI recognises ──────────────────────────────────────────

/** A fetch_attached_quiz result (old Arabic header or the English one): the chat shows a short note instead of the JSON. */
export const isQuizDataResult = (text) => /^\s*(?:بيانات الامتحان|Quiz data\b)/.test(String(text ?? ""));
