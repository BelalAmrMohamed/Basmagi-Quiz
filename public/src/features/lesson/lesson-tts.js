// ============================================================================
// public/src/features/lesson/lesson-tts.js
// READ-ALOUD for lesson sections and selected text. Text cleanup, Arabic /
// English voice switching, word + sentence highlighting and voice selection
// live in public/src/shared/tts/*; this file is the lesson-page UI around it.
// ============================================================================

import { getReaderPrefs, setReaderPrefs } from "./lesson-reader-prefs.js";
import { lessonIcon } from "./lesson-icons.js";
import {
  isTtsSupported, whenVoicesReady, hasArabicVoice, itemFromElement, itemFromRange, itemFromText,
  startReading, pauseReading, resumeReading, restartReadingUnit, stopReading,
  getReadingState, subscribeReading, NO_ARABIC_VOICE_MESSAGE,
} from "../../shared/tts/reader.js";
import { dominantLang } from "../../shared/tts/speech-text.js";
import { listVoices, pickVoice, voiceDisplayName } from "../../shared/tts/voice-picker.js";

export { isTtsSupported, stopReading, subscribeReading, getReadingState, NO_ARABIC_VOICE_MESSAGE };

const SPEED_STEPS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const TEXT_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, figcaption";
const STANDALONE_SELECTOR = ".math-block, .code-block-wrapper, pre";
const HAS_ARABIC = /[\u0600-\u06FF]/;

/**
 * Reads a selected fragment. Pass the selection `range` so formulas are read
 * from their TeX (not from the MathML + HTML text) and words get highlighted.
 *
 * @param {string} text
 * @param {Range|null} [range]
 * @returns {Promise<boolean>} true once the browser has accepted the speech
 * @throws {Error} message: tts_unsupported | empty_text | no_arabic_voice
 */
export async function readText(text, range = null) {
  if (!isTtsSupported()) throw new Error("tts_unsupported");
  if (!String(text || "").replace(/\s+/g, " ").trim()) throw new Error("empty_text");
  stopReading();
  await whenVoicesReady();
  let item = null;
  try { item = range && !range.collapsed ? itemFromRange(range) : null; } catch { item = null; }
  if (!item || !item.units.length) item = itemFromText(text);
  if (!item.units.length) throw new Error("empty_text");
  if (item.units.some((u) => u.lang === "ar") && !hasArabicVoice()) throw new Error("no_arabic_voice");
  startReading({ length: 1, get: () => item }, { owner: "selection" });
  return true;
}

export function renderTtsControl(sectionId) {
  if (!isTtsSupported()) {
    return (
      `<div class="lesson-tts lesson-tts--unsupported" data-tts-section="${sectionId}">` +
      `<span class="lesson-tts__status" role="status">القراءة الصوتية غير مدعومة في هذا المتصفح.</span>` +
      `</div>`
    );
  }
  return (
    `<div class="lesson-tts" data-tts-section="${sectionId}">` +
    `<button type="button" class="lesson-tts__btn lesson-tts__btn--play" data-tts-action="toggle" aria-label="استماع لهذا القسم" title="استماع">` +
    lessonIcon("play") +
    `</button>` +
    `<button type="button" class="lesson-tts__btn lesson-tts__btn--stop" data-tts-action="stop" aria-label="إيقاف القراءة" title="إيقاف" hidden>` + lessonIcon("stop") + `</button>` +
    `<label class="lesson-tts__speed"><span class="lesson-tts__speed-label">السرعة</span>` +
    `<select class="lesson-tts__speed-select" data-tts-speed aria-label="سرعة القراءة">` +
    SPEED_STEPS.map((s) => `<option value="${s}">${s}×</option>`).join("") +
    `</select></label>` +
    `<span class="lesson-tts__voice" data-tts-voice title="الصوت المستخدم في القراءة"></span>` +
    `<span class="lesson-tts__status" role="status" aria-live="polite"></span>` +
    `</div>`
  );
}

// Section currently owned by a toolbar (null when nothing from a section plays).
let session = null;
let subscribed = false;
let voicesListenerInstalled = false;

function setStatus(toolbar, message, kind = "") {
  const status = toolbar?.querySelector(".lesson-tts__status");
  if (!status) return;
  status.textContent = message || "";
  status.classList.toggle("is-error", kind === "error");
  status.classList.toggle("is-loading", kind === "loading");
}

