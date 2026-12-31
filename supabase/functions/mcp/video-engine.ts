// =============================================================================
// supabase/functions/mcp/video-engine.ts
// Lesson -> explainer-video storyboard. Pure TypeScript: no Deno globals, no npm: imports.
// The KaTeX parser is INJECTED (katex.__parse), so the same code runs in the edge function
// and in Node tests.
//
// The storyboard never contains audio. Every item carries `say: [{lang, text, role?}]`:
// narration runs already split by language, numbers spelled out, math already spoken,
// Arabic WITHOUT diacritics. A voice provider (offline, or the future AI voice) turns runs
// into audio; diacritics / SSML / dialect hints are the provider's business.
// Voice routing rule: lang "ar" -> Arabic voice, lang "en" -> English (male) voice.
// Math is spoken in English by default (mathLang "en"), same as the site's read-aloud.
// =============================================================================

export type Lang = "ar" | "en";
export type Run = { lang: Lang; text: string; role?: string };
export type KatexParse = (tex: string, opts?: any) => any[];
export type Item = {
  k: "title" | "text" | "math" | "line" | "list" | "table" | "code";
  md?: string; tex?: string; items?: string[]; rows?: string[][];
  say: Run[]; pauseBefore?: number;
  sw?: number[];   // spoken weight (letters of the narrated form) of every DISPLAY token / cell, in board order; the kit maps board words to speech time with it (see scripts/video-kit/sync.mjs)
};
export type Scene = { id: string; style: string; bgImage: string | null; items: Item[] };
export type YoutubeOpts = { enabled?: boolean; intro?: boolean; outro?: boolean; outroSeconds?: number; creatorHandle?: string | null; questionCount?: number };
export const INTRO_SECONDS = 2.5, OUTRO_SECONDS = 5, OUTRO_MIN_SECONDS = 2, SITE_HOST = "basmagi-quiz.vercel.app";
/** Tool arguments -> YoutubeOpts. `youtube` switches everything on; `intro` / `outro` override one clip each; outro_seconds defaults to 5 (min 2, max 20). */
export function cleanYoutube(a: { youtube?: unknown; intro?: unknown; outro?: unknown; outro_seconds?: unknown }, extra: { creatorHandle?: string | null; questionCount?: number } = {}): YoutubeOpts {
  const enabled = a?.youtube === true;
  const sec = Number(a?.outro_seconds);
  return {
    enabled, intro: typeof a?.intro === "boolean" ? a.intro : enabled, outro: typeof a?.outro === "boolean" ? a.outro : enabled,
    outroSeconds: Number.isFinite(sec) && sec > 0 ? Math.min(20, Math.max(OUTRO_MIN_SECONDS, sec)) : OUTRO_SECONDS,
    creatorHandle: cleanHandle(extra.creatorHandle), questionCount: Math.max(0, Math.floor(Number(extra.questionCount) || 0)),
  };
}
/** admin_users.handle -> "@handle" without the at sign, or null (anything that is not a plain handle is dropped silently). */
export function cleanHandle(h: unknown): string | null {
  const t = String(h ?? "").trim().replace(/^@+/, "");
  return /^[\p{L}\p{N}_.-]{1,40}$/u.test(t) ? t : null;
}

export type VideoOpts = {
  part?: number; lessonType?: string; language?: string; mathLang?: Lang;
  includeHidden?: boolean; quality?: string; backend?: string; voice?: string;
  courseName?: string; url?: string;
  writing?: string;                    // how the board shows the words: "pencil" (pen writes them) or "highlight" (text is visible, the spoken word is highlighted)
  bgImages?: Record<string, string>;   // optional board background per style (cleanBgImages output)
  audioBase?: string;                  // server config: public raw.githubusercontent.com folder holding pre-made AI-voice audio (see parseVoice / audio manifest)
  audioExt?: string;                   // file extension of those audio files (default mp3)
  youtube?: YoutubeOpts;               // "YouTube-ready" mode (intro / outro / thumbnail / chapters / description / captions), see cleanYoutube
  pronounce?: Record<string, string>;  // lesson-specific spoken forms of written tokens (cleanPronounce output); wins over GLOSSARY
};

// ---------------------------------------------------------------- AI voice (remote mode)
// The storyboard never holds audio. In remote mode it carries `audio` = {provider, voice, base, ext}; the kit computes, for every
// narration run, key = sha256(provider|voice|lang|text) (hex) and downloads `${base}/${key}.${ext}`; a missing/failed file falls back to the offline voice.
const VOICE_ID = /^([a-z0-9][a-z0-9_.-]{0,30})(?::([a-z0-9][a-z0-9_.-]{0,40}))?$/i;
export function parseVoice(v: string): { provider: string; voice: string } | null {
  const m = VOICE_ID.exec(String(v || "").trim());
  return m && m[1].toLowerCase() !== "offline" ? { provider: m[1].toLowerCase(), voice: (m[2] || "default").toLowerCase() } : null;
}
// ---------------------------------------------------------------- external (professional) voice-over: voice script + file names
// voice="external": the user records / generates the voice-over elsewhere (ElevenLabs, another TTS, their own voice) from the VOICE SCRIPT below and
// puts the audio into ~/lessonvideo/ext/. One segment per board item; segment id = p{part}-{scene id}-i{item index} (scene ids: s{section}, continuation of a long section s{section}b, s{section}c ...). audio.py (external.py) reads
//   ext/{id}.{mp3|wav|m4a|ogg|flac}            one file per segment      (+ optional {id}.json / {id}.srt timings, times relative to that file)
//   ext/part{N}.{mp3|wav|m4a|ogg|flac}         one file for the whole part, segments in script order (+ optional part{N}.json / part{N}.srt)
// words.json: [{"w":"word","s":0.12,"e":0.40},...] or {"words":[...]} or [[s,e],...] or ElevenLabs {"characters":[...],"character_start_times_seconds":[...],"character_end_times_seconds":[...]}
export type VoiceSegment = { id: string; scene: string; item: number; k: string; text: string; letters: number; sec: number; reveal: boolean };
export const segmentId = (part: number, scene: string, item: number): string => `p${part}-${scene}-i${item}`;
const countLetters = (s: string): number => (s.match(/[\p{L}\p{N}]/gu) || []).length;
export function voiceSegments(sb: any): VoiceSegment[] {
  const out: VoiceSegment[] = [];
  for (const sc of sb.scenes) sc.items.forEach((it: Item, i: number) => {
    const text = (it.say || []).map((r: Run) => r.text.trim()).filter(Boolean).join(" ").replace(/\s+([,.;:!?،؛؟])(?=\s|$)/g, "$1");
    if (!countLetters(text)) return;
    const letters = countLetters(text), ar = (it.say || []).some((r: Run) => r.lang === "ar");
    out.push({ id: segmentId(sb.part.i, sc.id, i), scene: sc.id, item: i, k: it.k, text, letters, reveal: (it.pauseBefore || 0) > 0, sec: Math.round(letters * (ar ? 0.09 : 0.075) * 10) / 10 });
  });
  return out;
}
export type VoiceScriptFormat = "segments" | "txt";
/** Voice script of one part. "segments" (default): ids + estimated seconds + how to bring the audio back. "txt": only the spoken text, one segment per paragraph with an
 *  pause tag between segments, ready to paste into a TTS; the order is the order of the ids, so the part file still splits on the pauses.
 *  Eleven v4 / v3 do NOT support SSML <break> (official docs: elevenlabs.io/docs ... best-practices, "Prompting Eleven v4"): pauses are audio tags in square brackets
 *  ([pause], [short pause], [long pause]), ellipses and line breaks. Tags are never spoken; the kit removes them from words.json / .srt (strip_tags in external.py). */
export const PAUSE_TAG = "[pause]", PAUSE_TAG_REVEAL = "[long pause]";
export const stripAudioTags = (t: string): string => t.replace(/\[[^\]\n]*\]|<[^>\n]*>/g, " ").replace(/[ \t]{2,}/g, " ").trim();
/** Plain ElevenLabs-ready body of one part (no header / BEGIN / END wrapper), ready to save directly as `part{i}.txt`. */
export function voiceScriptBody(sb: any): string {
  const segs = voiceSegments(sb);
  return segs.map((s, k) => (k ? `${s.reveal ? PAUSE_TAG_REVEAL : PAUSE_TAG}\n` : "") + s.text).join("\n");
}
export function formatVoiceScript(sb: any, format: VoiceScriptFormat = "segments"): string {
  const segs = voiceSegments(sb), n = sb.part.n, i = sb.part.i, total = segs.reduce((a, s) => a + s.sec, 0);
  if (format === "txt") return [
    `# Voice script (plain text): ${sb.lesson.title} — part ${i} of ${n}`,
    `${segs.length} segments, about ${Math.round(total / 6) / 10} min. Paste ONLY the text between BEGIN and END into the TTS (Eleven v4 or v3, one audio file for the whole part) and name the file \`part${i}.mp3\` (or .wav). The \`[pause]\` / \`[long pause]\` lines are Eleven v4 audio tags (v4 does not support \`<break>\`): they make the pauses the kit looks for between segments and are never spoken. You may add delivery tags such as \`[conversational]\` at the start of a segment; the kit ignores every [tag] in timings. Do not change the words. Then call create_lesson_video(part=${i}, voice="external"). The audio is played untouched; silence is added only before answer reveals.`,
    "", "BEGIN",
    voiceScriptBody(sb),
    "END",
  ].join("\n");
  return [
    `# Voice script: ${sb.lesson.title} — part ${i} of ${n}`,
    `${segs.length} segments, about ${Math.round(total / 6) / 10} min of speech. Language: ${sb.lesson.lang}. Math is written the way it must be SAID ("two to the power eight"), blanks as "blank", so read every segment exactly as written.`,
    "",
    "## How to use it",
    "1. Generate the voice-over from the segments below (ElevenLabs or any tool, or record it yourself). Either (a) ONE audio file for the whole part: read the segments in order, put an Eleven v4 \`[pause]\` tag (v4 has no \`<break>\`) on its own line between two segments (\`[long pause]\` before an answer); or (b) ONE file per segment named exactly like its id (for example `" + (segs[0]?.id || "p1-intro-i0") + ".mp3`). Do not read the ids aloud.",
    "2. Timings are optional but make the pen/highlight follow the voice better: `words.json` (word timestamps, same name as the audio: `part" + i + ".json` or `{id}.json`) and/or `.srt` captions. Without them the kit finds the pauses in the audio itself.",
    `3. Give the files to Claude (attach them to the chat). Claude calls create_lesson_video again with part=${i}, voice="external", then copies them into ~/lessonvideo/ext/ and renders. Part ${i} accepts only files for part ${i} (ids start with \`p${i}-\`).`,
    "",
    "## Segments",
    ...segs.flatMap((s) => [`[${s.id}]  (~${s.sec} s)`, s.text, ""]),
  ].join("\n");
}

