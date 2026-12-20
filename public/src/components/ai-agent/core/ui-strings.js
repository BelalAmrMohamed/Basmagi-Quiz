// =============================================================================
// core/ui-strings.js
// Tiny bilingual helper for new UI strings. The site is Arabic first; a page marked `lang="en"` (or dir="ltr")
// gets English. `pick({ ar, en })` never throws and falls back to Arabic.
// =============================================================================

/** "ar" | "en" for the current document. */
export function uiLang(doc = globalThis.document) {
  const root = doc?.documentElement;
  const lang = String(root?.lang || "").toLowerCase();
  if (lang) return lang.startsWith("ar") ? "ar" : "en";
  return root?.dir === "ltr" ? "en" : "ar";
}

/** @param {{ar: string, en: string}} strings */
export const pick = (strings, lang = uiLang()) => (lang === "en" ? strings.en ?? strings.ar : strings.ar ?? strings.en) ?? "";