/** The toolbar always names a voice: the one playing, else the one that would play. */
function updateVoiceLabel(toolbar, state = getReadingState()) {
  const el = toolbar?.querySelector("[data-tts-voice]");
  if (!el) return;
  const mine = state.active && state.owner === toolbar.dataset.ttsSection;
  const prefs = getReaderPrefs();
  let text = "", missing = false;
  if (mine && state.voiceName) {
    text = `${state.lang === "ar" ? "العربية" : "English"}: ${state.voiceName}`;
  } else if (mine) {
    text = "";
  } else {
    const voices = listVoices();
    const ar = pickVoice(voices, "ar", prefs.ttsVoiceURI);
    if (ar) text = `الصوت: ${voiceDisplayName(ar)}`;
    else if (voices.length) { text = "لا يوجد صوت عربي"; missing = true; }
  }
  el.textContent = text;
  el.classList.toggle("is-missing", missing);
  el.classList.toggle("is-active", mine && !!state.voiceName);
}

function setPlayButtonState(playBtn, state) {
  const states = {
    idle: { icon: "play", label: "استماع لهذا القسم", title: "استماع" },
    speaking: { icon: "pause", label: "إيقاف القراءة مؤقتاً", title: "إيقاف مؤقت" },
    paused: { icon: "play", label: "متابعة القراءة", title: "متابعة" },
  };
  const next = states[state] || states.idle;
  playBtn.innerHTML = lessonIcon(next.icon);
  playBtn.setAttribute("aria-label", next.label);
  playBtn.title = next.title;
}

function paintToolbar(toolbar, mode) {
  const playBtn = toolbar.querySelector(".lesson-tts__btn--play");
  const stopBtn = toolbar.querySelector(".lesson-tts__btn--stop");
  if (playBtn) {
    playBtn.classList.toggle("is-speaking", mode === "speaking");
    playBtn.classList.toggle("is-paused", mode === "paused");
    setPlayButtonState(playBtn, mode);
  }
  if (stopBtn) stopBtn.hidden = mode === "idle";
}

/** Keeps every toolbar in sync with the shared reading hub. */
function syncToolbars(state = getReadingState()) {
  document.querySelectorAll(".lesson-tts:not(.lesson-tts--unsupported)").forEach((toolbar) => {
    const mine = state.active && state.owner === toolbar.dataset.ttsSection;
    paintToolbar(toolbar, !mine ? "idle" : state.paused ? "paused" : "speaking");
    updateVoiceLabel(toolbar, state);
  });
  if (!state.active) session = null;
}

function collectSpeakableBlocks(section) {
  const blocks = [];
  section.querySelectorAll(".lesson-block--markdown").forEach((markdownBlock) => {
    markdownBlock.querySelectorAll(`${TEXT_SELECTOR}, ${STANDALONE_SELECTOR}`).forEach((el) => {
      if (el.matches(TEXT_SELECTOR)) {
        if (el.querySelector(TEXT_SELECTOR)) return; // read the nested leaf instead
      } else {
        // math / code blocks: standalone only when no readable leaf already walks them
        const host = el.parentElement?.closest(TEXT_SELECTOR);
        if (host && !host.querySelector(TEXT_SELECTOR)) return;
        if (el.tagName === "PRE" && el.closest(".code-block-wrapper")) return;
      }
      if (el.closest("[hidden], [aria-hidden='true']")) return;
      if (!(el.textContent || "").trim()) return;
      blocks.push({ el, text: (el.textContent || "").replace(/\s+/g, " ").trim() });
    });
  });
  return blocks;
}