const AUDIO_BASE = /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/;
export function cleanAudioBase(b: unknown): string | null {
  const x = String(b || "").trim().replace(/\/+$/, "");
  return AUDIO_BASE.test(x) ? x : null;
}

export const WRITING = ["pencil", "highlight"];
export const DEFAULT_WRITING = "highlight";   // owner chose "highlight" as the default (was "pencil"); "pencil" stays available through the `writing` argument
export const cleanWriting = (w: unknown): string => (WRITING.includes(String(w)) ? String(w) : DEFAULT_WRITING);

export const STYLE_ORDER = ["chalk", "whiteboard", "notebook", "blueprint", "blackboard"];

// Optional image backgrounds: {style: url}. Only public GitHub raw images are allowed (the render sandbox cannot reach anything else).
const BG_URL = /^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[^\s"'<>()\\]+\.(png|jpe?g|webp)$/i;
export function cleanBgImages(raw: unknown): { map: Record<string, string>; dropped: string[] } {
  const map: Record<string, string> = {}, dropped: string[] = [];
  if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (STYLE_ORDER.includes(k) && typeof v === "string" && BG_URL.test(v)) map[k] = v; else dropped.push(k);
  }
  return { map, dropped };
}
export const PART_WORDS = 550;      // Arabic/mixed: ~5.5 min of video at ~0.6 s per spoken word (measured 2026-12-09); keeps one part within a few run.sh calls
export const PART_WORDS_EN = 700;   // English: ~5.4 min of video at ~0.46 s per spoken word (measured 2026-12-10)
export const partWords = (lang: Lang): number => (lang === "en" ? PART_WORDS_EN : PART_WORDS);
export const QUALITIES: Record<string, { w: number; h: number; fps: number }> = {
  "480p30": { w: 854, h: 480, fps: 30 }, "720p30": { w: 1280, h: 720, fps: 30 }, "720p24": { w: 1280, h: 720, fps: 24 },
};

