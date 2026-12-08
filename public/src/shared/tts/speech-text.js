// ============================================================================
// public/src/shared/tts/speech-text.js
// Pure text pipeline for read-aloud: cleanup (emoji / special characters),
// stream building from pieces, sentence + Arabic/English run segmentation.
// No DOM access here, so everything is unit-testable in plain Node.
// ============================================================================

const AR_CHAR = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const AR_LETTER = /[\u0621-\u064A\u066E-\u06D3\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_OR_OTHER_LETTER = /\p{L}/u;
const EMOJI_LIKE = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji_Modifier}\u200d\u20e3\ufe0e\ufe0f]/u;
// Punctuation that helps prosody; everything else that is a symbol is dropped.
const KEEP_PUNCT = /[.,;:!?\u060C\u061B\u061F\u2026'"\u2018\u2019\u201C\u201D\u00AB\u00BB()%$\u20AC\u00A3+=]/;
const DASH = /[\u2010-\u2015\u2212-]/;
const SENTENCE_END = /[.!?\u061F\u2026]/;

export const MAX_UNIT_CHARS = 220;

export function isArabicChar(ch) { return AR_CHAR.test(ch); }

/** 'ar' | 'en' | null (neutral: digits, spaces, punctuation). */
export function scriptOf(ch) {
  if (AR_LETTER.test(ch)) return "ar";
  if (LATIN_OR_OTHER_LETTER.test(ch)) return "en";
  return null;
}

/** Dominant language of a text: 'ar' when Arabic letters are >= 30% of letters. */
export function dominantLang(text) {
  let ar = 0, other = 0;
  for (const ch of String(text || "")) {
    const s = scriptOf(ch);
    if (s === "ar") ar++; else if (s === "en") other++;
  }
  if (!ar && !other) return "ar";
  return ar / (ar + other) >= 0.3 ? "ar" : "en";
}

/**
 * Drops emoji, tatweel, control/format chars and decorative symbols; turns
 * dashes into a pause; collapses whitespace. `map[i]` is the index in `str`
 * (UTF-16 offset) of the source character that produced output char `i`.
 *
 * @param {string} str
 * @returns {{text:string, map:number[]}}
 */
export function cleanWithMap(str) {
  const src = String(str ?? "");
  let text = "";
  const map = [];
  const push = (s, at) => {
    for (const c of s) {
      for (let k = 0; k < c.length; k++) { text += c[k]; map.push(at); }
    }
  };
  const pushSpace = (at) => {
    if (text && text[text.length - 1] !== " ") push(" ", at);
  };
  let i = 0;
  while (i < src.length) {
    const cp = src.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const at = i;
    i += ch.length;
    if (ch === "\u0640") continue; // tatweel
    if (EMOJI_LIKE.test(ch)) { pushSpace(at); continue; }
    if (/\s/.test(ch) || ch === "\u00a0") { pushSpace(at); continue; }
    if (/[\p{Cc}\p{Cf}]/u.test(ch)) continue;
    if (/\p{M}/u.test(ch)) { if (text) push(ch, at); continue; } // diacritics stay
    if (/[\p{L}\p{N}]/u.test(ch)) { push(ch, at); continue; }
    if (DASH.test(ch)) {
      // "x - y" and "—" become a short pause; "real-time" just becomes two words.
      const spaced = /\s/.test(src[at - 1] || "") || /\s/.test(src[i] || "");
      const pause = spaced || !/[-\u2010\u2011]/.test(ch);
      if (pause && text) {
        while (text.endsWith(" ")) { text = text.slice(0, -1); map.pop(); }
        if (text && !/[,.;:!?\u060C\u061B\u061F]$/.test(text)) push(",", at);
      }
      pushSpace(at);
      continue;
    }
    if (KEEP_PUNCT.test(ch)) { push(ch, at); continue; }
    pushSpace(at); // any other symbol: act as a word separator, never spoken
  }
  // trim trailing space (keep map aligned)
  while (text.endsWith(" ")) { text = text.slice(0, -1); map.pop(); }
  return { text, map };
}

/** Convenience: cleaned text only. */
export function cleanSpeechText(str) { return cleanWithMap(str).text; }

/**
 * Builds one speech stream out of ordered pieces.
 * piece = { text, kind?: 'text'|'math'|'code', lang?: 'ar'|'en', ref?: any }
 * Returns the concatenated spoken text plus, for each char, the piece index and
 * the offset inside that piece's source text (used for DOM highlighting).
 *
 * @param {Array<{text:string, kind?:string, lang?:string, ref?:any, spoken?:boolean}>} pieces
 * @returns {{text:string, pieceOf:number[], offsetOf:number[], forced:(string|null)[], pieces:any[]}}
 */
export function buildStream(pieces) {
  let text = "";
  const pieceOf = [], offsetOf = [], forced = [];
  pieces.forEach((piece, pi) => {
    // math/code pieces already hold their spoken phrase, text pieces hold DOM text
    const { text: cleaned, map } = cleanWithMap(piece.text);
    if (!cleaned) return;
    const needsSep = text && !text.endsWith(" ") && !/^[.,;:!?\u060C\u061B\u061F\u2026)%]/.test(cleaned);
    if (needsSep) {
      text += " "; pieceOf.push(pi); offsetOf.push(map[0]); forced.push(piece.lang || null);
    }
    for (let k = 0; k < cleaned.length; k++) {
      text += cleaned[k];
      pieceOf.push(pi);
      offsetOf.push(map[k]);
      forced.push(piece.lang || null);
    }
  });
  return { text, pieceOf, offsetOf, forced, pieces };
}

