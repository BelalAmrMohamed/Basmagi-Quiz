import test from "node:test";
import assert from "node:assert/strict";
import {
  pickVoice, rankedVoices, voiceQuality, isLikelyMale, voiceOptionLabel, voiceDisplayName, voicesFor,
} from "../public/src/shared/tts/voice-picker.js";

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