// ---------------------------------------------------------------- numbers
const AR_ONES = ["صفر", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة", "عشرة", "أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر", "خمسة عشر", "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر"];
const AR_TENS = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
const AR_HUND = ["", "مائة", "مائتان", "ثلاثمائة", "أربعمائة", "خمسمائة", "ستمائة", "سبعمائة", "ثمانمائة", "تسعمائة"];
function arInt(n: number): string {
  if (n < 20) return AR_ONES[n];
  if (n < 100) { const o = n % 10, t = Math.floor(n / 10); return o ? `${AR_ONES[o]} و${AR_TENS[t]}` : AR_TENS[t]; }
  if (n < 1000) { const r = n % 100, h = Math.floor(n / 100); return r ? `${AR_HUND[h]} و${arInt(r)}` : AR_HUND[h]; }
  if (n < 1e6) { const r = n % 1000, k = Math.floor(n / 1000); const kw = k === 1 ? "ألف" : k === 2 ? "ألفان" : k < 11 ? `${arInt(k)} آلاف` : `${arInt(k)} ألف`; return r ? `${kw} و${arInt(r)}` : kw; }
  return String(n).split("").map((d) => AR_ONES[+d]).join(" ");
}
const EN_ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function enInt(n: number): string {
  if (n < 20) return EN_ONES[n];
  if (n < 100) return EN_TENS[Math.floor(n / 10)] + (n % 10 ? " " + EN_ONES[n % 10] : "");
  if (n < 1000) return EN_ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + enInt(n % 100) : "");
  if (n < 1e6) return enInt(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + enInt(n % 1000) : "");
  return String(n).split("").map((d) => EN_ONES[+d]).join(" ");
}
const AD: Record<string, string> = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
const EN_ORD: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
/** "12.5" -> "twelve point five"; "-3" -> "minus three"; Arabic-Indic digits accepted. */
export function numWords(raw: string, lang: Lang): string {
  let s = String(raw).replace(/[٠-٩]/g, (c) => AD[c]).replace(/٫/g, ".");
  const neg = /^[-−]/.test(s);
  s = s.replace(/^[-−]/, "");
  const [i, f] = s.split(".");
  const out = (lang === "ar" ? arInt(+i || 0) : enInt(+i || 0)) +
    (f ? (lang === "ar" ? " فاصلة " : " point ") + f.split("").map((d) => (lang === "ar" ? AR_ONES[+d] : EN_ONES[+d])).join(" ") : "");
  return (neg ? (lang === "ar" ? "سالب " : "minus ") : "") + out;
}
function yearWords(y: number): string {
  if (y >= 2000 && y < 2010) return y === 2000 ? "two thousand" : "two thousand " + enInt(y - 2000);
  const a = Math.floor(y / 100), b = y % 100;
  return enInt(a) + " " + (b === 0 ? "hundred" : b < 10 ? "oh " + enInt(b) : enInt(b));
}
function ordinalWords(n: number): string {
  const w = enInt(n).split(" ");
  const last = w[w.length - 1];
  w[w.length - 1] = EN_ORD[last] ?? (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th");
  return w.join(" ");
}

// ---------------------------------------------------------------- math -> speech
const AR_LET: Record<string, string> = { a: "إيه", b: "بي", c: "سي", d: "دي", e: "إي", f: "إف", g: "جي", h: "إتش", i: "آي", j: "جيه", k: "كيه", l: "إل", m: "إم", n: "إن", o: "أو", p: "بي", q: "كيو", r: "آر", s: "إس", t: "تي", u: "يو", v: "في", w: "دابليو", x: "إكس", y: "واي", z: "زد" };
const GREEK: Record<string, [string, string]> = { "α": ["ألفا", "alpha"], "β": ["بيتا", "beta"], "γ": ["جاما", "gamma"], "δ": ["دلتا", "delta"], "ε": ["إبسيلون", "epsilon"], "θ": ["ثيتا", "theta"], "λ": ["لامدا", "lambda"], "μ": ["ميو", "mu"], "π": ["باي", "pi"], "σ": ["سيجما", "sigma"], "φ": ["فاي", "phi"], "ω": ["أوميجا", "omega"], "Δ": ["دلتا", "delta"], "Σ": ["سيجما", "sigma"], "Ω": ["أوميجا", "omega"] };
const SYM: Record<string, [string, string]> = {
  "+": ["زائد", "plus"], "−": ["ناقص", "minus"], "-": ["ناقص", "minus"], "±": ["زائد أو ناقص", "plus or minus"], "×": ["ضرب في", "times"], "⋅": ["ضرب", "times"], "·": ["ضرب", "times"], "÷": ["قسمة", "divided by"],
  "=": ["يساوي", "equals"], "≠": ["لا يساوي", "is not equal to"], "≤": ["أصغر من أو يساوي", "is less than or equal to"], "≥": ["أكبر من أو يساوي", "is greater than or equal to"],
  "<": ["أصغر من", "is less than"], ">": ["أكبر من", "is greater than"], "≈": ["يساوي تقريبًا", "is approximately"], "→": ["تؤول إلى", "approaches"], "∞": ["ما لا نهاية", "infinity"], "∈": ["ينتمي إلى", "belongs to"],
  "\\forall": ["لكل", "for all"], "\\exists": ["يوجد", "there exists"], "\\Rightarrow": ["إذن", "implies"], "\\implies": ["إذن", "implies"], "\\leftrightarrow": ["إذا وفقط إذا", "if and only if"], "\\Leftrightarrow": ["إذا وفقط إذا", "if and only if"],
  "\\subset": ["مجموعة جزئية من", "is a subset of"], "\\cup": ["اتحاد", "union"], "\\cap": ["تقاطع", "intersection"], "\\emptyset": ["المجموعة الخالية", "the empty set"], "\\ldots": ["إلى آخره", "and so on"], "\\cdots": ["إلى آخره", "and so on"],
  ",": ["،", ","], ";": ["؛", ";"], "!": ["مضروب", "factorial"], "∂": ["الجزئي", "partial"], "/": ["على", "divided by"], "|": ["القيمة المطلقة", "absolute value"], ":": [":", ":"], "%": ["بالمائة", "percent"],
};
const CMD: Record<string, string> = { "\\alpha": "α", "\\beta": "β", "\\gamma": "γ", "\\delta": "δ", "\\epsilon": "ε", "\\varepsilon": "ε", "\\theta": "θ", "\\lambda": "λ", "\\mu": "μ", "\\pi": "π", "\\sigma": "σ", "\\phi": "φ", "\\varphi": "φ", "\\omega": "ω", "\\Delta": "Δ", "\\Sigma": "Σ", "\\Omega": "Ω", "\\pm": "±", "\\times": "×", "\\cdot": "⋅", "\\div": "÷", "\\neq": "≠", "\\ne": "≠", "\\le": "≤", "\\leq": "≤", "\\ge": "≥", "\\geq": "≥", "\\approx": "≈", "\\to": "→", "\\rightarrow": "→", "\\infty": "∞", "\\in": "∈", "\\partial": "∂" };
const FUN: Record<string, [string, string]> = { "\\sin": ["جا", "sine of"], "\\cos": ["جتا", "cosine of"], "\\tan": ["ظا", "tangent of"], "\\ln": ["لو الطبيعي", "natural log of"], "\\log": ["لو", "log of"], "\\lim": ["النهاية", "the limit"], "\\int": ["التكامل", "the integral"], "\\sum": ["المجموع", "the sum"], "\\prod": ["حاصل الضرب", "the product"], "\\max": ["القيمة العظمى", "max"], "\\min": ["القيمة الصغرى", "min"] };

type Ctx = { L: 0 | 1 };
const isSimple = (n: any): boolean => {
  if (!n) return true;
  const arr = Array.isArray(n) ? n : n.type === "ordgroup" ? n.body : [n];
  const one = (x: any): boolean => ["mathord", "textord", "atom", "op", "operatorname"].includes(x.type) ||
    (x.type === "supsub" && one(x.base) && (!x.sup || one(x.sup)) && (!x.sub || one(x.sub)));
  return arr.length <= 3 && arr.every(one);
};
const cleanSpeech = (s: string) => s.replace(/\s+/g, " ").replace(/\s+([،,.؛;])/g, "$1").trim();

/** TeX -> spoken text in `lang`. `parse` is katex.__parse. Throws on invalid TeX. */
export function mathToSpeech(tex: string, lang: Lang, parse: KatexParse): string {
  const tree = parse(tex, { throwOnError: true });
  return cleanSpeech(seq(tree, { L: lang === "ar" ? 0 : 1 }));
}
function seq(nodes: any[], c: Ctx): string {
  const out: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (/^(\\[lcd]?dots[bcimo]?|\\@cdots|…|⋯)$/.test(n.text || n.body?.[0]?.text || "")) {
      const more = c.L === 0 ? "وهكذا" : "and so on";
      if (out[out.length - 1] !== more) out.push(more);
      continue;
    }
    if (n.type === "textord" && /^[0-9]$/.test(n.text)) {
      let j = i, s = "";
      while (j < nodes.length && nodes[j].type === "textord" && /^[0-9.]$/.test(nodes[j].text)) { s += nodes[j].text; j++; }
      out.push(numWords(s, c.L === 0 ? "ar" : "en")); i = j - 1; continue;
    }
    // 4+ Latin letters in a row ($NewImage$, $InputRows$) are an identifier: read as words ("new image"), not letter by letter (English math only)
    if (c.L === 1 && n.type === "mathord" && /^[A-Za-z]$/.test(n.text)) {
      let j = i, w = "";
      while (j < nodes.length && nodes[j].type === "mathord" && /^[A-Za-z]$/.test(nodes[j].text)) { w += nodes[j].text; j++; }
      if (w.length >= 4) { out.push(w.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()); i = j - 1; continue; }
    }
    if (n.type === "atom" && n.family === "open") {
      let depth = 0, j = i;
      for (; j < nodes.length; j++) {
        if (nodes[j].type === "atom" && nodes[j].family === "open") depth++;
        if (nodes[j].type === "atom" && nodes[j].family === "close" && nodes[j].text !== "!") { depth--; if (depth === 0) break; }
      }
      const inner = nodes.slice(i + 1, j);
      const hasOp = inner.some((x: any) => x.type === "atom" && ["bin", "rel"].includes(x.family));
      if (j < nodes.length && inner.length <= 3 && !hasOp) {
        const prev = nodes[i - 1];
        if (c.L === 1 && prev && prev.type === "mathord" && /^[fgh]$/i.test(prev.text)) out.push("of");
        out.push(seq(inner, c)); i = j; continue;
      }
    }
    out.push(node(n, c));
  }
  return out.filter(Boolean).join(" ");
}
const sub = (n: any, c: Ctx): string => (!n ? "" : n.type === "ordgroup" ? seq(n.body, c) : seq([n], c));
function textOf(nodes: any[]): string {
  return nodes.map((x: any) => (x.type === "spacing" ? " " : typeof x.text === "string" ? x.text : Array.isArray(x.body) ? textOf(x.body) : "")).join("").replace(/\s+/g, " ").trim();
}
function node(n: any, c: Ctx): string {
  const L = c.L;
  switch (n.type) {
    case "ordgroup": return seq(n.body, c);
    case "styling": case "font": return n.body ? (Array.isArray(n.body) ? seq(n.body, c) : sub(n.body, c)) : "";
    case "mathord": case "textord": {
      const t = CMD[n.text] ?? n.text;
      if (GREEK[t]) return GREEK[t][L];
      if (/^[a-zA-Z]$/.test(t)) return L === 0 ? AR_LET[t.toLowerCase()] : t.toLowerCase() === "a" ? "ay" : t.toLowerCase();
      if (/^[0-9]$/.test(t)) return numWords(t, L === 0 ? "ar" : "en");
      if (SYM[t]) return SYM[t][L];
      return "";
    }
    case "atom": {
      if (n.text === "!") return SYM["!"][L];
      if (n.family === "open" || n.family === "close") return ",";   // brackets are not read aloud: a pause
      return SYM[CMD[n.text] ?? n.text]?.[L] ?? "";
    }
    case "htmlmathml": return seq(n.mathml?.length ? n.mathml : n.html || [], c);
    case "spacing": case "kern": case "internal": return "";
    case "color": return seq(n.body, c);
    case "text": return textOf(n.body); // \text{Ratio} is one word, not letters
    case "accent": {
      const b = sub(n.base, c);
      const m = ({ "\\bar": ["بار", "bar"], "\\hat": ["هات", "hat"], "\\vec": ["متجه", "vector"], "\\dot": ["نقطة", "dot"], "\\tilde": ["تيلدا", "tilde"] } as Record<string, string[]>)[n.label];
      return m ? (L === 0 ? `${m[0]} ${b}` : `${b} ${m[1]}`) : b;
    }
    case "leftright": {
      const only = n.body.length === 1 && n.body[0].type === "array" ? n.body[0] : null;
      if (only) {
        if (n.left === "\\{" && n.right === ".") return arrayCases(only, c);
        if (n.left === "(" || n.left === "[" || n.left === "\\vert") return arrayMatrix(only, c, n.left === "\\vert");
      }
      if (n.left === "|" && n.right === "|") return L === 0 ? `القيمة المطلقة للمقدار ${seq(n.body, c)}` : `the absolute value of ${seq(n.body, c)}`;
      return `, ${seq(n.body, c)} ,`;
    }
    case "genfrac": {
      const a = sub(n.numer, c), b = sub(n.denom, c);
      const nn = n.numer.type === "ordgroup" ? n.numer.body : [n.numer], dd = n.denom.type === "ordgroup" ? n.denom.body : [n.denom];
      const isD = (x: any) => x && /^(d|\\partial|∂)$/.test(x.text || "");
      if (nn.length === 1 && isD(nn[0]) && dd.length === 2 && isD(dd[0])) {
        const v = node(dd[1], c);
        return L === 0 ? `المشتقة بالنسبة إلى ${v} للمقدار` : `the derivative with respect to ${v} of`;
      }
      if (!n.hasBarLine) return L === 0 ? `توافيق ${a} من ${b}` : `${a} choose ${b}`;
      if (isSimple(n.numer) && isSimple(n.denom)) return L === 0 ? `${a} على ${b}` : `${a} over ${b}`;
      return L === 0 ? `الكسر الذي بسطه ${a}. ومقامه ${b}. نهاية الكسر` : `the fraction with numerator ${a}. and denominator ${b}. end fraction`;
    }
    case "sqrt": {
      const b = sub(n.body, c);
      const idx = n.index ? sub(n.index, c) : "";
      if (idx === (L === 0 ? "ثلاثة" : "three")) return L === 0 ? `الجذر التكعيبي للمقدار ${b}` : `the cube root of ${b}`;
      if (idx) return L === 0 ? `الجذر ${idx} للمقدار ${b}` : `the ${idx}-th root of ${b}`;
      const simple = isSimple(n.body);
      return L === 0 ? `الجذر التربيعي للمقدار ${b}${simple ? "" : ". نهاية الجذر"}` : `the square root of ${b}${simple ? "" : ". end root"}`;
    }
    case "supsub": {
      const base = n.base, sup = n.sup, sb = n.sub;
      if (base?.type === "op" || base?.type === "operatorname") return opWithLimits(base, sb, sup, c);
      let out = base ? sub(base, c) : "";
      if (sb) out += L === 0 ? ` ${sub(sb, c)}` : ` sub ${sub(sb, c)}`;
      if (sup) {
        const s = sub(sup, c);
        const g = sup.type === "ordgroup" ? sup.body : [sup];
        if (g.length === 1 && /^(T|\\top)$/.test(g[0].text || "")) out += L === 0 ? " منقول" : " transpose";
        else if (g.length >= 3 && g[0].text === "(" && g[g.length - 1].text === ")") out += `${L === 0 ? " العلوي" : " superscript"} ${seq(g.slice(1, -1), c)}`;
        else if (s === (L === 0 ? "اثنان" : "two")) out += L === 0 ? " تربيع" : " squared";
        else if (s === (L === 0 ? "ثلاثة" : "three")) out += L === 0 ? " تكعيب" : " cubed";
        else out += L === 0 ? ` أس ${s}` : ` to the power ${s}`;
      }
      return out;
    }
    case "op": return opWithLimits(n, null, null, c);
    case "operatorname": return sub({ type: "ordgroup", body: n.body }, c);
    case "array": return arrayRows(n, c).join(L === 0 ? ". ثم " : ". then ");
    case "delimsizing": return "";
    case "mclass": case "lap": case "phantom": case "hphantom": return n.body ? (Array.isArray(n.body) ? seq(n.body, c) : sub(n.body, c)) : "";
    default: return n.body ? (Array.isArray(n.body) ? seq(n.body, c) : sub(n.body, c)) : "";
  }
}
const arrayRows = (n: any, c: Ctx): string[] => n.body.map((r: any[]) => r.map((cell) => sub(cell, c)).filter(Boolean).join(c.L === 0 ? "، " : ", "));
function arrayMatrix(n: any, c: Ctx, det: boolean): string {
  const rows = arrayRows(n, c);
  const head = c.L === 0 ? (det ? "المحدد" : "المصفوفة") : det ? "the determinant" : "the matrix";
  const r = c.L === 0 ? "الصف" : "row";
  return `${head}. ` + rows.map((x, i) => `${r} ${numWords(String(i + 1), c.L === 0 ? "ar" : "en")}: ${x}`).join(". ") + (c.L === 0 ? ". نهاية المصفوفة" : ". end matrix");
}
function arrayCases(n: any, c: Ctx): string {
  const rows = n.body.map((r: any[]) => {
    const [v, cond] = [sub(r[0], c), r[1] ? sub(r[1], c) : ""];
    return cond ? (c.L === 0 ? `${v} عندما ${cond}` : `${v} when ${cond}`) : v;
  });
  return (c.L === 0 ? "دالة متعددة الأجزاء. " : "a piecewise function. ") + rows.join(c.L === 0 ? ". و " : ". and ");
}
function opWithLimits(op: any, lo: any, hi: any, c: Ctx): string {
  const L = c.L;
  const name = op.name || "";
  const f = FUN[name]?.[L] ?? name.replace("\\", "");
  const fmt = L === 0 ? { from: "من", to: "إلى", of: "للمقدار" } : { from: "from", to: "to", of: "of" };
  const j = (s: string) => s.replace(/\s+/g, " ").trim();
  if (name === "\\int" || name === "\\sum" || name === "\\prod") return j(`${f} ${lo ? `${fmt.from} ${sub(lo, c)}` : ""} ${hi ? `${fmt.to} ${sub(hi, c)}` : ""} ${fmt.of}`);
  if (name === "\\lim") return j(`${f} ${lo ? `${L === 0 ? "عندما" : "as"} ${sub(lo, c)}` : ""} ${L === 0 ? "للمقدار" : "of"}`);
  return f;
}

// ---------------------------------------------------------------- text -> runs
const AR_RE = /[؀-ۿ]/;
const LAT_RE = /[A-Za-z]/;
const SAY_AS_WORD = new Set(["NASA", "RAM", "ROM", "BIOS", "SQL", "JSON", "SIMPLEX", "LAN", "WAN", "PDF", "GUI", "API"]);
const RUN_PUNCT = /^[،,.؛;:؟?!]+$/;

/** Narration options shared by narrate / spokenWeights. `pronounce` maps a written token to the words the voice should say. */
export type NarrOpts = { mathLang?: Lang; pronounce?: Record<string, string> };

