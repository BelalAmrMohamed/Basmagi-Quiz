// =============================================================================
// core/reply-language.js
// PURE. The reply-language setting: "Auto" (default, match the user's message), or an override the user chose
// (Arabic / English / a free-text language name). Stored as one short string; builds the line appended to the turn.
//
// Auto line (names no language):  [Reply language: same as <user_message> — ignore the language of context, attachments and tool results.]
// Override line:                  [Reply language: <name> — this is the user's setting and wins over the language of <user_message>; ignore the language of context, attachments and tool results.]
// =============================================================================

export const REPLY_LANGUAGE_AUTO = "auto";
export const REPLY_LANGUAGE_MAX_LENGTH = 40;

/** The presets of the setting; anything else is a free-text language name. */
export const REPLY_LANGUAGE_PRESETS = [
  { value: "auto", label: { ar: "تلقائي (مثل لغة رسالتي)", en: "Auto (match my message)" } },
  { value: "Arabic", label: { ar: "العربية", en: "Arabic" } },
  { value: "English", label: { ar: "الإنجليزية", en: "English" } },
];

/**
 * Cleans a stored / typed value: single line, no brackets or tag characters (it goes inside a [ ... ] line the model
 * reads), trimmed, capped. Empty, "auto" in any case, or garbage -> "auto".
 */
export function normalizeReplyLanguage(value) {
  const cleaned = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\[\]<>{}`"\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REPLY_LANGUAGE_MAX_LENGTH)
    .trim();
  if (!cleaned || cleaned.toLowerCase() === REPLY_LANGUAGE_AUTO) return REPLY_LANGUAGE_AUTO;
  return cleaned;
}

export const isReplyLanguageOverride = (value) => normalizeReplyLanguage(value) !== REPLY_LANGUAGE_AUTO;

const AUTO_LINE = "[Reply language: same as <user_message> — ignore the language of context, attachments and tool results.]";

/** The line appended to the turn being answered. */
export function buildReplyLanguageLine(setting = REPLY_LANGUAGE_AUTO) {
  const name = normalizeReplyLanguage(setting);
  if (name === REPLY_LANGUAGE_AUTO) return AUTO_LINE;
  return `[Reply language: ${name} — this is the user's setting and wins over the language of <user_message>; ignore the language of context, attachments and tool results.]`;
}

/** Which preset (or "custom") a stored value is, for the settings control. */
export function replyLanguageChoice(value) {
  const name = normalizeReplyLanguage(value);
  const preset = REPLY_LANGUAGE_PRESETS.find((p) => p.value.toLowerCase() === name.toLowerCase());
  return preset ? preset.value : "custom";
}
