// ============================================================================
// public/src/shared/tts/speech-player.js
// Sequential speech engine on top of speechSynthesis. It owns its own queue
// (one utterance per language run) so each run can use its own voice, rate
// changes can restart the current run, and stale events from cancelled
// utterances are ignored. Dependencies are injected so tests can use a fake.
// ============================================================================

import { pickVoice, voiceDisplayName } from "./voice-picker.js";
import { wordLengthAt } from "./speech-text.js";

/**
 * source = { length:number, get:(i)=>({stream, units, sentences, ...}|null) }
 * handlers = { onItemStart, onUnitStart, onWord, onEnd, onError, onState }
 */
export function createSpeechPlayer({ synth, createUtterance, getVoices, getPrefs, schedule = (fn, ms) => setTimeout(fn, ms) }) {
  let gen = 0;
  let source = null, handlers = {}, itemIdx = -1, unitIdx = 0, item = null, paused = false, active = false;

  const emit = (name, ...args) => { try { handlers[name]?.(...args); } catch (e) { console.error(`[speech-player] ${name} handler failed:`, e); } };
  const setState = () => emit("onState", { active, paused });

  function resolveVoice(lang) {
    const prefs = getPrefs() || {};
    return pickVoice(getVoices(), lang, lang === "ar" ? prefs.ttsVoiceURI : prefs.ttsVoiceEnURI);
  }

  function finish(reason, detail) {
    const wasActive = active;
    gen++;
    active = false; paused = false; item = null; source = null;
    try { synth.cancel(); } catch { /* ignore */ }
    if (wasActive) {
      setState();
      if (reason === "error") emit("onError", detail?.code || "tts_failed", detail);
      else emit("onEnd", reason);
    }
  }

  function nextItem() {
    while (source && ++itemIdx < source.length) {
      const candidate = source.get(itemIdx);
      if (candidate?.units?.length) {
        item = candidate; unitIdx = 0;
        emit("onItemStart", item, itemIdx);
        return true;
      }
    }
    return false;
  }

  function speakUnit() {
    if (!active || !item) return;
    const unit = item.units[unitIdx];
    const voice = resolveVoice(unit.lang);
    if (!voice && unit.lang === "ar") { finish("error", { code: "no_arabic_voice" }); return; }
    const myGen = ++gen;
    const u = createUtterance(unit.text);
    u.rate = Number((getPrefs() || {}).ttsRate) || 1;
    if (voice) u.voice = voice;
    u.lang = voice?.lang || (unit.lang === "ar" ? "ar-SA" : "en-US");
    let started = false;
    const markStart = () => {
      if (started || myGen !== gen) return;
      started = true;
      emit("onUnitStart", { item, unit, voice, lang: unit.lang, voiceName: voice ? voiceDisplayName(voice) : "" });
    };
    u.onstart = markStart;
    u.onboundary = (e) => {
      if (myGen !== gen || (e.name && e.name !== "word")) return;
      markStart();
      const at = Math.max(0, Number(e.charIndex) || 0);
      const len = Number(e.charLength) > 0 ? Number(e.charLength) : wordLengthAt(unit.text, at);
      emit("onWord", { item, unit, from: unit.start + at, to: Math.min(unit.end, unit.start + at + len) });
    };
    u.onend = () => {
      if (myGen !== gen) return;
      markStart();
      unitIdx += 1;
      if (unitIdx >= item.units.length && !nextItem()) { finish("done"); return; }
      speakUnit();
    };
    u.onerror = (e) => {
      if (myGen !== gen) return;
      if (e?.error === "interrupted" || e?.error === "canceled") return;
      finish("error", { code: e?.error || "tts_failed" });
    };
    try {
      synth.speak(u);
      // Some engines never fire onstart for an accepted utterance.
      schedule(markStart, 120);
    } catch (error) {
      finish("error", { code: "speak_failed", error });
    }
  }

  return {
    get state() { return { active, paused, itemIndex: itemIdx, unitIndex: unitIdx }; },
    get current() { return item; },
    play(src, h = {}, startIndex = 0) {
      if (active) finish("replaced");
      source = src; handlers = h; itemIdx = startIndex - 1; paused = false; active = true;
      setState();
      if (!nextItem()) { finish("done"); return false; }
      speakUnit();
      return true;
    },
    pause() { if (!active || paused) return; paused = true; try { synth.pause(); } catch { /* ignore */ } setState(); },
    resume() { if (!active || !paused) return; paused = false; try { synth.resume(); } catch { /* ignore */ } setState(); },
    /** Re-speaks the current run (after a rate change). */
    restartUnit() {
      if (!active || !item) return;
      gen++;
      try { synth.cancel(); } catch { /* ignore */ }
      paused = false; setState();
      schedule(() => speakUnit(), 40);
    },
    stop(reason = "stopped") { finish(reason); },
  };
}