/** Built-in pronunciations of common MATLAB / image-processing identifiers (lowercase key -> spoken words). A lesson can add its own
 *  through the `pronounce` argument of create_lesson_video; those win over this list. */
export const GLOSSARY: Record<string, string> = {
  rgb2gray: "R G B to gray", rgb2hsv: "R G B to H S V", hsv2rgb: "H S V to R G B", rgb2ycbcr: "R G B to Y C b C r",
  imread: "im read", imwrite: "im write", imshow: "im show", imtool: "im tool", imhist: "im hist", imresize: "im resize",
  imrotate: "im rotate", imadjust: "im adjust", imcrop: "im crop", imfilter: "im filter", imcomplement: "im complement",
  im2double: "im to double", im2uint8: "im to u int eight", mat2gray: "mat to gray", histeq: "hist E Q", fliplr: "flip L R", flipud: "flip U D",
  uint8: "u int eight", uint16: "u int sixteen", ndims: "n dims", meshgrid: "mesh grid",
};

const PRON_KEY = /^[A-Za-z][A-Za-z0-9_.]{0,39}$/;
const PRON_VAL = /^[A-Za-z0-9 ,'-]{1,60}$/;
/** Validate the `pronounce` argument: at most 60 entries, key = identifier-like token, value = plain words. Everything else is dropped. */
export function cleanPronounce(raw: unknown): { map: Record<string, string>; dropped: string[] } {
  const map: Record<string, string> = {}, dropped: string[] = [];
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (Object.keys(map).length >= 60) { dropped.push(k); continue; }
      if (PRON_KEY.test(k) && typeof v === "string" && PRON_VAL.test(v.trim())) map[k.toLowerCase()] = v.trim(); else dropped.push(k);
    }
  }
  return { map, dropped };
}
/** Replace every glossary word inside `tok` ("g=rgb2gray(" -> "g=R G B to gray("), null when nothing matched. Whole-identifier matches only. */
export function applyGlossary(tok: string, pron?: Record<string, string>): string | null {
  const table = { ...GLOSSARY, ...(pron || {}) };
  let hit = false;
  const out = tok.replace(/[A-Za-z][A-Za-z0-9_]*/g, (w) => { const v = table[w.toLowerCase()]; if (v === undefined) return w; hit = true; return v; });
  return hit ? out : null;
}

/** Split text containing $..$ / $$..$$ / \(..\) / \[..\] into text and math parts. */
export function splitMath(md: string): { t: "text" | "math"; v: string; display?: boolean }[] {
  const parts: { t: "text" | "math"; v: string; display?: boolean }[] = [];
  const re = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(md))) {
    if (m.index > last) parts.push({ t: "text", v: md.slice(last, m.index) });
    parts.push({ t: "math", v: (m[1] ?? m[2] ?? m[3] ?? m[4]).trim(), display: m[1] != null || m[2] != null });
    last = re.lastIndex;
  }
  if (last < md.length) parts.push({ t: "text", v: md.slice(last) });
  return parts;
}

