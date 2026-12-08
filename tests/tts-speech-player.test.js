import test from "node:test";
import assert from "node:assert/strict";
import { createSpeechPlayer } from "../public/src/shared/tts/speech-player.js";
import { buildStream, planSpeech } from "../public/src/shared/tts/speech-text.js";

const AR = { name: "Microsoft Hamed Online (Natural) - Arabic (Saudi Arabia)", lang: "ar-SA", voiceURI: "ar1" };
const EN = { name: "Microsoft Aria Online (Natural) - English (United States)", lang: "en-US", voiceURI: "en1" };

/** Fake speechSynthesis: records utterances; tests drive onstart/onboundary/onend by hand. */
function setup({ voices = [AR, EN], prefs = { ttsRate: 1 } } = {}) {
  const spoken = [];
  const synth = {
    cancelCount: 0, paused: false,
    speak(u) { spoken.push(u); },
    cancel() { this.cancelCount++; },
    pause() { this.paused = true; }, resume() { this.paused = false; },
  };
  const events = [];
  const player = createSpeechPlayer({
    synth,
    createUtterance: (text) => ({ text }),
    getVoices: () => voices,
    getPrefs: () => prefs,
    schedule: (fn, ms) => { events.push({ fn, ms }); },
  });
  return { player, synth, spoken, prefs, events };
}
const itemFor = (text, baseLang = "ar") => {
  const stream = buildStream([{ kind: "text", text }]);
  return { stream, ...planSpeech(stream, { baseLang }) };
};
const source = (...items) => ({ length: items.length, get: (i) => items[i] });
const record = () => {
  const log = [];
  const h = {};
  for (const n of ["onItemStart", "onUnitStart", "onWord", "onEnd", "onError", "onState"]) h[n] = (...a) => log.push([n, ...a]);
  return { log, h };
};

test("each language run gets its own voice and utterance, in order", () => {
  const { player, spoken } = setup();
  const { h, log } = record();
  player.play(source(itemFor("نستخدم لغة Python في الدرس.")), h);
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].voice, AR);
  assert.equal(spoken[0].lang, "ar-SA");
  assert.equal(spoken[0].text, "نستخدم لغة");
  spoken[0].onstart();
  spoken[0].onend();
  assert.equal(spoken[1].voice, EN);
  assert.equal(spoken[1].text, "Python");
  assert.equal(spoken[1].lang, "en-US");
  spoken[1].onend();
  assert.equal(spoken[2].voice, AR);
  spoken[2].onend();
  assert.deepEqual(log.filter((e) => e[0] === "onEnd").map((e) => e[1]), ["done"]);
  assert.equal(player.state.active, false);
});

test("onUnitStart reports the voice that is actually playing", () => {
  const { player, spoken } = setup();
  const { h, log } = record();
  player.play(source(itemFor("Hello مرحبا")), h);
  spoken[0].onstart();
  spoken[0].onend();
  spoken[1].onstart();
  const starts = log.filter((e) => e[0] === "onUnitStart").map((e) => [e[1].lang, e[1].voiceName]);
  assert.deepEqual(starts, [
    ["en", "Aria Online (Natural) - English (United States)"],
    ["ar", "Hamed Online (Natural) - Arabic (Saudi Arabia)"],
  ]);
});

test("boundary events become absolute stream offsets (charLength optional)", () => {
  const { player, spoken } = setup();
  const { h, log } = record();
  const item = itemFor("Hello brave world.", "en");
  player.play(source(item), h);
  spoken[0].onboundary({ name: "word", charIndex: 6, charLength: 5 });
  spoken[0].onboundary({ name: "word", charIndex: 12 }); // no charLength: derived from the text
  spoken[0].onboundary({ name: "sentence", charIndex: 0 }); // ignored
  const words = log.filter((e) => e[0] === "onWord").map((e) => item.stream.text.slice(e[1].from, e[1].to));
  assert.deepEqual(words, ["brave", "world"]);
});

