import test from "node:test";
import assert from "node:assert/strict";
import katex from "katex";
import { mathToSpeech, numberToEnglish } from "../public/src/shared/tts/math-speech.js";
import { createSpeechPlayer } from "../public/src/shared/tts/speech-player.js";
import { buildStream, planSpeech, cleanWithMap, cleanSpeechText, splitSentences, dominantLang, scriptOf, wordLengthAt, codeAnnouncement, MAX_UNIT_CHARS } from "../public/src/shared/tts/speech-text.js";
import { pickVoice, rankedVoices, voiceQuality, isLikelyMale, voiceOptionLabel, voiceDisplayName, voicesFor } from "../public/src/shared/tts/voice-picker.js";

// ── tts-math-speech ──
{
// Parse with the same KaTeX version the pages load from the CDN (0.16.9).
const parse = (tex) => katex.__parse(tex, { throwOnError: true });
const say = (tex) => mathToSpeech(tex, parse);

test("fractions are spoken in English", () => {
  assert.equal(say("\\frac{1}{2}"), "one half");
  assert.equal(say("\\frac{a}{b}"), "ay over b");
  assert.equal(say("\\frac{a+b}{c}"), "the fraction with numerator ay plus b. and denominator c. end fraction");
});

test("powers, roots, operators", () => {
  assert.equal(say("x^2+3x-5=0"), "x squared plus three x minus five equals zero");
  assert.equal(say("x^3"), "x cubed");
  assert.equal(say("x^{n+1}"), "x to the power n plus one");
  assert.equal(say("\\sqrt{x}"), "the square root of x");
  assert.equal(say("\\sqrt[3]{x}"), "the cube root of x");
});

test("functions, sums and integrals", () => {
  assert.equal(say("f(x)=2x"), "f of x equals two x");
  assert.equal(say("\\sum_{i=1}^{n} i"), "the sum from i equals one to n of i");
  assert.equal(say("\\int_0^1 x\\,dx"), "the integral from zero to one of x d x");
});

test("greek letters and symbols", () => {
  assert.equal(say("\\alpha \\leq \\pi"), "alpha is less than or equal to pi");
  assert.equal(say("a \\neq b"), "ay is not equal to b");
});

test("unparsable TeX yields an empty string instead of throwing", () => {
  assert.equal(say("\\frac{1}{"), "");
  assert.equal(mathToSpeech("x", () => { throw new Error("boom"); }), "");
});

test("numberToEnglish", () => {
  assert.equal(numberToEnglish("0"), "zero");
  assert.equal(numberToEnglish("42"), "forty two");
  assert.equal(numberToEnglish("105"), "one hundred five");
  assert.equal(numberToEnglish("12.5"), "twelve point five");
  assert.equal(numberToEnglish("-3"), "minus three");
  assert.equal(numberToEnglish("٧"), "seven");
  assert.equal(numberToEnglish("2500"), "two thousand five hundred");
});
}

// ── tts-speech-player ──
{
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
}