function prepText(s: string, lessonLang: Lang): string {
  const ar = lessonLang === "ar";
  const isFormula = /\s=\s/.test(s);   // "A / B" is a division inside a formula, but an alternative ("Pivot Key / Pivot Element") in prose
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\be\.g\.,?/gi, ar ? "على سبيل المثال،" : "for example,")
    .replace(/\bi\.e\.,?/gi, ar ? "أي" : "that is,")
    .replace(/\bvs\.?(?=\s)/gi, "versus")
    .replace(/\betc\.?/gi, ar ? "وهكذا" : "et cetera")
    .replace(/^#{1,6}\s*/gm, "").replace(/^\s*>+\s?/gm, "")
    .replace(/^\s*[-•*]\s+/gm, "").replace(/^\s*\d+[.)]\s+/gm, "")
    // plain-text formulas in Latin text (real platform lessons write formulas this way); before emphasis stripping
    .replace(/(\S*)\s=\s(?=(\S*))/g, (_m, a, b) => `${a}${ar && AR_RE.test(a + b) ? " يساوي " : " equals "}`).replace(/\s-\s/g, " minus ").replace(/\s\*\s/g, " times ").replace(/(\S+)\s\/\s(\S+)/g, (_m, a, b) => (ar && AR_RE.test(a + b) ? `${a} أو ${b}` : !isFormula && /^[A-Za-z]{2,}$/.test(a.replace(/[^A-Za-z]/g, "")) && /^[A-Za-z]{2,}/.test(b) ? `${a} or ${b}` : `${a} divided by ${b}`)).replace(/\s\+\s/g, " plus ")
    .replace(/[*`~]+/g, " ").replace(/(^|\s)_+|_+(\s|$)/g, " ")
    .replace(/(?<=[A-Za-z])_(?=[A-Za-z0-9])/g, " ")
    .replace(/([)\]}])\s*(?=[(\[{])/g, "$1 . ")   // adjacent groups \"[1 2] [3 4]\" (matrix rows): a sentence pause between them
    .replace(/[()\[\]{}]/g, ar ? " ، " : " , ");   // brackets are not read aloud, they become a pause (a comma of the lesson language)
}
const EN_VOWEL = /[aeiouy]/i;
const spellDigits = (d: string) => d.split("").map((x) => EN_ONES[+x]).join(" ");
/** A token chunk that mixes letters and digits ("ACS352", "rgb2gray", "H2O"): letters that are an acronym / have no vowel are spelled,
 *  other letter runs stay words; digit runs become number words, or digits one by one after 2+ letters when they are 3 or more ("ACS352" -> "A C S three five two"). */
function mixedWords(chunk: string): string {
  const runs = chunk.match(/[A-Za-z]+|[0-9]+/g) || [];
  return runs.map((r, i) => {
    if (/^[0-9]/.test(r)) return i > 0 && runs[i - 1].length >= 2 && r.length >= 3 ? spellDigits(r) : numWords(r, "en");
    if (r.length === 1) return r;
    // spelled letters are comma-separated (\"A, C, S, three five two\") so that every TTS reads them one by one
    const spelled = (/^[A-Z]{2,5}$/.test(r) && !SAY_AS_WORD.has(r)) || (/^[a-z]{2,4}$/.test(r) && !EN_VOWEL.test(r));
    return spelled ? r.split("").join(", ") + (i < runs.length - 1 ? "," : "") : r;
  }).join(" ");
}
function tokenWords(tok: string, cur: Lang): string {
  // 4-digit year / ordinal / percent / decimal
  return tok
    .replace(/^[-−](?=\d)/, cur === "ar" ? "سالب " : "minus ")
    .replace(/\b(\d+)(st|nd|rd|th)\b/g, (_m, d) => ordinalWords(+d))
    .replace(/\b(19|20)\d{2}\b/g, (y) => (cur === "en" ? yearWords(+y) : numWords(y, "ar")))
    .replace(/[0-9٠-٩]+(?:[.٫][0-9٠-٩]+)?%?/g, (x) => {
      const pct = x.endsWith("%");
      const w = numWords(pct ? x.slice(0, -1) : x, cur);
      return pct ? w + (cur === "ar" ? " بالمائة" : " percent") : w;
    });
}

/** Markdown/plain text (with inline math) -> narration runs. */
export function narrate(md: string, lessonLang: Lang, opts: NarrOpts, parse: KatexParse, st?: { ctx?: Lang }): Run[] {
  const mathLang: Lang = opts.mathLang || "en";
  const runs: Run[] = [];
  const push = (lang: Lang, text: string, role?: string) => {
    text = text.replace(/\s+/g, " ").trim();
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && prev.lang === lang && prev.role === role) prev.text += " " + text; else runs.push({ lang, text, ...(role ? { role } : {}) });
  };
  let ctx: Lang = st?.ctx || lessonLang;
  for (const p of splitMath(md)) {
    if (p.t === "math") {
      let sp = "";
      try { sp = mathToSpeech(p.v, mathLang, parse); } catch { sp = ""; }
      if (sp) push(mathLang, (p.display ? (mathLang === "ar" ? "، " : ", ") : "") + sp + (p.display ? " ." : ""), "math");
      continue;
    }
    const toks = prepText(p.v, lessonLang).split(/\s+/).filter(Boolean);
    let cur = ctx;
    for (let ti = 0; ti < toks.length; ti++) {
      let tok = toks[ti];
      // bare Arabic article/prefix before a Latin word ("الـ discriminant"): a lone "ال" is garbled by TTS, so drop it
      if (/^[وفبلك]?ال[ـ]?$/.test(tok) && LAT_RE.test(toks[ti + 1] || "")) continue;
      tok = tok.replace(/ـ/g, "");
      if (RUN_PUNCT.test(tok)) { push(runs.length ? runs[runs.length - 1].lang : cur, tok); continue; }
      if (AR_RE.test(tok)) { cur = "ar"; push("ar", tokenWords(tok, "ar")); continue; }
      if (LAT_RE.test(tok)) {
        cur = "en";
        const said = applyGlossary(tok, opts.pronounce);   // known identifiers (rgb2gray, imhist ...) and the lesson's own `pronounce` words
        if (said !== null) { push("en", tokenWords(said, "en")); continue; }
        let mixed = false;
        tok = tok.replace(/[A-Za-z0-9]+/g, (ch) => {
          if (!/[A-Za-z]/.test(ch) || !/[0-9]/.test(ch) || /^[0-9]+(st|nd|rd|th)$/i.test(ch)) return ch;
          mixed = true; return mixedWords(ch);
        });
        const core = tok.replace(/[^A-Za-z0-9]/g, "");
        if (!mixed && /^[A-Z]{2,5}$/.test(core) && !SAY_AS_WORD.has(core)) tok = tok.replace(core, core.split("").join(" "));
        push("en", tokenWords(tok, "en"));
        continue;
      }
      if (/^[0-9٠-٩]+$/.test(tok) && /^[0-9٠-٩]+$/.test(toks[ti + 1] || "")) { push(cur, tokenWords(tok, cur) + ","); continue; }   // \"100 50\" (two cells) must not sound like \"one hundred fifty\"
      if (/[0-9٠-٩]/.test(tok)) { push(cur, tokenWords(tok, cur)); continue; }
      push(cur, tok);
    }
    ctx = cur;
  }
  if (st) st.ctx = ctx;
  // no space before punctuation; a pause mark at the start of a run / the end of the text says nothing (it comes from a bracket at the edge)
  return runs.map((r, i) => {
    let t = tidyPunct(r.text).replace(/\s+([,.;:!?،؛؟])(?=\s|$)/g, "$1").replace(/^[,،؛;]\s*/, "");
    if (i === runs.length - 1) t = t.replace(/\s*[,،؛;]$/, "");
    return { ...r, text: t };
  });
}

// ---------------------------------------------------------------- display tokens + spoken weights (board <-> voice sync)
/** Exact mirror of the board's word tokenizer (scripts/video-kit/board.mjs tokenizeDisplay; a test keeps them equal). */
export function displayTokens(md: string): { t: string; math: boolean }[] {
  const norm = String(md).replace(/\$\$([\s\S]+?)\$\$/g, "$$$1$$").replace(/\\\(([\s\S]+?)\\\)/g, "$$$1$$").replace(/\\\[([\s\S]+?)\\\]/g, "$$$1$$");
  const src = norm.split(/(\$[^$]+\$)/).map((p) => (p.length > 1 && p.startsWith("$") && p.endsWith("$") ? p : p.replace(/[*_`#>]+/g, (m) => (m.includes("_") ? m : "")))).join("").replace(/\s+/g, " ").trim();
  const out: { t: string; math: boolean }[] = []; const re = /\$([^$]+)\$|([^\s$]+)|(\$)/g; let m;
  while ((m = re.exec(src))) out.push(m[1] != null ? { t: m[1], math: true } : { t: m[2] ?? m[3], math: false });
  return out;
}
export const spokenLetters = (s: string): number => (s.match(/[\p{L}\p{N}]/gu) || []).length;
/** Spoken weight (letters of the narrated form) of each display token of `md`. Blanks "(2)______" weigh "blank two". */
export function spokenWeights(md: string, lessonLang: Lang, opts: NarrOpts, parse: KatexParse): number[] {
  const st: { ctx?: Lang } = {};
  return displayTokens(md).map((k) => {
    if (!k.math && /_{3,}/.test(k.t)) return spokenLetters(lessonLang === "ar" ? "فراغ" : "blank") + (/\(\d+\)/.test(k.t) ? 3 : 0);
    const runs = narrate(k.math ? "$" + k.t + "$" : " " + k.t + " ", lessonLang, opts, parse, st);
    return spokenLetters(runs.map((r) => r.text).join(" "));
  });
}

// ---------------------------------------------------------------- code narration
const CODE_SKIP = new Set(["for", "while", "if", "else", "elseif", "end", "function", "return", "switch", "case", "do", "in", "not", "and", "or", "print", "int", "float", "double", "void", "main", "size", "length", "disp", "figure", "sizeof", "printf"]);
/** What a code block says out loud (the board shows the code itself): its own comments when it has them, otherwise its loops and the
 *  functions it calls. Always one or two short sentences (<= ~30 words); never reads the code symbol by symbol. */
export function codeSpeech(code: string, lang: Lang): string {
  const ar = lang === "ar";
  const lines = String(code || "").split(/\r?\n/);
  const comments: string[] = [];
  for (const l of lines) {
    const m = /(?:^|\s)(?:%+|\/\/+|#(?!\s*(?:include|define)\b))\s*([^\n]{3,80})$/.exec(l.trim());
    const c = m?.[1]?.replace(/[-=*_~]{3,}/g, " ").replace(/\s+/g, " ").trim();
    if (c && /[A-Za-z\u0600-\u06FF]{3}/.test(c) && !comments.includes(c)) comments.push(c.replace(/[.:;,]+$/, ""));
  }
  if (comments.length) {
    const said = comments.slice(0, 3).join(ar ? " ، " : ", ");
    return ar ? `هذا الكود: ${said}.` : `This code: ${said}.`;
  }
  const code0 = lines.join("\n");
  const loops = (code0.match(/\b(for|while)\b/g) || []).length;
  const calls: string[] = [];
  for (const m of code0.matchAll(/\b([A-Za-z][A-Za-z0-9_]{2,})\s*\(/g)) {
    const w = m[1];
    if (!CODE_SKIP.has(w.toLowerCase()) && !calls.some((c) => c.toLowerCase() === w.toLowerCase())) calls.push(w);
  }
  const parts: string[] = [];
  if (loops) parts.push(ar ? (loops > 1 ? "حلقات تكرار" : "حلقة تكرار") : loops > 1 ? `${loops === 2 ? "two" : "several"} nested or repeated loops` : "a loop");
  if (calls.length) parts.push((ar ? "تستدعي " : "calls ") + calls.slice(0, 4).join(ar ? " ، " : ", "));
  if (!parts.length) return ar ? "كما في المثال البرمجي الظاهر." : "as shown in the code example.";
  return ar ? `هذا الكود فيه ${parts.join(" و")}.` : `This code uses ${parts.join(" and ")}.`;
}

/** "Z ، . ." -> "Z ." : stand-alone punctuation marks that follow each other collapse to one (a sentence mark wins over a comma). */
export function tidyPunct(t: string): string {
  return t.replace(/(?:\s+[،,.؛;:؟?!]+){2,}(?=\s|$)/g, (m) => {
    const toks = m.trim().split(/\s+/);
    return " " + (toks.find((x) => /[.:؟?!]/.test(x)) || toks[0]);
  }).replace(/^(?:[،,.؛;:]\s+){2,}/, (m) => m.trim().split(/\s+/)[0] + " ");
}

// ---------------------------------------------------------------- language / type
export function detectLang(text: string): Lang {
  let ar = 0, other = 0;
  for (const ch of text) { if (/[ء-يٮ-ۓۺ-ۿ]/.test(ch)) ar++; else if (/[A-Za-z]/.test(ch)) other++; }
  return ar + other === 0 || ar / (ar + other) > 0.5 ? "ar" : "en";
}
export function detectType(text: string, courseName: string, wordCount: number, mathSpans: number): string {
  if (wordCount > 0 && mathSpans / wordCount >= 1 / 60) return "math";
  const c = courseName || "";
  if (/رياضيات|جبر|تفاضل|فيزياء|math|calculus|algebra|physics/i.test(c)) return "math";
  if (/لغة عربية|نحو|بلاغة|أدب|arabic/i.test(c)) return "arabic";
  if (/english|إنجليزي|انجليزي/i.test(c)) return "english";
  return "general";
}

// ---------------------------------------------------------------- markdown -> items
const stripMd = (s: string) => s.replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim();
const countWords = (runs: Run[]) => runs.reduce((n, r) => n + r.text.split(/\s+/).filter(Boolean).length, 0);
const countMath = (s: string) => splitMath(s).filter((p) => p.t === "math").length;
const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((x) => x.trim());

type RawItem = { k: Item["k"]; md?: string; tex?: string; items?: string[]; rows?: string[][]; spoken?: string; spokenItems?: string[]; mute?: number };   // mute = leading display tokens that are shown but not spoken (the "Correct answer:" label)

/** Block-level markdown -> raw items (no narration yet). */
export function markdownToRaw(md: string, skipped: { type: string; why: string }[]): RawItem[] {
  const out: RawItem[] = [];
  const lines = md.replace(/\r/g, "").split("\n");
  let para: string[] = [];
  const flush = () => {
    const t = para.join(" ").trim(); para = [];
    if (!t) return;
    if (/^[A-Za-z][A-Za-z0-9 _]*\s=\s.+/.test(t) && !AR_RE.test(t) && /[-+*/]/.test(t)) out.push({ k: "line", md: t });
    else out.push({ k: "text", md: t });
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) { flush(); continue; }
    const fence = l.match(/^\s*```\s*([\w-]*)/);
    if (fence) {
      flush(); const body: string[] = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      if (fence[1] === "passage") out.push({ k: "text", md: body.join(" ").trim() });
      else out.push({ k: "code", md: body.join("\n") });
      continue;
    }
    if (/^\s*\$\$/.test(l) || /^\s*\\\[/.test(l)) {
      flush(); let buf = l;
      const closer = /^\s*\$\$/.test(l) ? "$$" : "\\]";
      const opened = l.trim().length;
      if (!(opened > 2 && l.trim().endsWith(closer))) { while (++i < lines.length) { buf += "\n" + lines[i]; if (lines[i].includes(closer)) break; } }
      const tex = buf.replace(/^\s*(\$\$|\\\[)/, "").replace(/(\$\$|\\\])\s*$/, "").trim();
      const aligned = tex.match(/^\\begin\{(aligned|align\*?|split|gathered)\}([\s\S]*)\\end\{\1\}$/);
      if (aligned) {
        for (const row of aligned[2].split(/\\\\/).map((x) => x.replace(/&/g, "").trim()).filter(Boolean)) out.push({ k: "math", tex: row });
      } else out.push({ k: "math", tex });
      continue;
    }
    if (/^\s*\|/.test(l) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flush(); const rows = [cells(l)]; i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      i--; out.push({ k: "table", rows }); continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
      flush(); const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, "").trim());
      i--; out.push({ k: "list", items }); continue;
    }
    if (/^\s*!\[/.test(l)) { flush(); skipped.push({ type: "image", why: "images are not shown in the video" }); continue; }
    const h = l.match(/^\s*#{1,6}\s+(.*)$/);
    if (h) { flush(); out.push({ k: "text", md: h[1].trim() }); continue; }
    para.push(l.replace(/^\s*>\s?/, "").trim());
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- questions
// Every lesson question kind is shown and read the same way: question -> (options) -> pause -> answer -> explanation.
//  complete (fill in the blanks): blanks are drawn as ______ (numbered when there are several) and spoken "blank" / "blank two"; the answers are revealed after the pause
//  mcq, one correct option (2 or more options, true/false too): lettered options, then "Correct answer: B) text"
//  mcq, several correct options (multiSelect): "Choose all the correct answers", then every correct option is listed
//  essay: the model answer (markdown: paragraphs, lists, code, math) is revealed after a longer pause
export type QuestionKind = "complete" | "mcq" | "multi" | "essay";
const BLANK_RE = /\{\{([^{}]+?)\}\}/g;
const HAS_BLANK = /\{\{[^{}]+?\}\}/;
const optText = (x: any): string => (typeof x === "string" ? x : x && typeof x === "object" ? String(x.text ?? x.label ?? x.value ?? "") : x == null ? "" : String(x));
const optionsOf = (b: any): string[] => (Array.isArray(b.options) ? b.options.map(optText).filter((x: string) => x.trim()) : []);
function correctIdx(b: any): number[] {
  const raw = Array.isArray(b.correctIndexes) ? b.correctIndexes : b.correctIndex != null ? [b.correctIndex] : Array.isArray(b.correct) ? b.correct : b.correct != null ? [b.correct] : [];
  return [...new Set(raw.map((n: any) => +n).filter((n: number) => Number.isInteger(n) && n >= 0))].sort((x: any, y: any) => x - y) as number[];
}
export function questionKind(b: any): QuestionKind {
  const opts = optionsOf(b);
  if (b.questionKind === "complete" || (!opts.length && HAS_BLANK.test(String(b.prompt ?? b.q ?? "")))) return "complete";
  if (b.questionKind === "essay" || !opts.length) return "essay";
  return b.multiSelect === true || correctIdx(b).length > 1 ? "multi" : "mcq";
}
const AR_LETTERS = ["أ", "ب", "ج", "د", "هـ", "و", "ز", "ح", "ط", "ي"];
const EN_LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];

/** A lesson question block -> board items (+ pause in seconds before an item). */
export function questionItems(b: any, lang: Lang): { r: RawItem; pause?: number }[] {
  const ar = lang === "ar";
  const out: { r: RawItem; pause?: number }[] = [];
  const push = (r: RawItem, pause?: number) => { out.push({ r, ...(pause ? { pause } : {}) }); };
  const kind = questionKind(b);
  const prompt = String(b.prompt ?? b.q ?? "").trim();
  const L = ar ? AR_LETTERS : EN_LETTERS;
  // markdown -> items; `prefix` goes in front of the first paragraph (or is its own line when the text starts with a list / code); `spoken` = same text as it should be read
  const md = (text: string, prefix = "", pause?: number, spoken?: string) => {
    if (!text.trim()) return;
    const raw = markdownToRaw(text, []);
    const sp = spoken != null ? markdownToRaw(spoken, []) : null;
    const same = !!sp && sp.length === raw.length;
    raw.forEach((r0, i) => {
      let r: RawItem = r0;
      if (same && sp![i].k === r.k) {
        if (r.k === "text") r = { ...r, spoken: sp![i].md };
        else if (r.k === "list") r = { ...r, spokenItems: sp![i].items };
      }
      if (i === 0 && prefix) {
        if (r.k === "text") r = { ...r, md: prefix + r.md, ...(r.spoken != null ? { spoken: prefix + r.spoken } : {}) };
        else { push({ k: "text", md: prefix.trim() }, pause); push(r); return; }
      }
      push(r, i === 0 ? pause : undefined);
    });
  };
  const qLabel = ar ? "سؤال: " : "Question: ";
  const correct1 = ar ? "الإجابة الصحيحة: " : "Correct answer: ";
  const correctN = ar ? "الإجابات الصحيحة:" : "Correct answers:";

  if (kind === "complete") {
    const answers = [...prompt.matchAll(BLANK_RE)].map((m) => m[1].split("|").map((x) => x.trim()).filter(Boolean));
    let n = 0;
    const shown = prompt.replace(BLANK_RE, () => (answers.length > 1 ? `(${++n})______` : "______"));
    n = 0;
    const spoken = prompt.replace(BLANK_RE, () => ` ${ar ? "فراغ" : "blank"}${answers.length > 1 ? " " + ++n : ""} `);
    md(shown, qLabel, undefined, spoken);
    const first = answers.map((a) => a[0] ?? "");
    if (first.length === 1) push({ k: "text", md: correct1 + first[0], spoken: first[0], mute: 2 }, 4);
    else if (first.length) { push({ k: "text", md: correctN }, 4); push({ k: "list", items: first.map((a, i) => `${i + 1}: ${a}`) }); }
  } else if (kind === "essay") {
    md(prompt, qLabel);
    md(String(b.modelAnswer ?? b.answer ?? ""), ar ? "الإجابة النموذجية: " : "Model answer: ", 6);
  } else {
    const opts = optionsOf(b);
    md(prompt, qLabel);
    if (kind === "multi") push({ k: "text", md: ar ? "اختر كل الإجابات الصحيحة." : "Choose all the correct answers." });
    push({ k: "list", items: opts.map((x, i) => `${L[i] ?? i + 1}) ${x}`) });
    const idx = correctIdx(b).filter((i) => i < opts.length);
    if (idx.length === 1) push({ k: "text", md: `${correct1}${L[idx[0]] ?? idx[0] + 1}) ${opts[idx[0]]}`, spoken: `${L[idx[0]] ?? idx[0] + 1}) ${opts[idx[0]]}`, mute: 2 }, 3);
    else if (idx.length) { push({ k: "text", md: correctN }, 3); push({ k: "list", items: idx.map((i) => `${L[i] ?? i + 1}) ${opts[i]}`) }); }
  }
  md(String(b.explanation ?? ""), ar ? "التوضيح: " : "Explanation: ");
  return out;
}

// ---------------------------------------------------------------- storyboard
export type LessonRow = { id: string; slug?: string | null; title: string; description?: string | null; content: any; password_protected?: boolean };

function buildLessonParts(lesson: LessonRow, o: VideoOpts, parse: KatexParse): {
  error?: string;
  parts?: Scene[][];
  pagesAt?: number[];
  scenes?: Scene[];
  lang?: Lang;
  mathLang?: Lang;
  type?: string;
  q?: any;
  warnings?: string[];
  voice?: string;
  audio?: any;
  youtube?: any;
  skipped?: any[];
} {
  if (lesson.password_protected) return { error: "protected" };
  const sections: any[] = Array.isArray(lesson.content?.sections) ? lesson.content.sections : [];
  if (!sections.length) return { error: "empty" };
  const includeHidden = o.includeHidden !== false;
  const skipped: any[] = [];
  const allText = sections.map((s) => (Array.isArray(s.blocks) ? s.blocks.filter((b: any) => b?.type === "markdown").map((b: any) => b.body || "").join(" ") : String(s.content || ""))).join(" ");
  const lang: Lang = o.language === "ar" || o.language === "en" ? (o.language as Lang) : detectLang(lesson.title + " " + allText);
  const mathLang: Lang = o.mathLang === "ar" ? "ar" : "en";
  const PART_WORDS_LANG = partWords(lang);
  const type = o.lessonType && o.lessonType !== "auto" ? o.lessonType : detectType(allText, o.courseName || "", allText.split(/\s+/).filter(Boolean).length, countMath(allText));
  const nopts: NarrOpts = { mathLang, pronounce: o.pronounce };
  const say = (md: string, role?: string) => narrate(md, lang, nopts, parse).map((r) => (role && !r.role ? { ...r, role } : r));

  const sw = (md: string) => spokenWeights(md, lang, nopts, parse);
  const mk = (r: RawItem): Item | null => {
    switch (r.k) {
      case "text": return { k: "text", md: r.md, say: say(r.spoken ?? r.md ?? ""), sw: sw(r.md || "").map((w, i) => (i < (r.mute || 0) ? 1 : w)) };
      case "line": return { k: "line", md: r.md, say: say(r.md || "") };
      case "math": {
        let sp = ""; try { sp = mathToSpeech(r.tex!, mathLang, parse); } catch { /* invalid TeX: shown as text by the kit, spoken as-is */ sp = ""; }
        return { k: "math", tex: r.tex, say: sp ? [{ lang: mathLang, text: sp, role: "math" }] : [] };
      }
      case "list": return { k: "list", items: r.items, say: say((r.spokenItems ?? r.items!).join(" . ")), sw: r.items!.flatMap((l) => sw(l)) };
      case "table": {
        const [head, ...body] = r.rows!;
        const spoken = body.map((row) => row.map((cell, ci) => (ci === 0 || !head[ci] ? cell : `${head[ci]} ${cell}`)).join(lang === "ar" ? " ، " : " , ")).join(" . ");
        const head0 = head.map((c) => Math.max(1, spokenLetters(c) >> 2));   // header cells are written fast (they are only spoken inside the rows)
        const swc = [...head0, ...body.flatMap((row) => row.map((cell, ci) => sw(ci === 0 || !head[ci] ? cell : `${head[ci]} ${cell}`).reduce((a, b) => a + b, 0)))];
        return { k: "table", rows: r.rows, say: say(spoken), sw: swc };
      }
      case "code": return { k: "code", md: r.md, say: say(codeSpeech(r.md || "", lang)) };
    }
    return null;
  };

  const scenes: Scene[] = [];
  const titleItem = (t: string): Item => ({ k: "title", md: stripMd(t), say: say(stripMd(t)), sw: sw(stripMd(t)) });

  // intro scene (title + description), only when the lesson has a description
  if (lesson.title && lesson.description) {
    scenes.push({ id: "intro", style: "", bgImage: null, items: [titleItem(lesson.title), { k: "text", md: lesson.description, say: say(lesson.description), sw: sw(lesson.description) }] });
  }

  sections.forEach((s, si) => {
    if (s.defaultHidden && !includeHidden) { skipped.push({ section: s.id || String(si + 1), type: "section", why: "hidden section (includeHidden=false)" }); return; }
    const all: Item[] = [];
    const add = (r: RawItem, pauseBefore?: number) => { const it = mk(r); if (it) { if (pauseBefore) it.pauseBefore = pauseBefore; all.push(it); } };
    const blocks: any[] = Array.isArray(s.blocks) ? s.blocks : typeof s.content === "string" ? [{ type: "markdown", body: s.content }] : [];
    for (const b of blocks) {
      if (!b) continue;
      if (b.type === "markdown") { markdownToRaw(String(b.body || ""), skipped).forEach((r) => add(r)); continue; }
      if (b.type === "question") { for (const q of questionItems(b, lang)) add(q.r, q.pause); continue; }
      skipped.push({ section: s.id || String(si + 1), type: b.type, why: b.type === "media" ? `${b.kind || "media"} is not rendered in the video` : "reference blocks are not rendered in the video" });
    }
    const title = s.title || (lang === "ar" ? `قسم ${si + 1}` : `Section ${si + 1}`);
    // a first line that only repeats the section title (a "## Title" heading) is dropped: the title scene already shows and says it
    const nz = (x: string) => stripMd(String(x || "")).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    if (all[0]?.k === "text" && nz(all[0].md || "") && nz(all[0].md || "") === nz(title)) all.shift();
    // an oversized section becomes several scenes (title repeated)
    let chunk: Item[] = [], words = 0, n = 0;
    const flushScene = () => {
      if (!chunk.length) return;
      scenes.push({ id: `s${si + 1}${n ? String.fromCharCode(97 + Math.min(n, 25)) : ""}`, style: "", bgImage: null, items: [titleItem(title), ...chunk] });
      n++; chunk = []; words = 0;
    };
    for (const it of all) {
      const w = countWords(it.say);
      if (chunk.length && words + w > PART_WORDS_LANG / 2) flushScene();
      chunk.push(it); words += w;
    }
    flushScene();
  });

  // The board style changes at every PAGE (the kit paginates and assigns the exact styles, layout.mjs); here an estimate (~60 spoken words per page) keeps the rotation continuing
  // across scenes and parts when the kit has no exact page count of the earlier parts: scene.style = style of its first page, part.pageBase = estimated pages before this part.
  const estPages = (sc: Scene) => Math.max(1, Math.round(sc.items.reduce((n, it) => n + countWords(it.say), 0) / 60));
  let pagesBefore = 0; const pagesAt: number[] = [];
  scenes.forEach((sc) => { pagesAt.push(pagesBefore); sc.style = STYLE_ORDER[pagesBefore % STYLE_ORDER.length]; sc.bgImage = o.bgImages?.[sc.style] || null; pagesBefore += estPages(sc); });

  // parts of <= partWords(lang) spoken words, split on scene boundaries
  const parts: Scene[][] = [[]];
  let pw = 0;
  for (const sc of scenes) {
    const w = sc.items.reduce((n, it) => n + countWords(it.say), 0);
    if (parts[parts.length - 1].length && pw + w > PART_WORDS_LANG) { parts.push([]); pw = 0; }
    parts[parts.length - 1].push(sc); pw += w;
  }
  const q = QUALITIES[o.quality || "720p30"] || QUALITIES["720p30"];
  const warnings: string[] = [];
  let voice = "offline", audio: any = null;
  const want = String(o.voice || "offline").trim() || "offline";
  if (want.toLowerCase() === "external") { voice = "external"; audio = { v: 2, mode: "external", dir: "ext", fallback: "error" }; }
  else if (want.toLowerCase() !== "offline") {
    const pv = parseVoice(want), base = cleanAudioBase(o.audioBase);
    if (!pv) warnings.push(`voice "${want}" is not a valid id (use "provider" or "provider:voice"); the offline voice is used.`);
    else if (!base) warnings.push(`voice "${want}" is not available yet (the server has no AI-voice audio library configured); the offline voice is used.`);
    else {
      voice = `${pv.provider}:${pv.voice}`;
      audio = { v: 1, provider: pv.provider, voice: pv.voice, base, ext: /^[a-z0-9]{2,4}$/i.test(o.audioExt || "") ? String(o.audioExt).toLowerCase() : "mp3", key: "sha256(provider|voice|lang|text)", fallback: "offline" };
    }
  }
  // YouTube-ready block (read by the kit: brand.mjs makes intro / outro / thumbnail, youtube.mjs makes captions, chapters, description, title)
  const yo = o.youtube;
  let youtube: any = undefined;
  if (yo && (yo.enabled || yo.intro || yo.outro)) {
    const totalWords = scenes.reduce((n, sc) => n + sc.items.reduce((m, it) => m + countWords(it.say), 0), 0);
    youtube = {
      enabled: !!yo.enabled, intro: !!yo.intro, outro: !!yo.outro, introSeconds: INTRO_SECONDS, outroSeconds: yo.outroSeconds || OUTRO_SECONDS,
      title: lesson.title, courseName: o.courseName || "", creatorHandle: yo.creatorHandle || null,
      shortUrl: `${SITE_HOST}/lesson/${lesson.slug || lesson.id}`, questionCount: yo.questionCount || 0,
      estimatedMinutes: Math.max(1, Math.round(totalWords * secPerWord(lang) / 60)),
    };
  }
  return { parts, pagesAt, scenes, lang, mathLang, type, q, warnings, voice, audio, youtube, skipped };
}

function makePartStoryboard(built: ReturnType<typeof buildLessonParts>, lesson: LessonRow, o: VideoOpts, partIndex: number) {
  const parts = built.parts!;
  const pageBase = partIndex > 1 && partIndex <= parts.length ? built.pagesAt![built.scenes!.indexOf(parts[partIndex - 1][0])] || 0 : 0;
  return {
    v: 2,
    lesson: { id: lesson.id, title: lesson.title, lang: built.lang, type: built.type, url: o.url || "" },
    ...(built.youtube ? { youtube: built.youtube } : {}),
    part: { i: partIndex, n: parts.length, pageBase },
    bgImages: o.bgImages || {},
    video: built.q,
    backend: o.backend === "manim" ? "manim" : "chromium",
    writing: cleanWriting(o.writing),
    voice: built.voice,
    mathLang: built.mathLang,
    scenes: parts[partIndex - 1],
    audio: built.audio,
    skipped: built.skipped,
  };
}

export function buildStoryboard(lesson: LessonRow, o: VideoOpts, parse: KatexParse): { error?: string; storyboard?: any; warnings?: string[] } {
  const built = buildLessonParts(lesson, o, parse);
  if (built.error) return { error: built.error };
  const part = Math.max(1, o.part || 1);
  if (part > built.parts!.length) return { error: `part ${part} does not exist; the lesson has ${built.parts!.length} part(s)` };
  return { storyboard: makePartStoryboard(built, lesson, o, part), warnings: built.warnings };
}

/** Builds every part's storyboard in a SINGLE pass (avoids re-parsing KaTeX/markdown N times on long lessons). */
export function buildAllStoryboards(lesson: LessonRow, o: VideoOpts, parse: KatexParse): { error?: string; storyboards?: any[]; warnings?: string[] } {
  const built = buildLessonParts(lesson, o, parse);
  if (built.error) return { error: built.error };
  const storyboards = built.parts!.map((_, idx) => makePartStoryboard(built, lesson, o, idx + 1));
  return { storyboards, warnings: built.warnings };
}

// ---------------------------------------------------------------- tool output (pure; the kit is passed in)
export const SEC_PER_WORD = 0.6;      // Arabic/mixed; measured: 539 words = 332 s, 736 words = 403 s (pauses, math pacing, 3 s before answers included)
export const SEC_PER_WORD_EN = 0.46;  // English (math lesson); measured 2026-12-10: 324 words = 148 s
export const secPerWord = (lang: Lang): number => (lang === "en" ? SEC_PER_WORD_EN : SEC_PER_WORD);
export const KIT_RULE = "Do not conclude that something cannot be installed. Follow this recipe exactly; a failed `pip install manim` or a missing browser is expected and has a fix (see FIXES).";
export const KIT_FIXES = [
  "`pip install manim` fails (manimpango build) -> do NOT use it. Chromium is the renderer; Manim is only for backend=\"manim\" (micromamba: download github.com/mamba-org/micromamba-releases/releases/latest/download/micromamba-linux-64, `MAMBA_ROOT_PREFIX=~/mamba ./micromamba create -y -n m -c conda-forge manim`, ~2 min).",
  "Remotion/Playwright try to download a browser and hang (blocked) -> use the preinstalled Chromium or @sparticuz/chromium (browser.mjs does this).",
  "sherpa-onnx \"Failed to convert text to token IDs\" -> version 2.x; pin sherpa-onnx==1.12.40.",
  "Chromium launch fails with missing libs -> `npm i @sparticuz/chromium` (browser.mjs falls back to it automatically).",
  "Only npm, PyPI, conda-forge and github.com release/raw URLs are reachable; Google fonts, Hugging Face, CDNs are blocked. Do not retry blocked hosts.",
];

/** Where the kit comes from. `base` = public raw.githubusercontent.com folder that holds scripts/video-kit/* (server secret VIDEO_KIT_BASE),
 *  `hashes` = sha256 of every kit file with LF line endings (generated into video-kit.ts), `version` = short id of that set.
 *  Without `base` (or with `inline`) the kit files are written into the install block as heredocs, as before. */
export type KitSource = { base?: string | null; hashes?: Record<string, string>; version?: string; inline?: boolean;
  /** storyboard file name -> short-lived download (Supabase Storage signed URL) + sha256 of the JSON text; set by index.ts when VIDEO_STORYBOARD_REMOTE=1 and the upload worked. Claude then
   *  runs one short `curl` instead of retyping 20-60 KB of JSON (the main cost of the tool); without an entry the heredoc is written as before. */
  storyboards?: Record<string, { url: string; sha256: string }> };

const storyboardWords = (sb: any): number => sb.scenes.reduce((a: number, s: any) => a + s.items.reduce((b: number, it: any) => b + it.say.reduce((c: number, r: any) => c + r.text.split(/\s+/).length, 0), 0), 0);
const KIT_EOF = "KIT_EOF";
/** The shell lines that put one storyboard into ~/lessonvideo: a hash-checked download when `src.storyboards` has it, else the heredoc. */
export function storyboardBlock(name: string, sb: any, src: KitSource = {}): string {
  const r = src.storyboards?.[name];
  if (!r || !/^https:\/\/[^\s"'`$\\]+$/.test(r.url) || !/^[0-9a-f]{64}$/.test(r.sha256)) return heredoc(name, JSON.stringify(sb));
  return `curl -fsSL --retry 3 "${r.url}" -o ${name} && echo "${r.sha256}  ${name}" | sha256sum -c --quiet && echo "[storyboard] ok ${name}" || echo "[storyboard] FAILED ${name}: do NOT retype the storyboard. Ask the user to allow the host of the URL above in the network settings, then run this line again. Use storyboard_inline=true only if they cannot"\n`;
}
const heredoc = (name: string, body: string) => `cat > ${name} <<'${KIT_EOF}'\n${body.replace(/\n$/, "")}\n${KIT_EOF}\n`;

