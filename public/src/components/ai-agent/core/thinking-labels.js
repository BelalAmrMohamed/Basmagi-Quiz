// =============================================================================
// core/thinking-labels.js
// PURE. The texts of the thinking block: its label (live with elapsed seconds / finished / idle) and the number of a
// step in the divider between sections. `lang` is "ar" (rtl blocks) or "en" (ltr blocks).
// =============================================================================

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const arabicNumber = (n) => String(n).replace(/\d/g, (d) => ARABIC_DIGITS[Number(d)]);
const number = (n, lang) => (lang === "ar" ? arabicNumber(n) : String(n));

/** Whole seconds (floored) of a duration in ms; negative or invalid -> 0. */
export const wholeSeconds = (ms) => (Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0);

/**
 * @param {{lang: "ar"|"en", live?: boolean, ms?: number, liveMs?: number, showElapsed?: boolean}} state
 *   ms = total of the finished steps; liveMs = total including the step being thought right now.
 *   showElapsed false (reduced motion) keeps the live label static.
 */
export function thinkingLabel({ lang = "en", live = false, ms = 0, liveMs = 0, showElapsed = true } = {}) {
  if (live) {
    const secs = showElapsed ? wholeSeconds(liveMs) : 0;
    if (lang === "ar") return secs >= 1 ? `يفكر… ${number(secs, "ar")}ث` : "يفكر…";
    return secs >= 1 ? `Thinking… ${secs}s` : "Thinking…";
  }
  if (ms > 0) {
    const sec = Math.max(1, Math.round(ms / 1000));
    return lang === "ar" ? `فكّر لمدة ${number(sec, "ar")} ث` : `Thought for ${sec}s`;
  }
  return lang === "ar" ? "تفكير" : "Thinking";
}

/** "Step 2" / "الخطوة 2" — the divider before the n-th section (n starts at 1). */
export const stepLabel = (n, lang = "en") => (lang === "ar" ? `الخطوة ${n}` : `Step ${n}`);

/** The finished block that ran tools: "Thought for 6s · 2 tools", or just the tools when there was no thinking time. */
export function toolsLabel({ lang = "en", count, errors = 0, thought = "" }) {
  const ar = count === 1 ? "أداة واحدة" : count === 2 ? "أداتان" : count <= 10 ? `${number(count, "ar")} أدوات` : `${number(count, "ar")} أداة`;
  const tools = lang === "ar" ? ar : `${count} tool${count === 1 ? "" : "s"}`;
  const failed = errors ? (lang === "ar" ? ` · أخطاء: ${number(errors, "ar")}` : ` · ${errors} failed`) : "";
  return `${thought ? `${thought} · ${tools}` : lang === "ar" ? `استخدم ${tools}` : `Used ${tools}`}${failed}`;
}