// ── tts-speech-text ──
{
test("emoji, symbols and decorative characters are dropped", () => {
  assert.equal(cleanSpeechText("Hello 😀 world ★ ✔️ done"), "Hello world done");
  assert.equal(cleanSpeechText("👨‍👩‍👧 family 1️⃣ one"), "family 1 one");
  assert.equal(cleanSpeechText("→ ← ♥ © ™ ® • ▶ note"), "note");
  assert.equal(cleanSpeechText("a * b # c ~ d | e"), "a b c d e");
});

test("Arabic text keeps diacritics, loses tatweel, keeps Arabic punctuation", () => {
  assert.equal(cleanSpeechText("مَرْحَبًا ــ بالعالم، كيف حالك؟"), "مَرْحَبًا بالعالم، كيف حالك؟");
  assert.equal(cleanSpeechText("اللـغـة"), "اللغة");
});

test("dashes become a pause, whitespace collapses", () => {
  assert.equal(cleanSpeechText("one  —  two\n\nthree"), "one, two three");
  assert.equal(cleanSpeechText("a - b"), "a, b");
  assert.equal(cleanSpeechText("real-time system"), "real time system");
});

test("cleanWithMap maps every output char to its source index", () => {
  const src = "ab 😀 cd";
  const { text, map } = cleanWithMap(src);
  assert.equal(text, "ab cd");
  assert.equal(map.length, text.length);
  assert.equal(src[map[0]], "a");
  assert.equal(src[map[1]], "b");
  assert.equal(src[map[3]], "c");
  assert.equal(src[map[4]], "d");
});

test("scriptOf / dominantLang", () => {
  assert.equal(scriptOf("ب"), "ar");
  assert.equal(scriptOf("b"), "en");
  assert.equal(scriptOf("5"), null);
  assert.equal(dominantLang("درس عن الخوارزميات"), "ar");
  assert.equal(dominantLang("A lesson about algorithms"), "en");
  assert.equal(dominantLang("درس عن الـ API و algorithms"), "ar");
  assert.equal(dominantLang("12345"), "ar"); // no letters: default to the platform language
});

test("splitSentences keeps decimals together and handles Arabic question marks", () => {
  const s = "Pi is 3.14 roughly. هل فهمت؟ نعم!";
  const parts = splitSentences(s).map((r) => s.slice(r.start, r.end));
  assert.deepEqual(parts, ["Pi is 3.14 roughly.", "هل فهمت؟", "نعم!"]);
});

test("planSpeech splits one Arabic sentence into Arabic and English runs", () => {
  const stream = buildStream([{ kind: "text", text: "نستخدم لغة Python في هذا الدرس." }]);
  const { units } = planSpeech(stream, { baseLang: "ar" });
  assert.deepEqual(units.map((u) => [u.lang, u.text]), [
    ["ar", "نستخدم لغة"],
    ["en", "Python"],
    ["ar", "في هذا الدرس."],
  ]);
  units.forEach((u) => assert.equal(stream.text.slice(u.start, u.end), u.text));
});

test("digits and punctuation stay with the surrounding language", () => {
  const stream = buildStream([{ kind: "text", text: "في عام 2024 استخدمنا version 2 من البرنامج" }]);
  const { units } = planSpeech(stream, { baseLang: "ar" });
  assert.deepEqual(units.map((u) => [u.lang, u.text]), [
    ["ar", "في عام 2024 استخدمنا"],
    ["en", "version 2"],
    ["ar", "من البرنامج"],
  ]);
});

test("math pieces are forced to English even in an Arabic sentence", () => {
  const stream = buildStream([
    { kind: "text", text: "المعادلة " },
    { kind: "math", text: "x squared plus one", lang: "en" },
    { kind: "text", text: " مهمة." },
  ]);
  const { units } = planSpeech(stream, { baseLang: "ar" });
  assert.deepEqual(units.map((u) => [u.lang, u.text]), [
    ["ar", "المعادلة"], ["en", "x squared plus one"], ["ar", "مهمة."],
  ]);
});

test("a number-only forced piece keeps its forced language", () => {
  const stream = buildStream([{ kind: "text", text: "الناتج " }, { kind: "math", text: "5", lang: "en" }]);
  const { units } = planSpeech(stream, { baseLang: "ar" });
  assert.deepEqual(units.map((u) => u.lang), ["ar", "en"]);
});

test("no space is inserted before closing punctuation that follows a piece", () => {
  const stream = buildStream([
    { kind: "text", text: "value " }, { kind: "math", text: "x plus one", lang: "en" }, { kind: "text", text: ". Next." },
  ]);
  assert.equal(stream.text, "value x plus one. Next.");
});

test("long runs are chunked below MAX_UNIT_CHARS at natural breaks", () => {
  const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ") + ".";
  const { units } = planSpeech(buildStream([{ kind: "text", text: long }]), { baseLang: "en" });
  assert.ok(units.length > 2);
  units.forEach((u) => assert.ok(u.text.length <= MAX_UNIT_CHARS, `unit too long: ${u.text.length}`));
  assert.equal(units.map((u) => u.text).join(" "), long);
});

test("punctuation-only runs are not spoken", () => {
  const { units } = planSpeech(buildStream([{ kind: "text", text: "... ؟؟ !!" }]), { baseLang: "ar" });
  assert.deepEqual(units, []);
});

test("wordLengthAt finds the word, or a single symbol", () => {
  assert.equal(wordLengthAt("hello world", 0), 5);
  assert.equal(wordLengthAt("hello world", 6), 5);
  assert.equal(wordLengthAt("مرحبا بك", 6), 2);
  assert.equal(wordLengthAt("a, b", 1), 1);
});

test("codeAnnouncement is localized and sanitizes the language label", () => {
  assert.equal(codeAnnouncement("en"), "Code block skipped.");
  assert.equal(codeAnnouncement("en", "python"), "python code block skipped.");
  assert.equal(codeAnnouncement("ar"), "كتلة كود، تم تخطيها.");
  assert.equal(codeAnnouncement("ar", "cpp"), "كتلة كود بلغة cpp، تم تخطيها.");
  assert.equal(codeAnnouncement("en", "<script>"), "script code block skipped.");
});
}