/** The shell lines that put the kit into ~/lessonvideo: a short download + sha256 check when `src` allows it, otherwise one heredoc per file. "" when `kit` is null. */
export function kitBlock(kit: Record<string, string> | null, src: KitSource = {}): string {
  if (!kit) return "";
  const base = !src.inline && src.base && src.hashes ? cleanAudioBase(src.base) : null;
  let sh = "";
  if (base && src.hashes) {
    // short block: download + verify (CR stripped first, the hashes are over LF text); a failed check says how to get the inline kit
    const names = Object.keys(kit);
    sh += `for f in ${names.join(" ")}; do curl -fsSL --retry 3 "${base}/$f" | tr -d '\\r' > "$f" || echo "[kit] download failed: $f"; done\n`;
    sh += `cat > kit.sha256 <<'${KIT_EOF}'\n${names.map((f) => `${src.hashes![f]}  ${f}`).join("\n")}\n${KIT_EOF}\n`;
    sh += `sha256sum -c --quiet kit.sha256 && echo "[kit] ok ${src.version || ""}" || echo "[kit] FAILED: call create_lesson_video again with kit_inline=true"\n`;
  } else for (const [name, body] of Object.entries(kit)) sh += heredoc(name, body);
  return sh;
}

/** Files of the YouTube mode; deleted when a lesson starts so a different lesson's intro / outro / captions are never joined or delivered. */
export const YT_LEFTOVERS = "intro.mp4 outro.mp4 thumbnail.png lesson_full.srt description.txt title.txt brand.json";
/** The "what to do" lines of the YouTube mode (run after the LAST part): intro/outro/thumbnail, join, captions + chapters + description. [] when the mode is off. */
export function youtubeSteps(sb: any, n: number, i: number): string[] {
  const y = sb.youtube;
  if (!y || i < n) return [];
  const clips = [y.intro ? `intro (${y.introSeconds} s)` : "", y.outro ? `outro (${y.outroSeconds} s)` : ""].filter(Boolean).join(" and ");
  return [
    `## YouTube-ready (youtube=true): after the LAST part is rendered`,
    `a. \`node ~/lessonvideo/brand.mjs\` makes ${[clips, y.enabled ? "thumbnail.png" : ""].filter(Boolean).join(" + ") || "nothing (all off)"} (Chromium, ~20 s). Run it BEFORE concat.sh: concat.sh puts intro.mp4 first and outro.mp4 last when they exist (and checks that every clip has the same codec, size, fps and audio).`,
    `b. \`bash ~/lessonvideo/concat.sh lesson_full.mp4 ${n}\` joins [intro] + ${n} part(s) + [outro] into lesson_full.mp4 (printed as \`OUTPUT:\`).`,
    ...(y.enabled ? [
      `c. \`node ~/lessonvideo/youtube.mjs\` writes lesson_full.srt (captions) and description.txt (lesson title, lesson link, creator link, chapter list) from the per-part timelines; it prints one \`WARNING:\` line per problem (for example a part with no timeline: its captions/chapters are skipped) and says when the lesson is too short for chapters.`,
      `d. Give the user, with present_files: lesson_full.mp4, thumbnail.png, lesson_full.srt, description.txt (all in /mnt/user-data/outputs, printed as \`OUTPUT:\`). Tell them to upload the SRT in YouTube Studio -> Subtitles, paste description.txt (chapters need 0:00 first, at least 3, 10 s each), use thumbnail.png, and use the lesson title as the video title.`,
    ] : []),
    "",
  ];
}

