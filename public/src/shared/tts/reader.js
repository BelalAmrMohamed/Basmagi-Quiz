// ============================================================================
// public/src/shared/tts/reader.js
// Single read-aloud hub for the whole app (lesson sections, selected text, AI
// Agent messages): one speechSynthesis queue, one highlighter, and a small
// subscribe() API so every UI (toolbar, selection popup, agent button) can show
// the same state. Only one thing is ever spoken at a time.
// ============================================================================

import { getReaderPrefs } from "../../features/lesson/lesson-reader-prefs.js";
import { createSpeechPlayer } from "./speech-player.js";
import { createHighlighter } from "./speech-highlight.js";
import { buildStream, planSpeech, dominantLang } from "./speech-text.js";
import { collectPieces, collectRangePieces, rangeForOffsets } from "./speech-dom.js";
import { listVoices, pickVoice, voiceDisplayName, NO_ARABIC_VOICE_MESSAGE } from "./voice-picker.js";

export { NO_ARABIC_VOICE_MESSAGE };

const VOICE_WAIT_MS = 1800;

export function isTtsSupported() {
  return typeof window !== "undefined" &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof window.SpeechSynthesisUtterance !== "undefined";
}

let player = null;
let highlighter = null;
const listeners = new Set();
let hubState = { active: false, paused: false, owner: null, voiceName: "", lang: "" };

function publish(patch) {
  hubState = { ...hubState, ...patch };
  listeners.forEach((fn) => { try { fn(hubState); } catch (e) { console.error("[reader] listener failed:", e); } });
}

function getPlayer() {
  if (!player) {
    player = createSpeechPlayer({
      synth: window.speechSynthesis,
      createUtterance: (text) => new window.SpeechSynthesisUtterance(text),
      getVoices: listVoices,
      getPrefs: () => getReaderPrefs(),
    });
  }
  return player;
}

export function getHighlighter() {
  if (!highlighter) highlighter = createHighlighter();
  return highlighter;
}

export function getReadingState() { return hubState; }

/** cb(state) on every change; returns an unsubscribe function. */
export function subscribeReading(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Resolves once voices are loaded (or after a short timeout). */
export function whenVoicesReady(timeout = VOICE_WAIT_MS) {
  return new Promise((resolve) => {
    if (!isTtsSupported()) { resolve([]); return; }
    const now = listVoices();
    if (now.length) { resolve(now); return; }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.speechSynthesis.removeEventListener("voiceschanged", finish);
      resolve(listVoices());
    };
    window.speechSynthesis.addEventListener("voiceschanged", finish);
    window.setTimeout(finish, timeout);
  });
}

export function hasArabicVoice(voices = listVoices()) {
  return !!pickVoice(voices, "ar", "");
}

// ── item builders (DOM or text -> speakable plan) ───────────────────────────
function toItem(pieces, { el = null, baseLang }) {
  const stream = buildStream(pieces);
  const { units, sentences } = planSpeech(stream, { baseLang });
  return { el, stream, units, sentences };
}

export function itemFromElement(el, { lessonLang } = {}) {
  const lang = lessonLang || dominantLang(el.textContent || "");
  return toItem(collectPieces(el, { lessonLang: lang }), { el, baseLang: lang });
}

export function itemFromRange(range, { lessonLang } = {}) {
  const lang = lessonLang || dominantLang(range.toString());
  return toItem(collectRangePieces(range, { lessonLang: lang }), { baseLang: lang });
}

export function itemFromText(text, { lessonLang } = {}) {
  const lang = lessonLang || dominantLang(text);
  return toItem([{ kind: "text", text: String(text || ""), node: null, base: 0 }], { baseLang: lang });
}

/** True when any unit of the items needs a voice for `lang`. */
export function itemsNeed(items, lang) {
  return items.some((it) => it?.units?.some((u) => u.lang === lang));
}

// ── playback ────────────────────────────────────────────────────────────────
/**
 * @param {{length:number,get:(i:number)=>any}} source lazily built items
 * @param {object} opts { owner, startIndex, onItemStart, onUnitStart, onWord, onEnd, onError }
 */
export function startReading(source, opts = {}) {
  if (!isTtsSupported()) throw new Error("tts_unsupported");
  const hl = getHighlighter();
  const owner = opts.owner || null;
  const mapRange = (item, from, to) => (item.el || item.stream.pieces.some((p) => p.node)
    ? rangeForOffsets(item.stream, from, to)
    : null);
  hl.clear();
  return getPlayer().play(source, {
    onItemStart: (item, index) => {
      hl.setWord(null); hl.setSentence(null); hl.setBlock(item.el);
      opts.onItemStart?.(item, index);
    },
    onUnitStart: (info) => {
      const s = info.item.sentences[info.unit.sentence];
      hl.setSentence(s ? mapRange(info.item, s.start, s.end) : null);
      hl.setWord(null);
      publish({ voiceName: info.voiceName, lang: info.lang });
      opts.onUnitStart?.(info);
    },
    onWord: (info) => {
      hl.setWord(mapRange(info.item, info.from, info.to));
      opts.onWord?.(info);
    },
    onState: ({ active, paused }) => {
      publish({ active, paused, owner: active ? owner : null, ...(active ? {} : { voiceName: "", lang: "" }) });
    },
    onEnd: (reason) => { hl.clear(); opts.onEnd?.(reason); },
    onError: (code, detail) => { hl.clear(); opts.onError?.(code, detail); },
  }, opts.startIndex || 0);
}

export function pauseReading() { getPlayer().pause(); }
export function resumeReading() { getPlayer().resume(); }
export function restartReadingUnit() { getPlayer().restartUnit(); }
export function stopReading() {
  if (!player) return;
  player.stop("stopped");
  highlighter?.clear();
}
export function isReading() { return hubState.active; }

export { voiceDisplayName };
