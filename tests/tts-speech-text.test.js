import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanWithMap, cleanSpeechText, buildStream, planSpeech, splitSentences, dominantLang,
  scriptOf, wordLengthAt, codeAnnouncement, MAX_UNIT_CHARS,
} from "../public/src/shared/tts/speech-text.js";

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