test("rate and preferred voices come from the current prefs", () => {
  const alt = { name: "Other Arabic", lang: "ar-EG", voiceURI: "ar2" };
  const { player, spoken, prefs } = setup({ voices: [AR, alt, EN], prefs: { ttsRate: 1.5, ttsVoiceURI: "ar2", ttsVoiceEnURI: "" } });
  player.play(source(itemFor("مرحبا")), record().h);
  assert.equal(spoken[0].rate, 1.5);
  assert.equal(spoken[0].voice, alt);
  assert.ok(prefs);
});

test("missing Arabic voice stops with no_arabic_voice; missing English falls back to the default voice", () => {
  const a = setup({ voices: [EN] });
  const ra = record();
  a.player.play(source(itemFor("مرحبا")), ra.h);
  assert.deepEqual(ra.log.find((e) => e[0] === "onError").slice(1, 2), ["no_arabic_voice"]);
  assert.equal(a.spoken.length, 0);

  const b = setup({ voices: [AR] });
  b.player.play(source(itemFor("Hello", "en")), record().h);
  assert.equal(b.spoken.length, 1);
  assert.equal(b.spoken[0].voice, undefined);
  assert.equal(b.spoken[0].lang, "en-US");
});

test("stale events from a cancelled utterance are ignored (stop, replay)", () => {
  const { player, spoken } = setup();
  const first = record();
  player.play(source(itemFor("one. two."), itemFor("three.")), first.h);
  const stale = spoken[0];
  player.stop();
  assert.equal(player.state.active, false);
  const second = record();
  player.play(source(itemFor("fresh")), second.h);
  stale.onend(); stale.onerror({ error: "interrupted" });
  assert.equal(spoken.length, 2, "stale onend must not advance the new session");
  assert.equal(second.log.filter((e) => e[0] === "onError").length, 0);
});

test("interrupted/canceled errors are not failures; real errors end the session with a code", () => {
  const { player, spoken } = setup();
  const { h, log } = record();
  player.play(source(itemFor("hello", "en")), h);
  spoken[0].onerror({ error: "canceled" });
  assert.equal(player.state.active, true);
  spoken[0].onerror({ error: "synthesis-failed" });
  assert.equal(player.state.active, false);
  assert.deepEqual(log.find((e) => e[0] === "onError").slice(1, 2), ["synthesis-failed"]);
});

test("items advance in order and empty items are skipped", () => {
  const { player, spoken } = setup();
  const { h, log } = record();
  player.play(source({ units: [], sentences: [], stream: { text: "" } }, itemFor("alpha.", "en"), itemFor("beta.", "en")), h);
  assert.equal(spoken[0].text, "alpha.");
  spoken[0].onend();
  assert.equal(spoken[1].text, "beta.");
  assert.deepEqual(log.filter((e) => e[0] === "onItemStart").map((e) => e[2]), [1, 2]);
});

test("pause / resume forward to the engine; restartUnit re-speaks the current run", () => {
  const { player, synth, spoken, events } = setup();
  player.play(source(itemFor("hello world.", "en")), record().h);
  player.pause();
  assert.equal(synth.paused, true);
  assert.equal(player.state.paused, true);
  player.resume();
  assert.equal(synth.paused, false);
  player.restartUnit();
  assert.equal(synth.cancelCount, 1);
  events.at(-1).fn(); // scheduled re-speak
  assert.equal(spoken.length, 2);
  assert.equal(spoken[1].text, "hello world.");
});

test("a failing speak() ends the session with speak_failed", () => {
  const { player, synth } = setup();
  synth.speak = () => { throw new Error("blocked"); };
  const { h, log } = record();
  player.play(source(itemFor("hello", "en")), h);
  assert.deepEqual(log.find((e) => e[0] === "onError").slice(1, 2), ["speak_failed"]);
});