export function formatVideoResult(sb: any, kit: Record<string, string> | null, warnings: string[], src: KitSource = {}): string {
  let sh = "mkdir -p ~/lessonvideo && cd ~/lessonvideo\n" + kitBlock(kit, src);
  sh += storyboardBlock("storyboard.json", sb, src);
  if (sb.part.i === 1) sh += `rm -f ${YT_LEFTOVERS} storyboard_*.json timeline_*.json\n`; // a new lesson: nothing of an earlier one may be joined or delivered
  const n = sb.part.n, i = sb.part.i;
  const words = storyboardWords(sb);
  const lines = [
    `# Lesson video: ${sb.lesson.title} — part ${i} of ${n}`,
    `Language: ${sb.lesson.lang}, type: ${sb.lesson.type}, ${sb.scenes.length} scenes, ~${words} spoken words (~${Math.round(words * secPerWord(sb.lesson.lang) / 6) / 10} min of video; rendering takes about as long as the video, in several run.sh calls). Voice: ${sb.voice}. Renderer: ${sb.backend}.`,
    "",
    `RULE: ${KIT_RULE}`,
    "",
    "## What to do (run these in your sandbox, in order)",
    kit ? "1. Run the install block below (writes the kit and this part's storyboard into ~/lessonvideo)." : "1. Run the block below (writes this part's storyboard into ~/lessonvideo; the kit from the first call is reused).",
    ...(kit ? ["2. `bash ~/lessonvideo/setup.sh` (installs fonts/KaTeX/voice models, ~1-3 min the first time, then instant)."] : []),
    `${kit ? 3 : 2}. \`bash ~/lessonvideo/run.sh lesson_part_${i}.mp4\` (prints one REPORT line; the mp4 is ~/lessonvideo/lesson_part_${i}.mp4). **One call stops after ~4 min and prints \`CONTINUE\` when the part is not finished: run the exact same command again (it resumes from its cache) until the REPORT line appears. This is normal, not an error.**`,
    `${kit ? 4 : 3}. run.sh also copies the mp4 to /mnt/user-data/outputs (printed as \`OUTPUT:\`) and writes a contact sheet jpg (\`CONTACT:\`): look at it once to check that no text runs off the board, then give the mp4 to the user with present_files.${n > i ? ` Then call create_lesson_video again with part=${i + 1}, include_kit=false (parts 1..${n}).` : n > 1 ? ` This was the last part: ${sb.youtube ? "do the YouTube-ready steps below (they join the parts too)." : `run \`bash ~/lessonvideo/concat.sh lesson_full.mp4 ${n}\` to join the ${n} parts into one lesson_full.mp4 (printed as \`OUTPUT:\`) and give that file to the user too.`}` : sb.youtube ? " This was the last part: do the YouTube-ready steps below." : " This was the last part."}`,
    ...(i === 1 && n > 1 ? ["", `This lesson has ${n} parts of about the same length. Tell the user the total (~${n} x the minutes above) and render the parts one after another.`] : []),
    "",
    ...(sb.voice === "external" ? [
      "## External voice-over (voice=\"external\")",
      `Word timings are optional: if the user gives an ElevenLabs API key, save it to ~/lessonvideo/ext/elevenlabs.key (never print it) and run.sh aligns their audio itself (allow api.elevenlabs.io).\nBefore run.sh: \`mkdir -p ~/lessonvideo/ext\` and copy the user's audio files (and optional words.json / .srt) into it, keeping their names: \`part${i}.mp3|wav|m4a|ogg|flac\` (one file for the whole part) or \`p${i}-<scene>-i<n>.mp3\` (one per segment), timings \`part${i}.json\` / \`part${i}.srt\` or \`<id>.json\` / \`<id>.srt\`. If the user has no audio yet, call create_lesson_video with voice_script=true to get the voice script for them. If run.sh prints ERROR lines (missing segments, audio too short/long, words.json that does not match the script), show them to the user unchanged and ask for the corrected file; do NOT switch to the offline voice unless the user asks (set EXT_ALLOW_MISSING=1 to let missing segments use it).`,
      "",
    ] : []),
    ...youtubeSteps(sb, n, i),
    "Do not edit the storyboard or the kit, do not summarize or re-render by hand, and do not replace the voices: the voice-over is the most important part of the video.",
    "",
    "## FIXES (known failures)",
    ...KIT_FIXES.map((f) => `- ${f}`),
    ...(sb.skipped.length ? ["", "## Skipped in the video", ...sb.skipped.map((s: any) => `- ${s.section ? "section " + s.section + ": " : ""}${s.type} — ${s.why}`)] : []),
    ...(warnings.length ? ["", ...warnings.map((w) => `WARNING: ${w}`)] : []),
    "",
    "## Install block",
    "```bash",
    sh.trimEnd(),
    "```",
  ];
  return lines.join("\n");
}