/** [start,end) sentence ranges over `text`, trimmed. */
export function splitSentences(text) {
  const out = [];
  let start = 0;
  const flush = (end) => {
    let a = start, b = end;
    while (a < b && text[a] === " ") a++;
    while (b > a && text[b - 1] === " ") b--;
    if (b > a) out.push({ start: a, end: b });
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    if (!SENTENCE_END.test(text[i])) continue;
    let j = i + 1;
    while (j < text.length && SENTENCE_END.test(text[j])) j++;
    while (j < text.length && /["')\u201D\u00BB]/.test(text[j])) j++;
    if (j >= text.length || text[j] === " ") { flush(j); i = j - 1; }
  }
  flush(text.length);
  return out;
}

/**
 * Splits [start,end) of a stream into language runs. Neutral chars (digits,
 * spaces, punctuation) join the language of the previous strong char; leading
 * neutrals join the next one. `forced` (math / announcements) wins over script.
 */
function languageRuns(stream, start, end, baseLang) {
  const langs = new Array(end - start).fill(null);
  for (let i = start; i < end; i++) {
    langs[i - start] = stream.forced[i] || scriptOf(stream.text[i]);
  }
  let last = null;
  for (let i = 0; i < langs.length; i++) { if (langs[i]) last = langs[i]; else langs[i] = last; }
  let next = null;
  for (let i = langs.length - 1; i >= 0; i--) { if (langs[i]) next = langs[i]; else langs[i] = next; }
  const runs = [];
  let runStart = 0;
  for (let i = 1; i <= langs.length; i++) {
    if (i === langs.length || langs[i] !== langs[runStart]) {
      runs.push({ start: start + runStart, end: start + i, lang: langs[runStart] || baseLang });
      runStart = i;
    }
  }
  return runs;
}

function chunkRun(text, run, maxChars, out, sentence) {
  let { start, end } = run;
  while (end - start > maxChars) {
    let cut = -1;
    const window = text.slice(start, start + maxChars);
    for (const re of [/[,;:\u060C\u061B]\s/g, /\s/g]) {
      let m, pos = -1;
      while ((m = re.exec(window))) pos = m.index + m[0].length;
      if (pos > maxChars * 0.4) { cut = start + pos; break; }
    }
    if (cut < 0) cut = start + maxChars;
    pushUnit(text, { start, end: cut, lang: run.lang }, out, sentence);
    start = cut;
  }
  pushUnit(text, { start, end, lang: run.lang }, out, sentence);
}

function pushUnit(text, run, out, sentence) {
  let a = run.start, b = run.end;
  while (a < b && text[a] === " ") a++;
  while (b > a && text[b - 1] === " ") b--;
  if (b <= a) return;
  const piece = text.slice(a, b);
  if (!/[\p{L}\p{N}]/u.test(piece)) return; // punctuation-only run: nothing to say
  out.push({ start: a, end: b, lang: run.lang, text: piece, sentence });
}

/**
 * Turns a stream into speakable units: one utterance per (sentence x language
 * run), each <= MAX_UNIT_CHARS so engines that cut long utterances stay safe.
 *
 * @returns {{units:Array<{start:number,end:number,lang:string,text:string,sentence:number}>, sentences:Array<{start:number,end:number}>}}
 */
export function planSpeech(stream, { baseLang = "ar", maxChars = MAX_UNIT_CHARS } = {}) {
  const sentences = splitSentences(stream.text);
  const units = [];
  sentences.forEach((s, si) => {
    for (const run of languageRuns(stream, s.start, s.end, baseLang)) {
      chunkRun(stream.text, run, maxChars, units, si);
    }
  });
  return { units, sentences };
}

/** Length of the word starting at `index` (for engines that omit charLength). */
export function wordLengthAt(text, index) {
  const m = /^[\p{L}\p{M}\p{N}'’]+|^[^\s\p{L}\p{N}]/u.exec(String(text).slice(index));
  return m ? m[0].length : 1;
}

/** Announcement phrase for a skipped code block, in the lesson language. */
export function codeAnnouncement(lang, codeLang = "") {
  const label = String(codeLang || "").trim().replace(/[^\w+#.\- ]/g, "").slice(0, 24);
  if (lang === "en") return label ? `${label} code block skipped.` : "Code block skipped.";
  return label ? `كتلة كود بلغة ${label}، تم تخطيها.` : "كتلة كود، تم تخطيها.";
}