function scrollBlockIntoView(el) {
  const reduced = document.documentElement.getAttribute("data-motion") === "reduced" ||
    (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
}

async function startSection(root, section, toolbar) {
  stopReading();
  const blocks = collectSpeakableBlocks(section);
  if (!blocks.length) {
    setStatus(toolbar, "لا يوجد نص قابل للقراءة في هذا القسم.", "error");
    return;
  }
  const sectionId = section.dataset.sectionId;
  const lessonLang = dominantLang(blocks.map((b) => b.text).join(" "));
  const cache = new Map();
  session = { root, section, sectionId, toolbar, blocks, token: Symbol("tts") };
  const mySession = session;
  document.querySelectorAll(".lesson-tts").forEach((other) => { if (other !== toolbar) setStatus(other, ""); });
  setStatus(toolbar, "");

  if (!listVoices().length) {
    setStatus(toolbar, "جارٍ تجهيز الصوت…", "loading");
    await whenVoicesReady();
    if (session !== mySession) return; // user moved on while voices loaded
    setStatus(toolbar, "");
  }
  if (blocks.some((b) => HAS_ARABIC.test(b.text)) && !hasArabicVoice()) {
    setStatus(toolbar, NO_ARABIC_VOICE_MESSAGE, "error");
    session = null;
    updateVoiceLabel(toolbar);
    return;
  }

  const source = {
    length: blocks.length,
    get: (i) => {
      const block = mySession.blocks[i];
      if (!block) return null;
      if (!cache.has(block.el)) cache.set(block.el, itemFromElement(block.el, { lessonLang }));
      return cache.get(block.el);
    },
  };
  const owner = sectionId;
  startReading(source, {
    owner,
    onItemStart: (item) => { if (item.el) scrollBlockIntoView(item.el); },
    onError: (code) => {
      const t = session?.toolbar || toolbar;
      setStatus(t, code === "no_arabic_voice" ? NO_ARABIC_VOICE_MESSAGE : "حدث خطأ أثناء القراءة الصوتية. حاول مرة أخرى.", "error");
    },
  });
  // The hub marks the toolbar as speaking via syncToolbars (state subscription).
  syncToolbars();
}

function installGlobalListeners() {
  if (!subscribed) {
    subscribed = true;
    subscribeReading((state) => syncToolbars(state));
  }
  if (!voicesListenerInstalled && isTtsSupported()) {
    window.addEventListener("lesson-reader-prefs-change", () => {
      document.querySelectorAll(".lesson-tts:not(.lesson-tts--unsupported)").forEach((t) => updateVoiceLabel(t));
    });
    voicesListenerInstalled = true;
    window.speechSynthesis.addEventListener("voiceschanged", () => {
      document.querySelectorAll(".lesson-tts:not(.lesson-tts--unsupported)").forEach((t) => updateVoiceLabel(t));
    });
  }
}

export function equipTts(root) {
  if (!root) return;
  installGlobalListeners();
  root.querySelectorAll(".lesson-tts").forEach((toolbar) => {
    if (toolbar.classList.contains("lesson-tts--unsupported")) return;
    const speedSelect = toolbar.querySelector("[data-tts-speed]");
    if (speedSelect) speedSelect.value = String(Number(getReaderPrefs().ttsRate) || 1);

    if (session?.sectionId === toolbar.dataset.ttsSection) session.toolbar = toolbar;
    paintToolbar(toolbar, "idle");
    updateVoiceLabel(toolbar);
    syncToolbars();

    toolbar.querySelector('[data-tts-action="toggle"]')?.addEventListener("click", () => {
      const section = toolbar.closest(".lesson-section");
      if (!section) return;
      const state = getReadingState();
      const mine = state.active && state.owner === section.dataset.sectionId;
      if (mine && !state.paused) { pauseReading(); return; }
      if (mine && state.paused) { resumeReading(); return; }
      void startSection(root, section, toolbar);
    });

    toolbar.querySelector('[data-tts-action="stop"]')?.addEventListener("click", () => stopReading());

    speedSelect?.addEventListener("change", (event) => {
      setTtsRate(Number(event.target.value) || 1);
      const state = getReadingState();
      if (state.active && state.owner === toolbar.dataset.ttsSection && !state.paused) restartReadingUnit();
    });
  });

  // A re-render replaced the DOM that is being read: re-point to the new section.
  const state = getReadingState();
  if (session && state.active && !root.contains(session.section)) {
    const newSection = root.querySelector(`.lesson-section[data-section-id="${CSS.escape(session.sectionId)}"]`);
    if (newSection) {
      session.root = root;
      session.section = newSection;
      session.blocks = collectSpeakableBlocks(newSection);
      session.toolbar = newSection.querySelector(`.lesson-tts[data-tts-section="${CSS.escape(session.sectionId)}"]`);
      syncToolbars();
    } else {
      stopReading();
    }
  }
}

export function setTtsRate(rate) {
  setReaderPrefs({ ttsRate: Number(rate) || 1 });
}

/** Arabic voice (kept name for existing callers). */
export function setTtsVoice(voiceURI) {
  setReaderPrefs({ ttsVoiceURI: voiceURI || "" });
}

export function setTtsVoiceEn(voiceURI) {
  setReaderPrefs({ ttsVoiceEnURI: voiceURI || "" });
}
