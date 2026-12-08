// ============================================================================
// public/src/shared/tts/voice-picker.js
// Ranks the device's speechSynthesis voices. Prefers neural ("Natural" /
// "Neural" / "Online") voices; Arabic: ar-SA (MSA) then ar-EG, male first when
// the name is a known male voice; English: en-US first. Pure functions over
// plain voice objects ({name, lang, voiceURI, localService}) so they can be
// unit tested without a browser.
// ============================================================================

const AR_RE = /^ar(?:[-_]|$)/i;
const EN_RE = /^en(?:[-_]|$)/i;
const NEURAL_RE = /natural|neural/i;
const ONLINE_RE = /online/i;
const ROBOTIC_RE = /espeak|festival|flite|pico/i;
// The Web Speech API has no gender field; these are well-known male voice names.
const MALE_NAMES = /\b(hamed|naayf|shakir|majed|maged|tarik|tarek|laith|fahed|salem|guy|andrew|brian|christopher|eric|roger|steffan|davis|jason|tony|ryan|thomas|daniel|alex|aaron|arthur|fred|oliver)\b/i;

export function isArabicVoice(v) { return AR_RE.test(v?.lang || ""); }
export function isEnglishVoice(v) { return EN_RE.test(v?.lang || ""); }

export function voiceQuality(v) {
  const name = v?.name || "";
  if (ROBOTIC_RE.test(name)) return "basic";
  if (NEURAL_RE.test(name)) return "natural";
  if (ONLINE_RE.test(name)) return "online";
  return "standard";
}

export function isLikelyMale(v) { return MALE_NAMES.test(v?.name || ""); }

/** Higher is better. */
export function scoreVoice(v, lang) {
  let s = 0;
  const l = v?.lang || "";
  const name = v?.name || "";
  if (NEURAL_RE.test(name)) s += 60;
  if (ONLINE_RE.test(name)) s += 30;
  if (/google/i.test(name)) s += 15;
  if (ROBOTIC_RE.test(name)) s -= 80;
  if (lang === "ar") {
    if (/^ar[-_]SA/i.test(l)) s += 24;        // MSA
    else if (/^ar[-_]EG/i.test(l)) s += 12;
    if (isLikelyMale(v)) s += 12;
  } else {
    if (/^en[-_]US/i.test(l)) s += 24;
    else if (/^en[-_]GB/i.test(l)) s += 10;
  }
  return s;
}

export function voicesFor(voices, lang) {
  const test = lang === "ar" ? isArabicVoice : isEnglishVoice;
  return (voices || []).filter(test);
}

/** Best voice for `lang`; a stored preference wins when it still exists. */
export function pickVoice(voices, lang, preferredURI = "") {
  const list = voicesFor(voices, lang);
  if (!list.length) return null;
  if (preferredURI) {
    const hit = list.find((v) => v.voiceURI === preferredURI);
    if (hit) return hit;
  }
  return [...list].sort((a, b) => scoreVoice(b, lang) - scoreVoice(a, lang))[0];
}

/** Voices sorted best-first, for the settings <select>. */
export function rankedVoices(voices, lang) {
  return [...voicesFor(voices, lang)].sort((a, b) => scoreVoice(b, lang) - scoreVoice(a, lang));
}

const QUALITY_LABEL = { natural: "طبيعي", online: "أونلاين", basic: "بسيط", standard: "" };

/** Short display label: "Microsoft Hamed Online (Natural) - Arabic (Saudi Arabia)". */
export function voiceDisplayName(v) {
  return String(v?.name || "").replace(/^Microsoft\s+/i, "").trim();
}

export function voiceOptionLabel(v) {
  const q = QUALITY_LABEL[voiceQuality(v)];
  return `${voiceDisplayName(v)} (${v.lang})${q ? ` — ${q}` : ""}`;
}

export const NO_ARABIC_VOICE_MESSAGE =
  "لا يوجد صوت عربي على جهازك. ثبّت صوتًا عربيًا من إعدادات النظام (في Edge على ويندوز تتوفر أصوات عربية طبيعية مجانية)، ثم أعد تحميل الصفحة.";

/** Live voice list in the browser (empty array when unsupported). */
export function listVoices() {
  try {
    return typeof window !== "undefined" && window.speechSynthesis ? window.speechSynthesis.getVoices() || [] : [];
  } catch {
    return [];
  }
}