// ── tts-voice-picker ──
{
const v = (name, lang, extra = {}) => ({ name, lang, voiceURI: name, localService: true, ...extra });
const HAMED = v("Microsoft Hamed Online (Natural) - Arabic (Saudi Arabia)", "ar-SA", { localService: false });
const ZARIYAH = v("Microsoft Zariyah Online (Natural) - Arabic (Saudi Arabia)", "ar-SA", { localService: false });
const SHAKIR = v("Microsoft Shakir Online (Natural) - Arabic (Egypt)", "ar-EG", { localService: false });
const SALMA = v("Microsoft Salma Online (Natural) - Arabic (Egypt)", "ar-EG", { localService: false });
const GOOGLE_AR = v("Google العربية", "ar-SA", { localService: false });
const ESPEAK_AR = v("espeak-ng Arabic", "ar");
const MAJED = v("Majed", "ar-SA");
const GUY = v("Microsoft Guy Online (Natural) - English (United States)", "en-US", { localService: false });
const ARIA = v("Microsoft Aria Online (Natural) - English (United States)", "en-US", { localService: false });
const GB = v("Microsoft Ryan Online (Natural) - English (United Kingdom)", "en-GB", { localService: false });
const SAMANTHA = v("Samantha", "en-US");

test("Arabic: neural male MSA voice wins over everything else", () => {
  const voices = [ESPEAK_AR, SALMA, GOOGLE_AR, ZARIYAH, SHAKIR, HAMED, SAMANTHA];
  assert.equal(pickVoice(voices, "ar").name, HAMED.name);
});

test("Arabic: falls back to the Egyptian neural voice, then Google, never to robotic eSpeak first", () => {
  assert.equal(pickVoice([ESPEAK_AR, GOOGLE_AR, SHAKIR], "ar").name, SHAKIR.name);
  assert.equal(pickVoice([ESPEAK_AR, GOOGLE_AR], "ar").name, GOOGLE_AR.name);
  assert.equal(pickVoice([ESPEAK_AR], "ar").name, ESPEAK_AR.name); // still better than nothing
});

test("Arabic: a natural voice beats a plain male system voice", () => {
  assert.equal(pickVoice([MAJED, ZARIYAH], "ar").name, ZARIYAH.name);
});

test("English: en-US neural beats en-GB neural and plain system voices", () => {
  assert.equal(pickVoice([SAMANTHA, GB, ARIA], "en").name, ARIA.name);
  assert.equal(pickVoice([GB, SAMANTHA], "en").name, GB.name);
});

test("no voice for the language -> null (the UI shows the missing-voice message)", () => {
  assert.equal(pickVoice([ARIA, GUY], "ar"), null);
  assert.equal(pickVoice([], "en"), null);
  assert.equal(pickVoice(undefined, "en"), null);
});

test("a stored preference wins while the voice exists, and is ignored once it disappears", () => {
  assert.equal(pickVoice([HAMED, SALMA], "ar", SALMA.voiceURI).name, SALMA.name);
  assert.equal(pickVoice([HAMED], "ar", "gone").name, HAMED.name);
  // a stored Arabic URI never selects an English voice
  assert.equal(pickVoice([ARIA, GUY], "en", HAMED.voiceURI).name, ARIA.name);
});

test("voicesFor / rankedVoices filter by language and sort best first", () => {
  const all = [SAMANTHA, ESPEAK_AR, HAMED, ARIA];
  assert.deepEqual(voicesFor(all, "ar").map((x) => x.name), [ESPEAK_AR.name, HAMED.name]);
  assert.deepEqual(rankedVoices(all, "ar").map((x) => x.name), [HAMED.name, ESPEAK_AR.name]);
});

test("quality + gender heuristics and labels", () => {
  assert.equal(voiceQuality(HAMED), "natural");
  assert.equal(voiceQuality(v("Foo Online", "en-US")), "online");
  assert.equal(voiceQuality(ESPEAK_AR), "basic");
  assert.equal(voiceQuality(SAMANTHA), "standard");
  assert.equal(isLikelyMale(HAMED), true);
  assert.equal(isLikelyMale(ZARIYAH), false);
  assert.equal(voiceDisplayName(HAMED), "Hamed Online (Natural) - Arabic (Saudi Arabia)");
  assert.match(voiceOptionLabel(HAMED), /ar-SA\) — طبيعي$/);
});
}