/** `all_parts=true` render mode limits: every part's storyboard is written by ONE install block, so the tool output must stay small
 *  (about 20 KB per part) and the sandbox must be able to render it (offline voice only: an external voice needs one audio file per part). */
export const ALL_PARTS_MAX_PARTS = 8;
export const ALL_PARTS_MAX_BYTES = 150_000;

/** null = the all-parts block can be used; otherwise the reason (English, for the WARNING line) why the normal one-part output is returned instead. */
export function allPartsBlocker(n: number, voice: string, totalBytes = 0): string | null {
  if (n <= 1) return null; // a single part: the normal output already is "all parts"
  if (voice !== "offline") return `all_parts=true renders only with the offline voice (voice="${voice}" needs its own audio per part); showing part 1 only — call once per part.`;
  if (n > ALL_PARTS_MAX_PARTS) return `all_parts=true supports at most ${ALL_PARTS_MAX_PARTS} parts but this lesson has ${n}; showing part 1 only — call once per part.`;
  if (totalBytes > ALL_PARTS_MAX_BYTES) return `all_parts=true: the ${n} storyboards are ${Math.round(totalBytes / 1000)} KB (limit ${Math.round(ALL_PARTS_MAX_BYTES / 1000)} KB); showing part 1 only — call once per part.`;
  return null;
}

/** One answer that renders the WHOLE lesson: kit + storyboard_1..N.json in one install block, then `run_all.sh N` until it prints ALL DONE. `sbs` = parts 1..N in order. */
export function formatAllPartsResult(sbs: any[], kit: Record<string, string> | null, warnings: string[], src: KitSource = {}): string {
  const n = sbs.length, first = sbs[0];
  let sh = "mkdir -p ~/lessonvideo && cd ~/lessonvideo\n" + kitBlock(kit, src);
  sbs.forEach((sb, k) => { sh += storyboardBlock(`storyboard_${k + 1}.json`, sb, src); });
  sh += "rm -f .part_*.ok lesson_part_*.mp4 lesson_full.mp4 .done " + YT_LEFTOVERS + "\n"; // a different lesson's leftovers must not count as finished parts
  const words = sbs.reduce((a, sb) => a + storyboardWords(sb), 0);
  const minutes = Math.round(words * secPerWord(first.lesson.lang) / 6) / 10;
  const calls = Math.max(1, Math.ceil(minutes * 1.1 / 4.4));
  const skipped = sbs.flatMap((sb, k) => sb.skipped.map((s: any) => `- part ${k + 1}${s.section ? ", section " + s.section : ""}: ${s.type} — ${s.why}`));
  const lines = [
    `# Lesson video: ${first.lesson.title} — all ${n} parts`,
    `Language: ${first.lesson.lang}, type: ${first.lesson.type}, ${sbs.reduce((a, sb) => a + sb.scenes.length, 0)} scenes in ${n} parts, ~${words} spoken words (~${minutes} min of video; rendering takes about as long as the video, in several run_all.sh calls). Voice: ${first.voice}. Renderer: ${first.backend}.`,
    "",
    `RULE: ${KIT_RULE}`,
    "",
    "## What to do (run these in your sandbox, in order)",
    kit ? `1. Run the install block below (writes the kit and the ${n} storyboards storyboard_1.json ... storyboard_${n}.json into ~/lessonvideo).` : `1. Run the block below (writes the ${n} storyboards into ~/lessonvideo; the kit from the first call is reused).`,
    ...(kit ? ["2. `bash ~/lessonvideo/setup.sh` (installs fonts/KaTeX/voice models, ~1-3 min the first time, then instant)."] : []),
    `${kit ? 3 : 2}. \`bash ~/lessonvideo/run_all.sh ${n}\` renders all ${n} parts one after another (lesson_part_1.mp4 ... lesson_part_${n}.mp4) and joins them into lesson_full.mp4. **One call stops after ~4.5 min and prints \`CONTINUE\` (exit code 3) while parts are left: run the exact same command again (it resumes from its cache and skips finished parts) until it prints \`ALL DONE\`. This is normal, not an error.** Expect about ${calls} call${calls === 1 ? "" : "s"}.`,
    `${kit ? 4 : 3}. Each part prints an \`OUTPUT:\` line and a \`CONTACT:\` line (contact sheet jpg): look at the contact sheets once to check that no text runs off the board. Then give lesson_full.mp4 (the last \`OUTPUT:\` line) to the user with present_files; the individual parts are optional extras.`,
    "",
    `This lesson has ${n} parts of about the same length, ~${minutes} min in total. Tell the user the total before the first run_all.sh call.`,
    "",
    ...youtubeSteps(first, n, n),
    "Do not edit the storyboards or the kit, do not summarize or re-render by hand, and do not replace the voices: the voice-over is the most important part of the video.",
    "",
    "## FIXES (known failures)",
    ...KIT_FIXES.map((f) => `- ${f}`),
    ...(skipped.length ? ["", "## Skipped in the video", ...skipped] : []),
    ...(warnings.length ? ["", ...warnings.map((w) => `WARNING: ${w}`)] : []),
    "",
    "## Install block",
    "```bash",
    sh.trimEnd(),
    "```",
  ];
  return lines.join("\n");
}
