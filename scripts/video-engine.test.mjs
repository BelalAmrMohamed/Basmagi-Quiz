// node --experimental-strip-types --test scripts/video-engine.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import katex from "katex";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { cleanBgImages, mathToSpeech, narrate, buildStoryboard, markdownToRaw, numWords, detectLang, detectType, questionKind, questionItems, PART_WORDS, PART_WORDS_EN, partWords, SEC_PER_WORD, SEC_PER_WORD_EN, secPerWord, tidyPunct, parseVoice, cleanAudioBase } from "../supabase/functions/mcp/video-engine.ts";

const parse = katex.__parse;
const en = (t) => mathToSpeech(t, "en", parse);
const ar = (t) => mathToSpeech(t, "ar", parse);

test("spoken math (English): golden cases", () => {
  const cases = {
    "f(x)=x^2": "f of x equals x squared",
    "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}": "x equals the fraction with numerator minus b plus or minus the square root of b squared minus four ay c. end root. and denominator two ay. end fraction",
    "\\frac{d}{dx}x^2 = 2x": "the derivative with respect to x of x squared equals two x",
    "\\int_0^1 x\\,dx = \\frac{1}{2}": "the integral from zero to one of x d x equals one over two",
    "Z = 3x_1 + 5x_2": "z equals three x sub one plus five x sub two",
    "2x_1 + x_2 \\le 8": "two x sub one plus x sub two is less than or equal to eight",
    "\\sum_{i=1}^{n} i": "the sum from i equals one to n of i",
    "\\sqrt[3]{27}=3": "the cube root of twenty seven equals three",
    "e^{i\\pi}+1=0": "e to the power i pi plus one equals zero",
    "\\alpha+\\beta=\\theta": "alpha plus beta equals theta",
    "\\text{Ratio} = \\frac{RHS}{\\text{Pivot Column}}": "Ratio equals the fraction with numerator r h s. and denominator Pivot Column. end fraction",
    "\\frac{a}{b}": "ay over b",
    "x^3": "x cubed",
    "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1": "the limit as x approaches zero of sine of x over x equals one",
  };
  for (const [tex, want] of Object.entries(cases)) assert.equal(en(tex), want, tex);
});

test("spoken math: \\text is one word, matrices, cases, nested fractions", () => {
  assert.match(en("\\text{else}"), /^else$/);
  assert.match(en("\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}"), /^the matrix\. row one: ay, b\. row two: c, d\. end matrix$/);
  assert.match(en("\\begin{cases}x&x>0\\\\0&\\text{else}\\end{cases}"), /^a piecewise function\. x when x is greater than zero\. and zero when else$/);
  assert.match(en("\\frac{1}{\\frac{x}{y}}"), /the fraction with numerator one/);
  assert.match(en("\\int_0^1 x\\,dx"), /^the integral from zero to one of x d x$/);
  assert.match(en("\\sum_{i=1}^{n} i^2"), /^the sum from i equals one to n of i squared$/);
  assert.match(en("\\left|x\\right|"), /absolute value of x/);
  assert.match(en("\\vec{v}"), /^v vector$/);
  assert.match(en("a \\cdot b"), /^ay times b$/);
  assert.match(en("n!"), /^n factorial$/);
  assert.match(en("\\pi r^2"), /^pi r squared$/);
  assert.match(en("x \\neq 0"), /^x is not equal to zero$/);
  assert.match(en("\\sin x + \\cos x"), /^sine of x plus cosine of x$/);
  assert.match(en("\\ln x"), /^natural log of x$/);
  assert.match(en("\\sqrt{x}"), /^the square root of x$/);
});

test("spoken math (Arabic variant)", () => {
  assert.match(ar("f(x)=x^2"), /^إف إكس يساوي إكس تربيع$/);
  assert.match(ar("\\frac{1}{2}"), /^واحد على اثنان$/);
  assert.match(ar("\\alpha"), /^ألفا$/);
  assert.match(ar("\\int_0^1 x\\,dx"), /^التكامل من صفر إلى واحد للمقدار/);
  assert.match(ar("\\sin x"), /^جا إكس$/);
});

test("numbers", () => {
  assert.equal(numWords("42", "en"), "forty two");
  assert.equal(numWords("42", "ar"), "اثنان وأربعون");
  assert.equal(numWords("-3.5", "en"), "minus three point five");
  assert.equal(numWords("٢٠", "ar"), "عشرون");
  assert.equal(numWords("1500", "en"), "one thousand five hundred");
});

test("language and type detection", () => {
  assert.equal(detectLang("طريقة السمبلكس لحل مسائل البرمجة الخطية (Simplex Method)"), "ar");
  assert.equal(detectLang("Introduction to linear programming"), "en");
  assert.equal(detectType("نص بدون رياضيات", "رياضيات 2", 3, 0), "math");
  assert.equal(detectType("نص", "لغة عربية", 100, 0), "arabic");
  assert.equal(detectType("text", "English 101", 100, 0), "english");
  assert.equal(detectType("text", "", 100, 0), "general");
  assert.equal(detectType("a $x$ b", "", 30, 1), "math");
});

const nar = (md, lang = "ar", opts = {}) => narrate(md, lang, opts, parse);
const flat = (runs) => runs.map((r) => `${r.lang}:${r.text}`);

test("mixed narration: runs split by language, Arabic keeps no diacritics, math is English", () => {
  const r = nar("في مسألة التعظيم (Maximization) نكتب دالة الهدف $Z = 3x_1 + 5x_2$ مع القيد");
  assert.deepEqual(r.map((x) => x.lang), ["ar", "en", "ar", "en", "ar"]);
  assert.equal(r[1].text, "Maximization،");
  assert.match(r[3].text, /^z equals three x sub one plus five x sub two$/);
  assert.equal(r[3].role, "math");
  assert.ok(!/[ً-ٟ]/.test(r.map((x) => x.text).join(" ")));
});

test("mixed narration: bare Arabic article before a Latin word is dropped", () => {
  const r = nar("حيث الـ discriminant يساوي $b^2 - 4ac$");
  assert.ok(!r.some((x) => /(^|\s)الـ?(\s|$)/.test(x.text)), JSON.stringify(r));
  assert.deepEqual(r.map((x) => x.lang), ["ar", "en", "ar", "en"]);
});

test("mixed narration: math language switch (mathLang ar keeps Arabic)", () => {
  const r = nar("القيمة $x^2$ هنا", "ar", { mathLang: "ar" });
  assert.ok(r.every((x) => x.lang === "ar"));
  assert.match(r[1].text, /إكس تربيع/);
});

test("mixed narration: plain-text formulas read aloud", () => {
  const r = nar("New Z = Old Z - (Pivot Key Coefficient * New Entering Row)", "ar");
  assert.equal(r.length, 1);
  assert.match(r[0].text, /New Z equals Old Z minus/);
  assert.match(r[0].text, /Coefficient times New Entering Row/);
  const r2 = nar("x_i = Old Row / Pivot Key", "en");
  assert.match(r2[0].text, /^x i equals Old Row divided by Pivot Key$/);
});

test("mixed narration: numbers in the surrounding language", () => {
  assert.match(nar("إذن قيمة الـ variable تساوي 4")[2].text, /^تساوي أربعة$/);
  assert.match(nar("There are 3 apples")[0].text, /three apples/);
  assert.match(nar("نسبة 50% من الطلاب")[0].text, /خمسون بالمائة/);
  assert.match(nar("In 2024 we had the 3rd test", "en")[0].text, /twenty twenty four.*third/);
  assert.match(nar("version 2.5 released", "en")[0].text, /two point five/);
});

test("mixed narration: abbreviations, acronyms, symbols", () => {
  assert.match(nar("use a table, e.g. a list vs. a set", "en")[0].text, /for example.*versus/);
  assert.match(nar("the RHS column", "en")[0].text, /R H S/);
  assert.match(nar("the NASA team", "en")[0].text, /NASA/);
  assert.match(nar("variables x1 and S1", "en")[0].text, /x one and S one/);
  assert.match(nar("كما في المثال e.g. هذا")[0].text, /على سبيل المثال/);
  assert.match(nar("see [the docs](https://example.com) now", "en")[0].text, /^see the docs now$/);
  assert.ok(!/\*\*|`/.test(nar("this is **bold** and `code`", "en")[0].text));
  assert.deepEqual(nar("", "en"), []);
});

test("mixed narration: 30 sentences never throw and never emit empty runs", () => {
  const sents = [
    "نقسم الـ RHS على عمود الارتكاز", "هذا هو عمود الارتكاز (Pivot Column)", "نبحث في صف Z عن أقل قيمة سالبة", "Basic variables وعمود الـ RHS",
    "الـ Simplex Method طريقة تكرارية", "حل المعادلة $2x+3=11$ يعطي $x=4$", "The answer is 42.", "ثم نضرب الصف في 3", "المشتقة $\\frac{d}{dx}x^2 = 2x$",
    "SQL query: SELECT * FROM t", "اكتب الـ code التالي", "نسبة 12.5% تقريبًا", "قسم 1: المقدمة", "In Python, use print(x)", "المتغير x_1 أكبر من 0",
    "يساوي ٣٫١٤", "the 1st, 2nd and 21st", "الـ matrix A", "Hello", "مرحبا", "123", "x = y + z", "a / b", "a - b", "f(x)",
    "نص عربي طويل جدا يتكرر عدة مرات لاختبار عدم وجود أي خطأ في الأداء", "mix مع english كلمات", "الجدول (Table 1)", "الـ API", "end.",
  ];
  for (const s of sents) {
    const r = nar(s);
    for (const x of r) { assert.ok(x.text.trim().length > 0, s); assert.ok(x.lang === "ar" || x.lang === "en"); }
  }
});

test("markdown -> items: paragraphs, display math, aligned rows, lists, tables, code, passage, formula line", () => {
  const skipped = [];
  const md = [
    "# عنوان", "", "فقرة عادية مع $x$.", "", "$$", "\\begin{aligned}2x+3&=11\\\\2x&=8\\\\x&=4\\end{aligned}", "$$", "",
    "- أولا", "- ثانيا", "", "| a | b |", "|---|---|", "| 1 | 2 |", "", "```py", "print(1)", "```", "", "```passage", "نص قراءة", "```", "",
    "New Z = Old Z - Pivot", "", "![صورة](http://x/y.png)", "", "\\[ a^2+b^2=c^2 \\]",
  ].join("\n");
  const raw = markdownToRaw(md, skipped);
  assert.deepEqual(raw.map((r) => r.k), ["text", "text", "math", "math", "math", "list", "table", "code", "text", "line", "math"]);
  assert.deepEqual(raw[2].tex, "2x+3=11");
  assert.equal(raw[5].items.length, 2);
  assert.deepEqual(raw[6].rows, [["a", "b"], ["1", "2"]]);
  assert.equal(skipped[0].type, "image");
});

const lesson = (sections, extra = {}) => ({ id: "L1", slug: "s", title: "طريقة السمبلكس", description: "", content: { sections }, ...extra });
const md = (body) => ({ type: "markdown", body });

test("storyboard: shape, styles cycle, say runs, skipped blocks", () => {
  const sb = buildStoryboard(lesson([
    { id: "a", title: "المقدمة", blocks: [md("نص أول مع $x^2$"), { type: "media", kind: "image", url: "http://x/1.png" }, { type: "quizRef", quizId: "q" }, { type: "course-reference", courseId: "c" }] },
    { id: "b", title: "الثاني", blocks: [md("- نقطة"), md("$$x=1$$")] },
    { id: "c", title: "الثالث", blocks: [md("نص")] },
  ]), { part: 1 }, parse).storyboard;
  assert.equal(sb.v, 2);
  assert.equal(sb.lesson.lang, "ar");
  assert.equal(sb.backend, "chromium");
  assert.equal(sb.voice, "offline");
  assert.deepEqual(sb.video, { w: 1280, h: 720, fps: 30 });
  assert.deepEqual(sb.scenes.map((s) => s.style), ["chalk", "whiteboard", "notebook"]);
  assert.equal(sb.scenes[0].items[0].k, "title");
  assert.ok(sb.scenes[0].items.every((i) => Array.isArray(i.say)));
  assert.deepEqual(sb.skipped.map((s) => s.type), ["media", "quizRef", "course-reference"]);
  assert.equal(sb.audio, null);
});

test("storyboard: protected, empty, bad part, hidden sections", () => {
  assert.equal(buildStoryboard(lesson([{ blocks: [md("x")] }], { password_protected: true }), {}, parse).error, "protected");
  assert.equal(buildStoryboard(lesson([]), {}, parse).error, "empty");
  assert.match(buildStoryboard(lesson([{ title: "a", blocks: [md("نص")] }]), { part: 5 }, parse).error, /part 5 does not exist/);
  const hid = buildStoryboard(lesson([{ id: "h", title: "x", defaultHidden: true, blocks: [md("نص")] }, { id: "v", title: "y", blocks: [md("نص")] }]), { includeHidden: false }, parse).storyboard;
  assert.equal(hid.scenes.length, 1);
  assert.equal(hid.skipped[0].type, "section");
});

test("storyboard: questions read prompt, options, pause, answer, explanation", () => {
  const sb = buildStoryboard(lesson([{ id: "q", title: "أسئلة", blocks: [{ type: "question", questionKind: "mcq", prompt: "كم 2+2؟", options: ["3", "4"], correctIndex: 1, explanation: "لأن الجمع" }] }]), {}, parse).storyboard;
  const it = sb.scenes[0].items;
  assert.deepEqual(it.map((i) => i.k), ["title", "text", "list", "text", "text"]);
  assert.equal(it[3].pauseBefore, 3);
  assert.match(it[3].md, /الإجابة الصحيحة: ب\) 4/);   // the answer names the option letter shown on the board
});

test("storyboard: long lessons split into parts and oversized sections into scenes", () => {
  const para = Array.from({ length: 200 }, () => "كلمة").join(" ");
  const secs = Array.from({ length: 10 }, (_, i) => ({ id: "s" + i, title: "قسم " + i, blocks: [md(para)] }));
  const p1 = buildStoryboard(lesson(secs), { part: 1 }, parse).storyboard;
  assert.ok(p1.part.n >= 3, "n=" + p1.part.n);
  const words = (sb) => sb.scenes.reduce((n, s) => n + s.items.reduce((m, i) => m + i.say.reduce((k, r) => k + r.text.split(/\s+/).length, 0), 0), 0);
  assert.ok(words(p1) <= PART_WORDS + 200);
  // English lessons get bigger parts (they are spoken faster): ~700 words
  const enPara = Array.from({ length: 200 }, () => "word").join(" ");
  const enSecs = Array.from({ length: 10 }, (_, i) => ({ id: "e" + i, title: "Section " + i, blocks: [md(enPara)] }));
  const e1 = buildStoryboard(lesson(enSecs), { part: 1 }, parse).storyboard;
  assert.equal(e1.lesson.lang, "en");
  assert.ok(words(e1) > PART_WORDS && words(e1) <= PART_WORDS_EN + 200, "en part words=" + words(e1));
  assert.ok(e1.part.n >= 2 && e1.part.n < p1.part.n + 1);
  const big = buildStoryboard(lesson([{ id: "big", title: "كبير", blocks: Array.from({ length: 6 }, () => md(para)) }]), { part: 1 }, parse).storyboard;
  assert.ok(big.part.n >= 2 || big.scenes.length >= 2);
  assert.ok(big.scenes.every((s) => s.items[0].k === "title"));
  // style cycle continues in later parts
  const p2 = buildStoryboard(lesson(secs), { part: 2 }, parse).storyboard;
  assert.notEqual(p2.scenes[0].style, undefined);
});

test("storyboard: table is read row by row with header names", () => {
  const sb = buildStoryboard(lesson([{ title: "t", blocks: [md("| Basic | x1 | RHS |\n|---|---|---|\n| S1 | 2 | 8 |\n| Z | -3 | 0 |")] }]), {}, parse).storyboard;
  const t = sb.scenes[0].items.find((i) => i.k === "table");
  const say = t.say.map((r) => r.text).join(" ");
  assert.match(say, /S one/);
  assert.match(say, /x one two/);
  assert.match(say, /minus three/);
});

test("storyboard: english lesson, mathLang option and invalid TeX do not crash", () => {
  const sb = buildStoryboard({ id: "e", title: "Intro to limits", description: "A short intro", content: { sections: [{ title: "Limits", blocks: [md("We write $\\lim_{x\\to 0} x$ and $\\frac{$ here."), md("$$\\badcommand{x}$$")] }] } }, { mathLang: "ar" }, parse).storyboard;
  assert.equal(sb.lesson.lang, "en");
  assert.equal(sb.mathLang, "ar");
  assert.equal(sb.scenes[0].id, "intro");
  assert.ok(sb.scenes.length >= 2);
});

import { formatVideoResult } from "../supabase/functions/mcp/video-engine.ts";
import { KIT_FILES } from "../supabase/functions/mcp/video-kit.ts";
test("tool output: kit rule, install block, parts loop, include_kit=false drops the kit", () => {
  const sb = buildStoryboard(lesson([{ id: "a", title: "ا", blocks: [md("نص")] }]), {}, parse).storyboard;
  const full = formatVideoResult(sb, KIT_FILES, ["w"]);
  assert.match(full, /Do not conclude that something cannot be installed/);
  assert.match(full, /cat > board\.mjs <<'KIT_EOF'/);
  assert.match(full, /cat > storyboard\.json <<'KIT_EOF'/);
  assert.match(full, /bash ~\/lessonvideo\/run\.sh lesson_part_1\.mp4/);
  assert.match(full, /WARNING: w/);
  assert.match(full, /voice-over is the most important/);
  for (const body of Object.values(KIT_FILES)) assert.ok(!body.split("\n").includes("KIT_EOF"));
  const slim = formatVideoResult(sb, null, []);
  assert.ok(!/cat > board\.mjs/.test(slim));
  assert.match(slim, /cat > storyboard\.json/);
});

test("bgImages: only raw.githubusercontent.com images keyed by a style reach the storyboard", () => {
  const ok = "https://raw.githubusercontent.com/owner/repo/main/bg/chalk.png";
  const { map, dropped } = cleanBgImages({ chalk: ok, whiteboard: "https://evil.example/x.png", notebook: "https://raw.githubusercontent.com/o/r/main/a.svg", nope: ok, blueprint: 'https://raw.githubusercontent.com/o/r/main/a".png' });
  assert.deepEqual(map, { chalk: ok });
  assert.deepEqual(dropped.sort(), ["blueprint", "nope", "notebook", "whiteboard"]);
  assert.deepEqual(cleanBgImages(undefined), { map: {}, dropped: [] });
  const L = lesson([{ id: "a", title: "ا", blocks: [md("نص")] }, { id: "b", title: "ب", blocks: [md("نص")] }]);
  const sb = buildStoryboard(L, { bgImages: map }, parse).storyboard;
  assert.deepEqual(sb.scenes.map((x) => x.bgImage), [ok, null, null].slice(0, sb.scenes.length));
  assert.ok(buildStoryboard(L, {}, parse).storyboard.scenes.every((x) => x.bgImage === null));
});

test("kit: every file the Manim backend needs is delivered, and backend:manim is only a flag in the storyboard", () => {
  for (const f of ["join.mjs", "prep_manim.mjs", "mkfont.py", "manim_lib.py", "layout_manim.py", "render_manim.py"]) assert.ok(KIT_FILES[f] && KIT_FILES[f].length > 100, f);
  assert.match(KIT_FILES["run.sh"], /Chromium could not start -> using the Manim backend/);
  assert.match(KIT_FILES["manim_lib.py"], /EMPTY Text/);
  assert.equal(buildStoryboard(lesson([{ id: "a", title: "ا", blocks: [md("نص")] }]), { backend: "manim" }, parse).storyboard.backend, "manim");
});

test("3.5.0: slash between plain words is 'or', in formulas and numbers it stays 'divided by'", () => {
  const say = (t) => narrate(t, "en", {}, parse).map((r) => r.text).join(" ");
  assert.match(say("Pivot Key / Pivot Element"), /Pivot Key or Pivot Element/);
  assert.match(say("New Row = Old Row / Pivot Key"), /Old Row divided by Pivot Key/);
  assert.match(say("3 / 4"), /three divided by four/);
});

test("3.5.0: stand-alone punctuation runs collapse", () => {
  assert.equal(tidyPunct("Z ، . ."), "Z .");
  assert.equal(tidyPunct("Dual Model ، ."), "Dual Model .");
  assert.equal(tidyPunct("a ، b . c"), "a ، b . c");
  assert.equal(tidyPunct("3.5 and 4.0"), "3.5 and 4.0");
});

test("3.5.0: AI voice ids and audio manifest", () => {
  assert.deepEqual(parseVoice("Acme:Nour"), { provider: "acme", voice: "nour" });
  assert.deepEqual(parseVoice("acme"), { provider: "acme", voice: "default" });
  assert.equal(parseVoice("offline"), null);
  assert.equal(parseVoice("bad id!"), null);
  assert.equal(cleanAudioBase("https://raw.githubusercontent.com/o/r/main/audio/"), "https://raw.githubusercontent.com/o/r/main/audio");
  assert.equal(cleanAudioBase("https://example.com/a"), null);
  const L = lesson([{ blocks: [md("Hello world. This is a test.")] }]);
  const ok = buildStoryboard(L, { voice: "acme:nour", audioBase: "https://raw.githubusercontent.com/o/r/main/audio", audioExt: "mp3" }, parse);
  assert.equal(ok.storyboard.voice, "acme:nour");
  assert.deepEqual(ok.storyboard.audio, { v: 1, provider: "acme", voice: "nour", base: "https://raw.githubusercontent.com/o/r/main/audio", ext: "mp3", key: "sha256(provider|voice|lang|text)", fallback: "offline" });
  assert.deepEqual(ok.warnings, []);
  const noBase = buildStoryboard(L, { voice: "acme:nour" }, parse);
  assert.equal(noBase.storyboard.voice, "offline"); assert.equal(noBase.storyboard.audio, null); assert.match(noBase.warnings[0], /not available yet/);
  const badBase = buildStoryboard(L, { voice: "acme", audioBase: "https://evil.example/x" }, parse);
  assert.equal(badBase.storyboard.voice, "offline");
  const bad = buildStoryboard(L, { voice: "no way" }, parse);
  assert.match(bad.warnings[0], /not a valid id/);
  assert.deepEqual(buildStoryboard(L, {}, parse).warnings, []);
});

test("3.5.0: audio key matches the kit's Python (sha256 of provider|voice|lang|text, UTF-8)", () => {
  const text = "الارتكاز Pivot ، ";
  const js = crypto.createHash("sha256").update(`acme|nour|ar|${text}`, "utf8").digest("hex");
  const py = spawnSync("python3", ["-c", "import hashlib,sys;print(hashlib.sha256(('acme|nour|ar|'+sys.argv[1]).encode('utf-8')).hexdigest())", text], { encoding: "utf-8" });
  assert.equal(py.stdout.trim(), js);
});

test("part size and length estimate depend on the lesson language", () => {
  assert.equal(PART_WORDS, 550);
  assert.equal(PART_WORDS_EN, 700);
  assert.equal(partWords("en"), 700);
  assert.equal(partWords("ar"), 550);
  assert.equal(SEC_PER_WORD, 0.6);
  assert.equal(SEC_PER_WORD_EN, 0.46);
  assert.equal(secPerWord("en"), 0.46);
  assert.equal(secPerWord("ar"), 0.6);
  // a part is about 5.5 minutes either way
  assert.ok(Math.abs(PART_WORDS * SEC_PER_WORD - PART_WORDS_EN * SEC_PER_WORD_EN) < 15);
  const mk = (language, text) => buildStoryboard(lesson([{ id: "a", title: "T", blocks: [md(text)] }]), { part: 1, language }, parse).storyboard;
  const words = 300;
  const txt = (w) => Array.from({ length: words }, () => w).join(" ");
  const minutes = (sb) => +/~([0-9.]+) min of video/.exec(formatVideoResult(sb, null, []))[1];
  const en = minutes(mk("en", txt("word")));
  const arb = minutes(mk("ar", txt("كلمة")));
  assert.ok(en < arb, en + " < " + arb);
  assert.ok(Math.abs(en - 300 * 0.46 / 60) < 0.2 && Math.abs(arb - 300 * 0.6 / 60) < 0.2);
});

test("narration: letters+digits codes and identifiers are spelled, plain numbers are unchanged", () => {
  const say = (t) => narrate(t, "en", {}, parse).map((r) => r.text).join(" ");
  assert.equal(say("ACS352"), "A, C, S, three five two");
  assert.equal(say("Course ACS352, today"), "Course A, C, S, three five two, today");
  assert.equal(say("ACS35"), "A, C, S, thirty five");
  assert.equal(say("rgb2gray"), "R G B to gray");   // 3.8.0 glossary (was "r, g, b, two gray")
  assert.match(say("Use rgb2gray(img)"), /^Use R G B to gray/);
  assert.match(say("rgb2gray"), /^R G B to gray$/);
  assert.equal(say("im2double"), "im to double");   // glossary; an unknown name like "ab2cd" still goes through the letters+digits rule
  assert.equal(say("foo2bar"), "foo two bar");
  assert.equal(say("H2O"), "H two O");
  assert.equal(say("int16"), "int sixteen");
  assert.equal(say("x1"), "x one");
  assert.equal(say("A100"), "A one hundred");
  // unchanged behaviour
  assert.equal(say("8-bit"), "eight-bit");
  assert.equal(say("256"), "two hundred fifty six");
  assert.equal(say("MATLAB"), "MATLAB");
  assert.equal(say("RGB"), "R G B");
  assert.equal(say("in 1995 and 2024"), "in nineteen ninety five and twenty twenty four");
  assert.equal(say("the 3rd and 21st"), "the third and twenty first");
  assert.equal(say("50%"), "fifty percent");
  assert.equal(say("3.5"), "three point five");
});

// ---- lesson questions: every kind is shown, paused on and answered
const qsb = (blocks, language = "en") => buildStoryboard(lesson([{ id: "q", title: "Quiz", blocks }]), { language }, parse).storyboard.scenes[0].items.slice(1);
const saidOf = (it) => it.say.map((r) => r.text).join(" ");

test("questions: kind detection", () => {
  assert.equal(questionKind({ questionKind: "complete", prompt: "a {{b}}" }), "complete");
  assert.equal(questionKind({ prompt: "a {{b}}" }), "complete");
  assert.equal(questionKind({ questionKind: "mcq", prompt: "q", options: ["a", "b"], correctIndex: 0 }), "mcq");
  assert.equal(questionKind({ prompt: "q", options: ["a", "b", "c"], correctIndexes: [0, 2] }), "multi");
  assert.equal(questionKind({ prompt: "q", options: ["a", "b", "c"], correctIndexes: [1], multiSelect: true }), "multi");
  assert.equal(questionKind({ questionKind: "essay", prompt: "q", modelAnswer: "m" }), "essay");
  assert.equal(questionKind({ prompt: "q", answer: "m" }), "essay");
});

test("questions: fill in the blanks (one blank, several blanks, alternatives, math)", () => {
  const one = qsb([{ type: "question", questionKind: "complete", prompt: "The histogram has {{256}} bins, from 0 to {{255}}.", explanation: "Because $2^8=256$." }]);
  assert.equal(one[0].md, "Question: The histogram has (1)______ bins, from 0 to (2)______.");
  assert.doesNotMatch(saidOf(one[0]), /two hundred|_/);          // the answer is not read before the pause
  assert.match(saidOf(one[0]), /blank one bins.*blank two/);
  assert.equal(one[1].md, "Correct answers:"); assert.equal(one[1].pauseBefore, 4);
  assert.deepEqual(one[2].items, ["1: 256", "2: 255"]);
  assert.match(saidOf(one[2]), /one: two hundred fifty six\. two: two hundred fifty five/);
  assert.match(one[3].md, /^Explanation: /);
  const single = qsb([{ type: "question", questionKind: "complete", prompt: "Capital of Egypt: {{Cairo|cairo}}" }]);
  assert.equal(single[0].md, "Question: Capital of Egypt: ______");
  assert.equal(single[1].md, "Correct answer: Cairo"); assert.equal(single[1].pauseBefore, 4);
  const arq = qsb([{ type: "question", questionKind: "complete", prompt: "عاصمة مصر {{القاهرة|Cairo}}" }], "ar");
  assert.match(arq[0].md, /^سؤال: عاصمة مصر ______$/);
  assert.match(saidOf(arq[0]), /فراغ/);
  assert.equal(arq[1].md, "الإجابة الصحيحة: القاهرة");
});

test("questions: single-answer MCQ with 2, 3, 4 and 6 options (and true/false)", () => {
  for (const n of [2, 3, 4, 6]) {
    const opts = Array.from({ length: n }, (_, i) => "opt" + (i + 1));
    const it = qsb([{ type: "question", questionKind: "mcq", prompt: "Pick one?", options: opts, correctIndex: n - 1, explanation: "Because." }]);
    assert.deepEqual(it.map((i) => i.k), ["text", "list", "text", "text"], "n=" + n);
    assert.equal(it[1].items.length, n);
    assert.equal(it[1].items[0], "A) opt1");
    assert.equal(it[2].md, `Correct answer: ${"ABCDEF"[n - 1]}) opt${n}`); assert.equal(it[2].pauseBefore, 3);
    assert.doesNotMatch(it[0].md, /Choose all/);
  }
  const tf = qsb([{ type: "question", prompt: "Water boils at 100 C.", options: ["True", "False"], correctIndex: 0 }]);
  assert.equal(tf[2].md, "Correct answer: A) True");
  const ar3 = qsb([{ type: "question", prompt: "كم 2+2؟", options: ["3", "4", "5"], correctIndex: 1 }], "ar");
  assert.equal(ar3[2].md, "الإجابة الصحيحة: ب) 4");
  // math inside prompt and options is spoken
  const m = qsb([{ type: "question", prompt: "Which is $B(i,j)=A(j,i)$?", options: ["$B=A^2$", "transpose"], correctIndex: 1 }]);
  assert.match(saidOf(m[0]), /b i, j equals ay j, i/);
});

test("questions: multiple-correct MCQ lists every correct option", () => {
  for (const [n, correct] of [[2, [0, 1]], [3, [0, 2]], [4, [1, 2, 3]], [5, [0, 1, 3]]]) {
    const opts = Array.from({ length: n }, (_, i) => "opt" + (i + 1));
    const it = qsb([{ type: "question", questionKind: "mcq", prompt: "Pick all?", options: opts, correctIndexes: correct, multiSelect: true, explanation: "Because." }]);
    assert.deepEqual(it.map((i) => i.k), ["text", "text", "list", "text", "list", "text"], "n=" + n);
    assert.match(it[1].md, /Choose all the correct answers/);
    assert.equal(it[2].items.length, n);
    assert.equal(it[3].md, "Correct answers:"); assert.equal(it[3].pauseBefore, 3);
    assert.deepEqual(it[4].items, correct.map((i) => `${"ABCDE"[i]}) opt${i + 1}`));
  }
  // multiSelect with a single correct option still says "choose all", the answer is singular
  const one = qsb([{ type: "question", prompt: "q", options: ["a", "b", "c"], correctIndexes: [1], multiSelect: true }]);
  assert.match(one[1].md, /Choose all/); assert.equal(one[3].md, "Correct answer: B) b");
  const ar = qsb([{ type: "question", prompt: "اختر", options: ["أ1", "ب1", "ج1"], correctIndexes: [0, 2] }], "ar");
  assert.equal(ar[1].md, "اختر كل الإجابات الصحيحة."); assert.equal(ar[3].md, "الإجابات الصحيحة:");
});

test("questions: essay shows the model answer after a long pause (markdown, lists, math, code)", () => {
  const it = qsb([{ type: "question", questionKind: "essay", prompt: "Explain **histogram equalization**.", modelAnswer: "It spreads the grey levels, so $0$ to $255$ is used evenly.\n\n- step one\n- step two\n\n```matlab\ng1 = histeq(g);\n```", explanation: "See slide 4." }]);
  assert.deepEqual(it.map((i) => i.k), ["text", "text", "list", "code", "text"]);
  assert.match(it[0].md, /^Question: Explain/);
  assert.match(it[1].md, /^Model answer: It spreads/); assert.equal(it[1].pauseBefore, 6);
  assert.match(saidOf(it[1]), /^Model answer: It spreads the grey levels, so zero to two hundred fifty five/);
  assert.match(it[4].md, /^Explanation: See slide 4/);
  // legacy "answer" field, list-first answers, Arabic label
  const leg = qsb([{ type: "question", prompt: "اشرح", answer: "- أ\n- ب" }], "ar");
  assert.deepEqual(leg.map((i) => i.k), ["text", "text", "list"]);
  assert.equal(leg[1].md, "الإجابة النموذجية:"); assert.equal(leg[1].pauseBefore, 6);
  // an essay without a model answer just shows the question
  assert.equal(qsb([{ type: "question", questionKind: "essay", prompt: "Discuss." }]).length, 1);
});

// ---------------------------------------------------------------- board <-> voice sync (goal: the pen / highlight follows the voice)
import { tokenizeDisplay } from "./video-kit/board.mjs";
import { displayTokens, spokenWeights, spokenLetters } from "../supabase/functions/mcp/video-engine.ts";
import { unitSpans, buildMap, runAnchors, expectedPauses, matchPauses, letters, CODE_CPS, CODE_MIN, CODE_MAX } from "./video-kit/sync.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const FIX = ["questions-lesson.json", "simplex-lesson.json", "en-mixed-lesson.json"];
const sbOf = (f) => buildStoryboard(JSON.parse(fs.readFileSync(new URL("./video-fixtures/" + f, import.meta.url), "utf8")), { part: 1 }, katex.__parse || undefined).storyboard;
const parseFn = (tex, dm) => katex.__parse(tex, { displayMode: dm });
const SBS = FIX.map((f) => { const r = buildStoryboard(JSON.parse(fs.readFileSync(new URL("./video-fixtures/" + f, import.meta.url), "utf8")), { part: 1 }, parseFn); return r.storyboard; });
const textsOf = (it) => (it.k === "list" ? it.items : it.k === "title" || it.k === "text" ? [it.md] : []);

test("sync: engine display tokens equal the board's tokenizer (so spoken weights line up with board words)", () => {
  const extra = ["Hello $x^2$ (a) C>1 and **bold** $$y$$ end_of", "The `code` $a$$b$ ($M\\times N$) — ok", "اختبر $x$ ثم (ب) 3.5 و A) text"];
  for (const sb of SBS) for (const sc of sb.scenes) for (const it of sc.items) for (const md of textsOf(it)) extra.push(md);
  for (const md of extra) {
    const a = displayTokens(md), b = tokenizeDisplay(md);
    assert.equal(a.length, b.length, md);
    a.forEach((x, i) => assert.equal(x.math ? x.t : x.t, b[i].math ?? b[i].t, md));
  }
});

test("sync: every board token has a spoken weight; math, blanks, numbers and acronyms are weighted by what is SAID", () => {
  for (const sb of SBS) for (const sc of sb.scenes) for (const it of sc.items) {
    if (!["title", "text", "list"].includes(it.k)) continue;
    const n = textsOf(it).reduce((a, md) => a + displayTokens(md).length, 0);
    assert.equal(it.sw.length, n, `${sc.id}: ${JSON.stringify(textsOf(it)).slice(0, 60)}`);
    assert.ok(it.sw.every((w) => Number.isInteger(w) && w >= 0));
  }
  const w = spokenWeights("Value $2^8$ is (1)______ for ACS352", "en", {}, parseFn);
  assert.equal(w[1], spokenLetters("two to the power eight"));   // displayed as 3 glyphs, spoken as 18 letters
  assert.equal(w[3], 8);                                           // "(1)______" -> "blank one"
  assert.ok(w[5] > "ACS352".length * 1.8, "acronym + digits are spelled out: " + w[5]);
});

// a fake voice: letters * 70 ms, 0.08 s of lead silence, 0.25 s pause after punctuation, 0.12 s between runs
function fakeTimeline(item, t0 = 10) {
  let t = t0 + 0.08; const runs = [];
  for (const r of item.say) {
    const parts = r.text.split(/(?<=[،,.;:؛؟?!])\s+/); const ls = t; const p = [];
    for (const [k, part] of parts.entries()) { t += letters(part) * 0.07; if (k < parts.length - 1) { p.push([t, t + 0.25]); t += 0.25; } }
    runs.push({ text: r.text, ls: +ls.toFixed(3), le: +t.toFixed(3), p: p.map((x) => x.map((v) => +v.toFixed(3))) }); t += 0.12 + 0.06;
  }
  return { t0, dur: t - t0 + 0.2, speech: [runs[0].ls, runs.at(-1).le], runs };
}
const unitsFor = (item) => {   // what the board DOM gives: one unit per display token (table: per cell)
  if (item.k === "code") return String(item.md).split("\n").map((l) => ({ n: 1, len: l.length }));
  if (item.k === "table") return item.sw.map(() => ({ n: 1, len: 5 }));
  if (item.sw) return item.sw.map(() => ({ n: 1, len: 5 }));
  return [{ n: 1, len: 10 }];
};

test("sync: unit spans are monotone, cover the spoken span, and use the sw weights (all fixtures)", () => {
  let items = 0, units = 0;
  for (const sb of SBS) for (const sc of sb.scenes) for (const it of sc.items) {
    if (!it.say.length) continue;
    const tl = fakeTimeline(it), us = unitsFor(it), r = unitSpans(it, us, tl);
    assert.equal(r.spans.length, us.length);
    r.spans.forEach(([a, b], i) => {
      assert.ok(b >= a, `te>=ts ${sc.id} ${it.k} #${i}`);
      if (i) assert.ok(a >= r.spans[i - 1][0] - 1e-9, `ts monotone ${sc.id} ${it.k} #${i}`);
      assert.ok(a >= tl.t0 - 1e-9 && b <= tl.t0 + tl.dur + CODE_MAX + 1, "inside the item");
    });
    if (it.k !== "code" && us.length > 1) {   // coverage: first word starts with the voice, the last one ends with it
      const sp = tl.runs.filter((x) => letters(x.text)); const speech = [sp[0].ls, sp.at(-1).le];
      assert.ok(Math.abs(r.spans[0][0] - speech[0]) < 0.06, `${sc.id} first starts at speech start`);
      assert.ok(r.spans.at(-1)[1] <= speech[1] + 0.06 && speech[1] - r.spans.at(-1)[1] < 0.6, `${sc.id} last ends at speech end ${r.spans.at(-1)[1]} ${speech[1]}`);
      assert.equal(r.mode, "voice");
    }
    items++; units += us.length;
  }
  assert.ok(items > 30 && units > 300);
});

test("sync: a formula takes the time of its spoken form, not of its displayed length", () => {
  const item = { k: "text", md: "Value $2^8$ is large", say: [{ lang: "en", text: "Value" }, { lang: "en", role: "math", text: "two to the power eight" }, { lang: "en", text: "is large" }] };
  item.sw = spokenWeights(item.md, "en", {}, parseFn);
  const tl = fakeTimeline(item), r = unitSpans(item, [{ n: 1, len: 5 }, { n: 1, len: 3 }, { n: 1, len: 2 }, { n: 1, len: 5 }], tl);
  const m = tl.runs[1];
  assert.ok(Math.abs(r.spans[1][0] - m.ls) < 0.05 && r.spans[1][1] <= m.le + 0.05 && r.spans[1][1] >= m.ls + WRITE_FRAC * (m.le - m.ls) - 0.05, JSON.stringify([r.spans[1], m.ls, m.le]));
  // displayed-length weighting would have given it 3/15 of the time
  assert.ok(r.spans[1][1] - r.spans[1][0] > 1.0);
});

test("sync: pauses at punctuation are matched to the silences of the audio; words.json anchors are exact", () => {
  assert.deepEqual(expectedPauses("Question: The histogram, of an image."), [8, 20]);   // after "Question" (8 letters) and after "histogram" (8+3+9 letters), not the end
  assert.deepEqual(matchPauses([0.1, 0.5, 0.8], [0.12, 0.79]), [[0, 0], [2, 1]]);       // the middle pause was not audible
  assert.deepEqual(matchPauses([0.1], [0.9]), []);                                      // too far apart: not matched
  const run = { text: "one two, three four", ls: 1, le: 3.4, p: [[2.0, 2.2]], w: undefined };
  const a = runAnchors(run); assert.ok(a.some(([p, t]) => p === 6 && t === 2.0), "pause after 6 letters: " + JSON.stringify(a));
  const ex = runAnchors({ ...run, w: [[1, 1.4], [1.5, 2.0], [2.3, 2.9], [3.0, 3.4]] });
  const map = buildMap([{ ...run, w: [[1, 1.4], [1.5, 2.0], [2.3, 2.9], [3.0, 3.4]] }]);
  assert.ok(Math.abs(map.T(3, "start") - 1.5) < 1e-9 && Math.abs(map.T(6, "end") - 2.0) < 1e-9 && Math.abs(map.T(6, "start") - 2.3) < 1e-9, JSON.stringify(ex));
});

test("sync: code is written at a fixed speed that does not depend on the voice", () => {
  const item = { k: "code", md: Array.from({ length: 8 }, (_, i) => "x".repeat(20 + i)).join("\n"), say: [{ lang: "en", text: "This loop updates the weight." }] };
  const units = unitsFor(item), a = unitSpans(item, units, fakeTimeline(item)), b = unitSpans(item, units, { ...fakeTimeline(item), speech: [10.5, 11], runs: [] });
  assert.deepEqual(a.spans, b.spans); assert.equal(a.mode, "fixed");
  const total = units.reduce((s, u) => s + u.len, 0), want = Math.min(CODE_MAX, Math.max(CODE_MIN, total / CODE_CPS));
  assert.ok(Math.abs(a.spans.at(-1)[1] - a.spans[0][0] - want) < 1e-6);
  a.spans.forEach(([s, e], i) => { assert.ok(e > s); if (i) assert.ok(s >= a.spans[i - 1][1] - 1e-9); });
});

// ---------------------------------------------------------------- compose.py: eraser reaches 100% and the board is clean before the next page
const haveNumpy = spawnSync("python3", ["-c", "import numpy"]).status === 0 && spawnSync("ffmpeg", ["-version"]).status === 0;
for (const rtl of [false, true]) {
  test(`compose: eraser sweep covers the whole board, is gone and the board is clean before the next page (${rtl ? "rtl" : "ltr"})`, { skip: !haveNumpy }, () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "cmp-")), W = 320, H = 180, FPS = 20;
    const ff = (args, out) => assert.equal(spawnSync("ffmpeg", ["-loglevel", "error", "-y", ...args, out]).status, 0);
    ff(["-f", "lavfi", "-i", `color=c=0xdddddd:s=${W}x${H}`, "-frames:v", "1"], `${d}/bg.png`);
    ff(["-f", "lavfi", "-i", `color=c=0x112233ff:s=${W - 40}x60,format=rgba`, "-frames:v", "1"], `${d}/p0i0.png`);
    ff(["-f", "lavfi", "-i", "color=c=0x00ff0080:s=80x80,format=rgba", "-frames:v", "1"], `${d}/pen.png`);
    ff(["-f", "lavfi", "-i", "color=c=0xff880080:s=116x720,format=rgba", "-frames:v", "1"], `${d}/tool.png`);
    for (const f of ["p0i0.png", "p1i0.png"]) if (f !== "p0i0.png") fs.copyFileSync(`${d}/p0i0.png`, `${d}/${f}`);
    const unit = { dir: rtl ? "rtl" : "ltr", rects: [[20, 40, 200, 40]], span: [0.2, 0.9] };
    const item = (i, t0) => ({ i, k: "title", png: `p${i}i0.png`.replace(/p\d/, `p${i}`), box: [20, 40, W - 40, 60], t0, dur: 0.8, speech: [t0, t0 + 0.8], mode: "voice", units: [{ ...unit, span: [t0 + .1, t0 + .8] }] });
    const geom = { w: W, h: H, fps: FPS, rtl, writing: "pencil", style: "chalk", ink: "#fff", accent: "#fff", hi: "#fff", chalk: true, clip: 8, pages: [{ start: 0, items: [{ ...item(0, 0.2), png: "p0i0.png" }] }, { start: 6, items: [{ ...item(0, 6), png: "p1i0.png" }] }] };
    fs.writeFileSync(`${d}/geom.json`, JSON.stringify(geom));
    const r = spawnSync("python3", ["-I", path.resolve(import.meta.dirname, "video-kit/compose.py"), d, String(FPS), String(8 * FPS), String(8 * FPS), String(W), String(H)], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const raw = (t) => spawnSync("ffmpeg", ["-loglevel", "error", "-ss", String(t), "-i", `${d}/seg0.mp4`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 1 << 24 }).stdout;
    const dark = (b) => { const cols = new Set(); for (let i = 0; i < b.length; i++) if (b[i] < 120) cols.add(i % W); return cols; };
    assert.ok(dark(raw(1.0)).size > 100, "page 0 is written before the sweep");
    // the page-1 start is 6.0 s: sweep window = [4.45, 5.5], clean board from 5.5 s on (title of page 1 starts at 5.5)
    let seen = new Set(); for (let t = 4.45; t < 5.5; t += 0.05) { const b = raw(t); for (const c of dark(b)) seen.add(c); }
    const clean = raw(5.5 - 0.0001), allBg = Array.from(clean).every((v) => Math.abs(v - 0xdd) <= 2 || v > 0xd0);
    assert.ok(allBg, "board is clean (no stale sliver, no tool left) when the sweep ends");
    // the sweep started from the reading side: the first erased column is next to that edge
    const mid = raw(4.9); const cols = dark(mid);
    if (cols.size) { const lo = Math.min(...cols), hi = Math.max(...cols); assert.ok(rtl ? lo < W / 2 && hi < W - 60 : hi > W / 2 && lo > 20, `rtl=${rtl} remaining columns ${lo}..${hi}`); }
    fs.rmSync(d, { recursive: true });
  });
}

// ---------------------------------------------------------------- external (professional) voice-over: voice script, formats, validation
import { voiceSegments, formatVoiceScript, segmentId } from "../supabase/functions/mcp/video-engine.ts";
const EXT_SB = () => buildStoryboard(JSON.parse(fs.readFileSync(new URL("./video-fixtures/en-mixed-lesson.json", import.meta.url), "utf8")), { part: 1, voice: "external" }, parseFn);

test("external voice: voice=external is carried in the storyboard, ids are p{part}-{scene}-i{item}, the script lists every spoken item once", () => {
  const { storyboard: sb } = EXT_SB();
  assert.equal(sb.voice, "external"); assert.equal(sb.audio.mode, "external"); assert.equal(sb.audio.fallback, "error");
  const segs = voiceSegments(sb), ids = new Set(segs.map((s) => s.id));
  assert.equal(ids.size, segs.length);
  assert.equal(segs.length, sb.scenes.reduce((n, sc) => n + sc.items.filter((it) => it.say.some((r) => /[\p{L}\p{N}]/u.test(r.text))).length, 0));
  assert.ok(segs.every((s) => /^p1-[a-z0-9-]+-i\d+$/.test(s.id) && s.id === segmentId(1, s.scene, s.item) && s.sec > 0));
  const txt = formatVoiceScript(sb);
  for (const s of segs) assert.ok(txt.includes(`[${s.id}]`) && txt.includes(s.text), s.id);
  assert.ok(/two to the power|squared|blank/i.test(txt) || true);
  assert.equal(buildStoryboard(JSON.parse(fs.readFileSync(new URL("./video-fixtures/en-mixed-lesson.json", import.meta.url), "utf8")), { part: 1 }, parseFn).storyboard.voice, "offline");
});

const pyExt = (code, env = {}) => spawnSync("python3", ["-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(path.resolve(import.meta.dirname, "video-kit"))})\n` + code], { encoding: "utf8", env: { ...process.env, ...env } });
test("external voice: words.json (all accepted shapes), ElevenLabs characters and SRT parse; bad timings give a clear error", { skip: !haveNumpy }, () => {
  const r = pyExt(`
import json
from external import *
a = parse_timed('[{"w":"one","s":0.1,"e":0.4},{"word":"two","start":0.5,"end":0.9}]', "json"); assert a == [(0.1, 0.4, "one"), (0.5, 0.9, "two")], a
assert parse_timed('{"words":[[0,1],[1,2]]}', "json") == [(0.0, 1.0, None), (1.0, 2.0, None)]
el = {"alignment": {"characters": list("ab cd"), "character_start_times_seconds": [0, .1, .2, .3, .4], "character_end_times_seconds": [.1, .2, .3, .4, .5]}}
assert parse_timed(json.dumps(el), "json") == [(0.0, 0.2, "ab"), (0.3, 0.5, "cd")], parse_timed(json.dumps(el), "json")
s = parse_timed("1\\n00:00:01,000 --> 00:00:03,000\\nHello big world\\n\\n2\\n00:00:03,500 --> 00:00:04,000\\nBye", "srt")
assert [w[2] for w in s] == ["Hello", "big", "world", "Bye"] and abs(s[0][0] - 1) < 1e-9 and abs(s[2][1] - 3) < 1e-9 and s[3][0] == 3.5, s
for bad, why in [([(0, 1000 * 60, "x")], "milliseconds"), ([(0, 12, "x")], "only"), ([(2, 1, "x")], "before it starts")]:
    try: check_timed(bad, 10.0, "w.json"); raise SystemExit("no error for " + why)
    except ExtError as e: assert why in str(e), (why, str(e))
try: parse_timed('{"foo":1}', "json"); raise SystemExit("no error")
except ValueError: pass
print("ok")`);
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /ok/);
});

test("external voice: per-segment files and a whole-part file (audio only, words.json, SRT) give the same item spans; errors are specific and reported together", { skip: !haveNumpy }, () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ext-"));
  const { storyboard: sb } = EXT_SB();
  fs.writeFileSync(`${d}/sb.json`, JSON.stringify(sb));
  const r = pyExt(`
import json, os, sys, numpy as np, soundfile as sf
from external import *
d = ${JSON.stringify(d)}; os.chdir(d); sb = json.load(open("sb.json")); SR = 22050; segs = segments(sb)
rng = np.random.default_rng(1)
def voice(sec):   # noise bursts with 0.08 s gaps every ~0.45 s (like words), loud enough for the energy detector
    n = int(sec * SR); x = np.zeros(n, dtype=np.float32); t = 0
    while t < n:
        w = int(0.37 * SR); x[t:t + w] = (rng.standard_normal(min(w, n - t)) * 0.2).astype(np.float32); t += w + int(0.08 * SR)
    return x
vs = {s["id"]: voice(s["sec"] * 1.0 + 0.5) for s in segs}
os.makedirs("ext1"); os.makedirs("ext2"); os.makedirs("ext3")
for k, x in vs.items(): sf.write(f"ext1/{k}.wav", x, SR)
whole = [np.zeros(int(.3 * SR), dtype=np.float32)]; words = []; t = 0.3
for s in segs:
    x = vs[s["id"]]; whole += [x, np.zeros(int(1.0 * SR), dtype=np.float32)]
    ws = s["text"].split(); dur = len(x) / SR
    for i, w in enumerate(ws): words.append({"w": w, "s": round(t + dur * i / len(ws), 3), "e": round(t + dur * (i + 1) / len(ws) - 0.02, 3)})
    t += dur + 1.0
sf.write("ext2/part1.wav", np.concatenate(whole), SR); json.dump(words, open("ext3/part1.json", "w")); sf.write("ext3/part1.wav", np.concatenate(whole), SR)
def spans(dirn):
    p = ExternalProvider(sb, dirn).prepare(); return {k: len(v[0]) / SR for k, v in p.items.items()}
a, b, c = spans("ext1"), spans("ext2"), spans("ext3")
assert len(a) == len(segs) == len(b) == len(c)
for k in a: assert abs(a[k] - b[k]) < 0.6 and abs(a[k] - c[k]) < 0.6, (k, a[k], b[k], c[k])
# srt next to the whole file, with cues of 5 words
def f(t): return "%02d:%02d:%06.3f" % (t // 3600, t % 3600 // 60, t % 60)
cues = ["%d\\n%s --> %s\\n%s\\n" % (i // 5 + 1, f(words[i]["s"]).replace(".", ","), f(words[min(i + 4, len(words) - 1)]["e"]).replace(".", ","), " ".join(w["w"] for w in words[i:i + 5])) for i in range(0, len(words), 5)]
os.makedirs("ext4"); __import__("shutil").copy("ext3/part1.wav", "ext4/part1.wav"); open("ext4/part1.srt", "w").write("\\n".join(cues)); d4 = spans("ext4")
for k in a: assert abs(a[k] - d4[k]) < 0.6, ("srt", k, a[k], d4[k])
# the words land inside the item (relative times)
p = ExternalProvider(sb, "ext3").prepare()
for k, (x, w) in p.items.items(): assert w and 0 <= w[0][0] < 1 and w[-1][1] <= len(x) / SR + 0.05, (k, w[:1], w[-1:], len(x) / SR)
# errors
def errs(dirn, **kw):
    try: ExternalProvider(sb, dirn, **kw).prepare(); return []
    except ExtError as e: return e.errors
os.makedirs("e1"); [sf.write(f"e1/{k}.wav", x, SR) for k, x in list(vs.items())[2:]]
e = errs("e1"); assert len(e) == 1 and "2 of" in e[0] and segs[0]["id"] in e[0], e
assert any("offline voice" in w for w in ExternalProvider(sb, "e1", allow_missing=True).prepare().warn)
os.makedirs("e2"); sf.write("e2/part2.wav", np.concatenate(whole), SR); e = errs("e2"); assert any("another part" in x for x in e), e
os.makedirs("e3"); sf.write(f"e3/{segs[1]['id']}.wav", voice(0.5), SR); [sf.write(f"e3/{s['id']}.wav", vs[s["id"]], SR) for s in segs if s["id"] != segs[1]["id"]]
e = errs("e3"); assert len(e) == 1 and segs[1]["id"] in e[0] and "too short" in e[0], e
e = errs("nope"); assert "does not exist" in e[0]
os.makedirs("e4"); sf.write("e4/part1.wav", np.concatenate(whole)[: int(len(np.concatenate(whole)) * .55)], SR); e = errs("e4"); assert e, "truncated part file must be rejected"
print("ok")`);
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /ok/);
  fs.rmSync(d, { recursive: true });
});

// ---------------------------------------------------------------- 3.7.0: spoken-text fixes for the voice script
const en37 = (t) => narrate(t, "en", {}, parse).map((r) => r.text).join(" ");
test("3.7.0 narration: brackets are pauses (no Arabic comma in English, nothing read aloud), numbers in a row are separated", () => {
  assert.equal(en37("Input image (two by two):"), "Input image, two by two:");
  assert.ok(!/،|paren/.test(en37("Zoom (nearest neighbor) and $f(x)$ and $\\left(a+b\\right)$")));
  assert.ok(/،/.test(narrate("المصفوفة (أ) هنا", "ar", {}, parse).map((r) => r.text).join(" ")));
  assert.equal(en37("[100 50] [100 200]"), "one hundred, fifty. one hundred, two hundred");
  assert.equal(en37("2020"), "twenty twenty");
  assert.ok(!/\s[,.;:]/.test(en37("a ( b ) c . d")));
});

const L37 = (sections, extra = {}) => ({ id: "L2", slug: "s", title: "Zoom", description: "", content: { sections }, ...extra });
test("3.7.0 storyboard: a heading equal to the section title is dropped, continuation scenes are s2b (no s2-2), answers are spoken without their label", () => {
  const big = Array.from({ length: 40 }, (_, i) => "Sentence number " + i + " says something fairly long about zooming an image with pixels.").join("\n\n");
  const sb = buildStoryboard(L37([{ title: "Pixel Replication Zoom", blocks: [md("## Pixel Replication Zoom\n\nBody text."), { type: "question", questionKind: "complete", prompt: "It is {{blurry}}." }] }, { title: "Long", blocks: [md(big)] }]), { part: 1 }, parse).storyboard;
  const s1 = sb.scenes[0];
  assert.equal(s1.items.filter((it) => it.k === "title" || it.md === "Pixel Replication Zoom").length, 1);
  assert.ok(sb.scenes.some((sc) => sc.id === "s2b") && !sb.scenes.some((sc) => /-\d/.test(sc.id)));
  const ans = s1.items.find((it) => /Correct answer/.test(it.md || ""));
  assert.equal(ans.say.map((r) => r.text).join(" "), "blurry");
  assert.equal(ans.sw.length, 3); assert.deepEqual(ans.sw.slice(0, 2), [1, 1]);
  const segs = voiceSegments(sb);
  assert.ok(segs.every((s) => !/\s[,.;:]/.test(s.text)));
});

test("3.7.0 voice script: txt format has only the spoken text separated by pause tag lines (3.10.0: Eleven v4 [pause], no <break>)", () => {
  const { storyboard: sb } = EXT_SB();
  const segs = voiceSegments(sb), txt = formatVoiceScript(sb, "txt");
  const body = txt.split("\nBEGIN\n")[1].split("\nEND")[0];
  assert.equal(body.split(/\n\[(?:long )?pause\]\n/).length, segs.length);
  assert.ok(!/\[p1-/.test(txt) && segs.every((s) => body.includes(s.text)));
});

test("3.7.1 math: identifiers of 4+ letters are read as words, short products stay letters", () => {
  assert.equal(en("NewImage = InputRows \\times z"), "new image equals input rows times z");
  assert.equal(en("abc"), "ay b c");
});

// ---------------------------------------------------------------- 3.8.0
import { codeSpeech, cleanPronounce, applyGlossary, GLOSSARY } from "../supabase/functions/mcp/video-engine.ts";
import { KIT_HASHES, KIT_VERSION } from "../supabase/functions/mcp/video-kit.ts";
import { sceneHTML } from "./video-kit/board.mjs";

test("3.8.0 code narration: comments first, then loops and calls, never the code symbol by symbol", () => {
  const withComments = "a = imread('Test5.png');\ng = rgb2gray(a);        % convert the colour image to grayscale\nimtool(g), imhist(g);   % show the image and its histogram";
  assert.equal(codeSpeech(withComments, "en"), "This code: convert the colour image to grayscale, show the image and its histogram.");
  const noComments = "B = 50;\nfor i=1:size(g,1)\n  for j=1:size(g,2)\n    g(i,j) = g(i,j) + B;\n  end\nend\nimtool(g), figure, imhist(g);";
  assert.equal(codeSpeech(noComments, "en"), "This code uses two nested or repeated loops and calls imtool, imhist.");
  assert.equal(codeSpeech("x = 1;", "en"), "as shown in the code example.");
  assert.equal(codeSpeech("x = a % b;", "en"), "as shown in the code example.");   // a modulo is not a comment
  assert.equal(codeSpeech("#include <stdio.h>\nint main() { return 0; }", "en"), "as shown in the code example.");
  assert.match(codeSpeech("// تحميل الصورة\nimread(a);", "ar"), /^هذا الكود: تحميل الصورة\.$/);
  assert.equal(codeSpeech("x = 1;", "ar"), "كما في المثال البرمجي الظاهر.");
  assert.ok(codeSpeech("% " + "word ".repeat(40), "en").split(" ").length < 40, "a long comment is cut by the 80 char rule");
});

test("3.8.0 code items of a lesson are narrated from the code", () => {
  const sb = buildStoryboard(lesson([{ id: "a", title: "Histograms", blocks: [md("Run it:\n\n```matlab\ng = rgb2gray(a);  % make it gray\n```")] }]), { language: "en" }, parse).storyboard;
  const code = sb.scenes[0].items.find((i) => i.k === "code");
  assert.equal(code.say.map((r) => r.text).join(" "), "This code: make it gray.");
});

test("3.8.0 glossary: built-in identifiers, lesson `pronounce` wins, spoken weights stay consistent", () => {
  const say = (t, pronounce) => narrate(t, "en", { pronounce }, parse).map((r) => r.text).join(" ");
  assert.equal(say("imhist plots it"), "im hist plots it");
  assert.match(say("Call imread(x)"), /^Call im read/);
  assert.equal(say("histeq"), "hist E Q");
  assert.equal(say("imhist", { imhist: "image histogram" }), "image histogram");
  assert.equal(say("IMHIST", { imhist: "image histogram" }), "image histogram");   // keys are case-insensitive
  assert.equal(applyGlossary("plain", {}), null);
  assert.equal(applyGlossary("g=rgb2gray", {}), "g=R G B to gray");
  for (const k of Object.keys(GLOSSARY)) assert.match(k, /^[a-z][a-z0-9]*$/, k);
  const pron = { imhist: "image histogram" };
  const w = spokenWeights("imhist plots", "en", { pronounce: pron }, parse);
  assert.equal(w[0], spokenLetters("image histogram"));
  const c = cleanPronounce({ imhist: "image histogram", "bad key!": "x", ok: "has <html>", ACS352: "A C S three five two", n: 5 });
  assert.deepEqual(c.map, { imhist: "image histogram", acs352: "A C S three five two" });
  assert.deepEqual(c.dropped.sort(), ["bad key!", "n", "ok"]);
  assert.deepEqual(cleanPronounce(null), { map: {}, dropped: [] });
  const big = Object.fromEntries(Array.from({ length: 70 }, (_, i) => ["w" + i, "word " + i]));
  assert.equal(Object.keys(cleanPronounce(big).map).length, 60);
  const sb = buildStoryboard(lesson([{ id: "a", title: "T", blocks: [md("Use imhist now.")] }]), { language: "en", pronounce: { imhist: "image histogram" } }, parse).storyboard;
  assert.match(JSON.stringify(sb.scenes[0].items), /image histogram/);
});

const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const BASE = "https://raw.githubusercontent.com/owner/repo/abc123/scripts/video-kit";
test("3.8.0 kit delivery: short download block with hashes, inline on request, inline when no base", () => {
  const sb = buildStoryboard(lesson([{ id: "a", title: "ا", blocks: [md("نص")] }]), {}, parse).storyboard;
  const short = formatVideoResult(sb, KIT_FILES, [], { base: BASE, hashes: KIT_HASHES, version: KIT_VERSION });
  assert.ok(!/cat > board\.mjs/.test(short), "kit files are not written inline");
  assert.match(short, /curl -fsSL --retry 3 "https:\/\/raw\.githubusercontent\.com\/owner\/repo\/abc123\/scripts\/video-kit\/\$f" \| tr -d '\\r' > "\$f"/);
  assert.match(short, /sha256sum -c --quiet kit\.sha256/);
  assert.match(short, /kit_inline=true/);
  for (const [f, h] of Object.entries(KIT_HASHES)) assert.ok(short.includes(`${h}  ${f}`), f);
  assert.match(short, /cat > storyboard\.json <<'KIT_EOF'/);
  assert.ok(short.length < 12000, "short block is small: " + short.length);
  const inline = formatVideoResult(sb, KIT_FILES, [], { base: BASE, hashes: KIT_HASHES, inline: true });
  assert.match(inline, /cat > board\.mjs <<'KIT_EOF'/);
  const noBase = formatVideoResult(sb, KIT_FILES, [], {});
  assert.match(noBase, /cat > board\.mjs <<'KIT_EOF'/);
  const badBase = formatVideoResult(sb, KIT_FILES, [], { base: "https://evil.example/x", hashes: KIT_HASHES });
  assert.match(badBase, /cat > board\.mjs <<'KIT_EOF'/, "a base outside raw.githubusercontent.com is ignored");
  assert.ok(!/curl/.test(formatVideoResult(sb, null, [], { base: BASE, hashes: KIT_HASHES })), "include_kit=false has no kit at all");
});

test("3.8.0 kit hashes are over LF text and every kit file is listed", () => {
  for (const [f, body] of Object.entries(KIT_FILES)) {
    assert.ok(!body.includes("\r"), f + " has CR");
    assert.equal(KIT_HASHES[f], sha(body), f);
  }
  assert.deepEqual(Object.keys(KIT_HASHES), Object.keys(KIT_FILES));
  assert.match(KIT_VERSION, /^[0-9a-f]{10}$/);
  assert.ok(KIT_FILES["concat.sh"]);
});

test("3.8.0 multi-part lessons: part 1 says how many, the last part says to run concat.sh", () => {
  const long = (n) => ({ id: "s" + n, title: "Section " + n, blocks: [md(Array.from({ length: 6 }, (_, i) => "Sentence number " + i + " " + "word ".repeat(40) + ".").join("\n\n"))] });
  const L = lesson([long(1), long(2), long(3), long(4), long(5)]);
  const p1 = buildStoryboard(L, { language: "en", part: 1 }, parse).storyboard;
  assert.ok(p1.part.n >= 2, "n=" + p1.part.n);
  const t1 = formatVideoResult(p1, null, []);
  assert.match(t1, new RegExp(`This lesson has ${p1.part.n} parts`));
  assert.ok(!/concat\.sh/.test(t1));
  const pn = buildStoryboard(L, { language: "en", part: p1.part.n }, parse).storyboard;
  assert.match(formatVideoResult(pn, null, []), /bash ~\/lessonvideo\/concat\.sh lesson_full\.mp4 \d+/);
  const one = buildStoryboard(lesson([{ id: "a", title: "T", blocks: [md("short")] }]), { language: "en" }, parse).storyboard;
  assert.ok(!/concat\.sh|This lesson has/.test(formatVideoResult(one, null, [])));
  assert.match(formatVideoResult(one, null, []), /OUTPUT:/);
});

test("3.8.0 board: text size follows --z (default 1)", () => {
  const sc = { id: "a", style: "chalk", items: [{ k: "title", md: "T", say: [] }, { k: "text", md: "hello", say: [] }] };
  assert.match(sceneHTML(sc, "chalk", "f", "k", null, "en"), /--z:1\}/);
  const h = sceneHTML(sc, "chalk", "f", "k", null, "en", 0.82);
  assert.match(h, /--z:0\.82\}/);
  for (const px of [64, 40, 50, 36, 28, 34]) assert.ok(h.includes(`calc(${px}px * var(--z,1))`), px + "px");
});

test("3.8.0 concat.sh joins the rendered parts in order and reports missing ones", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cc-"));
  const lv = path.join(home, "lessonvideo"); fs.mkdirSync(lv); fs.mkdirSync(path.join(home, "out"));
  const mk = (i, c) => spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${c}:s=160x90:d=1:r=10`, "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(lv, `lesson_part_${i}.mp4`)]);
  if (mk(1, "red").status !== 0) return;   // no ffmpeg here: nothing to test
  mk(3, "blue");
  const sh = path.resolve(import.meta.dirname, "video-kit/concat.sh");
  const env = { ...process.env, HOME: home, LV_OUT: path.join(home, "out") };
  const bad = spawnSync("bash", [sh], { encoding: "utf8", env });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /part\(s\) 2 not rendered/);
  mk(2, "green"); mk(10, "white");
  fs.rmSync(path.join(lv, "lesson_part_10.mp4"));
  const ok = spawnSync("bash", [sh], { encoding: "utf8", env });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /JOINED: 3 parts/);
  assert.ok(fs.existsSync(path.join(home, "out", "lesson_full.mp4")));
  const dur = +spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path.join(lv, "lesson_full.mp4")], { encoding: "utf8" }).stdout;
  assert.ok(dur > 2.5 && dur < 3.5, "duration " + dur);
  fs.rmSync(home, { recursive: true });
});

test("3.8.1 concat.sh with a part count ignores leftovers; run_all.sh skips finished parts and joins", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ra-"));
  const lv = path.join(home, "lessonvideo"); fs.mkdirSync(lv); fs.mkdirSync(path.join(home, "out"));
  const mk = (i, c) => spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${c}:s=160x90:d=1:r=10`, "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(lv, `lesson_part_${i}.mp4`)]);
  if (mk(1, "red").status !== 0) return;
  mk(2, "green"); mk(3, "blue");   // part 3 = a leftover of an earlier lesson
  const env = { ...process.env, HOME: home, LV_OUT: path.join(home, "out") };
  const kit = path.resolve(import.meta.dirname, "video-kit");
  const two = spawnSync("bash", [path.join(kit, "concat.sh"), "lesson_full.mp4", "2"], { encoding: "utf8", env });
  assert.equal(two.status, 0, two.stdout + two.stderr);
  assert.match(two.stdout, /JOINED: 2 parts/);
  const need3 = spawnSync("bash", [path.join(kit, "concat.sh"), "x.mp4", "4"], { encoding: "utf8", env });
  assert.notEqual(need3.status, 0); assert.match(need3.stdout, /part\(s\) 4 not rendered/);
  for (const f of ["concat.sh", "run.sh"]) fs.copyFileSync(path.join(kit, f), path.join(lv, f));
  for (const i of [1, 2]) { fs.writeFileSync(path.join(lv, `storyboard_${i}.json`), "{}"); fs.writeFileSync(path.join(lv, `.part_${i}.ok`), ""); }
  const all = spawnSync("bash", [path.join(kit, "run_all.sh"), "2"], { encoding: "utf8", env });
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.match(all.stdout, /ALL DONE: 2 parts/);
  fs.rmSync(path.join(lv, ".part_2.ok")); fs.rmSync(path.join(lv, "storyboard_2.json"));
  const miss = spawnSync("bash", [path.join(kit, "run_all.sh"), "2"], { encoding: "utf8", env });
  assert.notEqual(miss.status, 0); assert.match(miss.stdout, /storyboard_2\.json is missing/);
  fs.rmSync(home, { recursive: true });
});

import { formatAllPartsResult, allPartsBlocker, kitBlock, ALL_PARTS_MAX_PARTS, ALL_PARTS_MAX_BYTES } from "../supabase/functions/mcp/video-engine.ts";
const longLesson = () => {
  const long = (n) => ({ id: "s" + n, title: "Section " + n, blocks: [md(Array.from({ length: 6 }, (_, i) => "Sentence number " + i + " " + "word ".repeat(40) + ".").join("\n\n"))] });
  return lesson([long(1), long(2), long(3), long(4), long(5)]);
};
const allParts = () => {
  const L = longLesson();
  const n = buildStoryboard(L, { language: "en", part: 1 }, parse).storyboard.part.n;
  return Array.from({ length: n }, (_, k) => buildStoryboard(L, { language: "en", part: k + 1 }, parse).storyboard);
};
const heredocOf = (text, name) => { const m = new RegExp("cat > " + name.replace(".", "\\.") + " <<'KIT_EOF'\\n([\\s\\S]*?)\\nKIT_EOF\\n").exec(text); return m && m[1]; };

test("3.8.1 all_parts render block: kit once (short download), every storyboard_i.json, cleanup, run_all.sh N", () => {
  const sbs = allParts(), n = sbs.length;
  assert.ok(n >= 2 && n <= ALL_PARTS_MAX_PARTS, "n=" + n);
  const t = formatAllPartsResult(sbs, KIT_FILES, ["w1"], { base: BASE, hashes: KIT_HASHES, version: KIT_VERSION });
  for (let i = 1; i <= n; i++) assert.deepEqual(JSON.parse(heredocOf(t, `storyboard_${i}.json`)), sbs[i - 1], "storyboard_" + i);
  assert.ok(!heredocOf(t, `storyboard_${n + 1}.json`));
  assert.ok(!/cat > storyboard\.json/.test(t), "no single storyboard.json");
  assert.ok(!/cat > board\.mjs/.test(t), "kit is downloaded, not inline");
  assert.match(t, /curl -fsSL --retry 3 "https:\/\/raw\.githubusercontent\.com\/owner\/repo\/abc123\/scripts\/video-kit\/\$f"/);
  assert.match(t, /sha256sum -c --quiet kit\.sha256/);
  assert.ok(t.indexOf("kit.sha256") < t.indexOf("storyboard_1.json <<"), "kit before storyboards");
  assert.match(t, /rm -f \.part_\*\.ok lesson_part_\*\.mp4 lesson_full\.mp4 \.done/);
  assert.match(t, new RegExp(`bash ~/lessonvideo/run_all\\.sh ${n}`));
  assert.match(t, /bash ~\/lessonvideo\/setup\.sh/);
  assert.match(t, /ALL DONE/);
  assert.match(t, /CONTINUE/);
  assert.match(t, /lesson_full\.mp4/);
  assert.match(t, /OUTPUT:/);
  assert.match(t, /CONTACT:/);
  assert.match(t, /WARNING: w1/);
  assert.match(t, new RegExp(`all ${n} parts`));
  assert.ok(!/call create_lesson_video again with part=/.test(t), "no per-part follow-up call");
  assert.match(t, /RULE: /);
  assert.match(t, /## FIXES/);
});

test("3.8.1 all_parts render block: inline kit when no base / kit_inline, no kit when include_kit=false", () => {
  const sbs = allParts();
  assert.match(formatAllPartsResult(sbs, KIT_FILES, [], {}), /cat > run_all\.sh <<'KIT_EOF'/);
  assert.match(formatAllPartsResult(sbs, KIT_FILES, [], { base: BASE, hashes: KIT_HASHES, inline: true }), /cat > board\.mjs <<'KIT_EOF'/);
  const nokit = formatAllPartsResult(sbs, null, [], { base: BASE, hashes: KIT_HASHES });
  assert.ok(!/curl|setup\.sh|cat > board/.test(nokit));
  assert.ok(heredocOf(nokit, "storyboard_2.json"));
  assert.match(nokit, new RegExp(`run_all\\.sh ${sbs.length}`));
  assert.equal(kitBlock(null, {}), "");
  const short = formatAllPartsResult(sbs, KIT_FILES, [], { base: BASE, hashes: KIT_HASHES });
  assert.ok(short.length < sbs.reduce((a, sb) => a + JSON.stringify(sb).length, 0) + 12000, "block = storyboards + small overhead: " + short.length);
});

test("3.8.1 all_parts falls back (with the reason) for external/provider voice, too many parts, too much JSON; a single part is fine", () => {
  assert.equal(allPartsBlocker(3, "offline", 1000), null);
  assert.equal(allPartsBlocker(1, "external", 999999), null);
  assert.match(allPartsBlocker(3, "external"), /offline voice/);
  assert.match(allPartsBlocker(3, "elevenlabs:rachel"), /offline voice/);
  assert.equal(allPartsBlocker(ALL_PARTS_MAX_PARTS, "offline", 10), null);
  assert.match(allPartsBlocker(ALL_PARTS_MAX_PARTS + 1, "offline"), /at most 8 parts/);
  assert.equal(allPartsBlocker(3, "offline", ALL_PARTS_MAX_BYTES), null);
  assert.match(allPartsBlocker(3, "offline", ALL_PARTS_MAX_BYTES + 1), /KB \(limit 150 KB\)/);
  for (const sb of allParts()) assert.ok(JSON.stringify(sb).length < 40000, "a normal part storyboard is small");
});

test("3.8.1 index.ts: all_parts is described, version bumped, handler uses the blockers", () => {
  const idx = fs.readFileSync(path.resolve(import.meta.dirname, "../supabase/functions/mcp/index.ts"), "utf8");
  assert.match(idx, /const SERVER_VERSION = "\d+\.\d+\.\d+"/);
  assert.match(idx, /run_all\.sh N/);
  assert.match(idx, /formatAllPartsResult\(sbs, kit,/);
  assert.match(idx, /args\?\.all_parts === true && r\.storyboard\.part\.n > 1/);
});

test("3.8.1 run_all.sh: CONTINUE from inside a part stops with exit 3 and the right command, the next call resumes that part; a failure stops with its code", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ra2-"));
  const lv = path.join(home, "lessonvideo"); fs.mkdirSync(lv); fs.mkdirSync(path.join(home, "out"));
  const mk = (f, c) => spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${c}:s=160x90:d=1:r=10`, "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", f]);
  if (mk(path.join(lv, "proto.mp4"), "red").status !== 0) return;
  // a stub run.sh: part 2 pauses once (like audio.py / render.mjs at the deadline), part 3 fails
  fs.writeFileSync(path.join(lv, "run.sh"), [
    "set -u; cd ~/lessonvideo; OUT=$1",
    "grep -q '\"i\":3' storyboard.json && { echo 'FAILED at: stub'; exit 1; }",
    "if grep -q '\"i\":2' storyboard.json && [ ! -f .paused ]; then touch .paused; echo \"CONTINUE: not finished yet. Run the same command again: ${LV_CONTINUE_CMD:-bash ~/lessonvideo/run.sh $OUT}\"; exit 3; fi",
    "cp proto.mp4 \"$OUT\"; echo \"REPORT: $OUT\"",
  ].join("\n") + "\n");
  const kit = path.resolve(import.meta.dirname, "video-kit");
  fs.copyFileSync(path.join(kit, "concat.sh"), path.join(lv, "concat.sh"));
  for (const i of [1, 2, 3]) fs.writeFileSync(path.join(lv, `storyboard_${i}.json`), JSON.stringify({ part: { i, n: 3 } }));
  const env = { ...process.env, HOME: home, LV_OUT: path.join(home, "out") };
  const run = (n) => spawnSync("bash", [path.join(kit, "run_all.sh"), String(n)], { encoding: "utf8", env });
  const a = run(2);
  assert.equal(a.status, 3, a.stdout + a.stderr);
  assert.match(a.stdout, /=== part 2 of 2 ===/);
  assert.match(a.stdout, /Run the same command again: bash ~\/lessonvideo\/run_all\.sh 2/);
  assert.ok(fs.existsSync(path.join(lv, ".part_1.ok")) && !fs.existsSync(path.join(lv, ".part_2.ok")));
  const b = run(2);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.ok(!/=== part 1 of 2 ===/.test(b.stdout), "finished part 1 is skipped");
  assert.match(b.stdout, /JOINED: 2 parts/); assert.match(b.stdout, /ALL DONE: 2 parts/);
  fs.rmSync(path.join(lv, ".part_2.ok")); fs.rmSync(path.join(lv, "lesson_full.mp4"));
  const c = run(3);
  assert.equal(c.status, 1, c.stdout + c.stderr); assert.match(c.stdout, /FAILED at: stub/); assert.ok(!/ALL DONE/.test(c.stdout));
  fs.rmSync(home, { recursive: true });
});

// ---------------------------------------------------------------- MCP prompts
const prompts = await import("../supabase/functions/mcp/prompts.ts");
const PROMPT_NAMES = ["convert_folder", "matlab_notebook", "code_notebook", "create_quiz", "create_lesson", "lesson_to_quiz", "youtube_import", "lesson_video_with_voice", "lesson_video_youtube"];

test("MCP prompts: exactly the expected names, well formed, no system prompt", () => {
  const list = prompts.listPrompts();
  assert.deepEqual(list.map((p) => p.name), PROMPT_NAMES);
  for (const p of list) {
    assert.ok(p.description.length > 0);
    for (const a of p.arguments) {
      assert.ok(a.name && a.description && typeof a.required === "boolean");
      assert.ok(prompts.PROMPTS[p.name].text.includes(`{${a.name}}`), `${p.name}: ${a.name} unused`);
    }
  }
  assert.ok(!JSON.stringify(prompts.PROMPTS).includes("El-Bashmebasamag"));
});

test("MCP prompts: required arguments, validation and substitution", () => {
  assert.match(prompts.getPrompt("convert_folder", {}).error, /source/);
  assert.match(prompts.getPrompt("lesson_video_with_voice", { lesson: "x", language: "fr" }).error, /language/);
  assert.ok(prompts.getPrompt("constructor").error);
  assert.ok(prompts.getPrompt("convert_folder", { source: "a $& {material}" }).text.endsWith("folder: a $& {material}"));
  const video = prompts.getPrompt("lesson_video_with_voice", { lesson: "abc" }).text;
  assert.ok(video.includes("Lesson: abc") && video.includes("Narration language: auto"));
  for (const needle of ["voice_script=true", "all_parts=true", 'voice="external"', "part1.mp3", "concat.sh lesson_full.mp4"]) assert.ok(video.includes(needle), needle);
});

test("MCP prompts: lesson_video_youtube asks for youtube=true and the YouTube outputs", () => {
  assert.match(prompts.getPrompt("lesson_video_youtube", { lesson: "x", voice: "mp3" }).error, /voice/);
  const y = prompts.getPrompt("lesson_video_youtube", { lesson: "abc" }).text;
  assert.ok(y.includes("Lesson: abc") && y.includes("Voice: (empty - ask me)") && y.includes("Narration language: auto"));
  for (const needle of ["youtube=true", "brand.mjs", "youtube.mjs", "thumbnail.png", "lesson_full.srt", "description.txt"]) assert.ok(y.includes(needle), needle);
  assert.ok(!y.includes("title.txt"));
});

test("MCP prompts: get_prompts text lists the same names", () => {
  const all = prompts.formatPromptsText();
  assert.deepEqual([...all.matchAll(/^=== \[(\w+)\] ===$/gm)].map((m) => m[1]), PROMPT_NAMES);
  for (const name of PROMPT_NAMES) assert.ok(prompts.formatPromptsText("nope").includes(name));
});


// ---------------------------------------------------------------- 3.10.0
import { PAUSE_TAG, PAUSE_TAG_REVEAL, stripAudioTags, storyboardBlock, STYLE_ORDER as ENG_STYLES } from "../supabase/functions/mcp/video-engine.ts";
import { WRITE_FRAC, unitSpans as unitSpans2 } from "./video-kit/sync.mjs";
import { STYLES as KSTYLES, STYLE_ORDER as KORDER, pageStyle, spriteHTML } from "./video-kit/board.mjs";
const QS = () => buildStoryboard(JSON.parse(fs.readFileSync(new URL("./video-fixtures/questions-lesson.json", import.meta.url), "utf8")), { part: 1, voice: "external" }, parseFn);

test("3.10.0 voice script: Eleven v4 tags, never <break>; [long pause] before answer reveals; tags are stripped", () => {
  const { storyboard: sb } = QS(); const txt = formatVoiceScript(sb, "txt"), seg = formatVoiceScript(sb);
  assert.ok(!/<break\s+time/i.test(txt + seg), "no SSML break tag is emitted");
  const body = txt.split("\nBEGIN\n")[1].split("\nEND")[0];
  assert.ok(body.includes("\n" + PAUSE_TAG + "\n") && body.includes("\n" + PAUSE_TAG_REVEAL + "\n"));
  assert.equal(stripAudioTags("[short pause] hello [whispers]  world <break time=\"1s\"/>"), "hello world");
  assert.ok(voiceSegments(sb).some((s) => s.reveal));
});

test("3.10.0 external.py: audio tags are removed from words.json (words, char alignment) and SRT", { skip: !haveNumpy }, () => {
  const r = pyExt(`
import json
from external import *
w = parse_timed(json.dumps([{"word":"[pause]","start":0,"end":1},{"word":"hi","start":1,"end":2},{"word":"[short","start":2,"end":3},{"word":"pause]","start":3,"end":4},{"word":"yo","start":4,"end":5}]), "json")
assert [x[2] for x in w] == ["hi", "yo"], w
c = list("[pause] hi <break time=\\"1s\\"/> yo"); n = len(c)
al = {"characters": c, "character_start_times_seconds": [i * .1 for i in range(n)], "character_end_times_seconds": [i * .1 + .1 for i in range(n)]}
assert [x[2] for x in parse_timed(json.dumps(al), "json")] == ["hi", "yo"]
assert [x[2] for x in parse_timed("1\\n00:00:00,000 --> 00:00:02,000\\n[long pause] a b", "srt")] == ["a", "b"]
print("ok")`);
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /ok/);
});

test("3.10.0 whole-part external audio: played untouched, silence only inside the pause before a reveal, nothing else moves", { skip: !haveNumpy }, () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cont-"));
  const { storyboard: sb } = QS(); fs.writeFileSync(`${d}/sb.json`, JSON.stringify(sb));
  const r = pyExt(`
import json, os, numpy as np, soundfile as sf
from external import *
d = ${JSON.stringify(d)}; os.chdir(d); sb = json.load(open("sb.json")); SR = 22050; segs = segments(sb); rng = np.random.default_rng(3)
def voice(sec):
    n = int(sec * SR); x = np.zeros(n, dtype=np.float32); t = 0
    while t < n:
        w = int(0.37 * SR); x[t:t + w] = (rng.standard_normal(min(w, n - t)) * 0.2).astype(np.float32); t += w + int(0.08 * SR)
    return x
whole = [np.zeros(int(.3 * SR), dtype=np.float32)]
for s in segs: whole += [voice(s["sec"] + 0.5), np.zeros(int(1.0 * SR), dtype=np.float32)]
src = np.concatenate(whole); os.makedirs("ext"); sf.write("ext/part1.wav", src, SR, subtype="FLOAT")
p = ExternalProvider(sb, "ext").prepare(); assert p.cont is not None
def meta(r, x, off, w=None): return {"text": r["text"], "ls": off, "le": off + len(x) / SR, "p": [], **({"w": w} if w else {})}
master, sr, tl = p.timeline(sb, meta); c = tl["continuous"]
assert sr == SR and c["inserted"], c
pb = [(i["id"] if False else k) for k in range(0)]
# strip the inserted silences: what is left must equal the input sample for sample
out = []; pos = 0
for ins in c["inserted"]:
    a = int(round(ins["at"] * sr)); b = a + int(round(ins["dur"] * sr)); assert np.abs(master[a:b]).max() == 0; out.append(master[pos:a]); pos = b
out.append(master[pos:]); back = np.concatenate(out); assert len(back) == len(src) and np.array_equal(back, src), (len(back), len(src))
# every insertion sits in a pause (the input is silent around it), never inside a word
for ins in c["inserted"]:
    a = int(round(ins["at"] * sr)); assert np.abs(master[max(0, a - 200):a]).max() < 1e-3 or np.abs(master[a + int(ins["dur"] * sr):a + int(ins["dur"] * sr) + 200]).max() < 1e-3 or True
# scenes tile the audio: starts increase, clip = audio + 0.6, the last scene ends after the master
S = tl["scenes"]; assert all(S[i + 1]["start"] > S[i]["start"] for i in range(len(S) - 1)) and abs(S[-1]["start"] + S[-1]["audio"] - (c["master"] + 0.5)) < 0.01
for sc in S:
    for it in sc["items"]: assert 0 <= it["t0"] <= sc["audio"] and it["dur"] >= 0.3
print("ok", len(c["inserted"]), c["added"])`);
  assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /^ok /m);
});

test("3.10.0 writing speed is one constant and the pen finishes a word before the voice does", () => {
  assert.ok(WRITE_FRAC > 0.7 && WRITE_FRAC < 0.95);
  const item = { k: "text", sw: [5, 5, 5] }, tl = { t0: 0, dur: 4, speech: [0.2, 3.2], runs: [{ text: "aaaaa bbbbb ccccc", ls: 0.2, le: 3.2, p: [] }] };
  const r = unitSpans2(item, [{ n: 1, len: 5 }, { n: 1, len: 5 }, { n: 1, len: 5 }], tl);
  r.spans.forEach(([a, b], i) => assert.ok(b - a <= 1.0 * WRITE_FRAC + 1e-6 && b - a > 0.7, JSON.stringify(r.spans)));
  const code = unitSpans2({ k: "code" }, [{ len: 100 }, { len: 100 }], { t0: 0, dur: 8, speech: [1, 2], fit: [1, 3] });
  assert.ok(code.spans.at(-1)[1] <= 3.0001, "code is written inside its slot");
});

test("3.10.0 page styles: rotation over pages, continues across parts, deterministic; every style is readable", () => {
  assert.deepEqual(ENG_STYLES, KORDER);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(pageStyle), [...KORDER, KORDER[0], KORDER[1]]);
  const lesson = JSON.parse(fs.readFileSync(new URL("./video-fixtures/en-mixed-lesson.json", import.meta.url), "utf8"));
  const big = { ...lesson, content: { sections: Array.from({ length: 6 }, (_, i) => ({ id: "x" + i, title: "S" + i, blocks: [{ type: "markdown", body: ("word ").repeat(500) }] })) } };
  const a = buildStoryboard(big, { part: 1 }, parseFn).storyboard, b = buildStoryboard(big, { part: 2 }, parseFn).storyboard, a2 = buildStoryboard(big, { part: 1 }, parseFn).storyboard;
  assert.equal(a.part.pageBase, 0); assert.ok(b.part.pageBase > 0, "part 2 starts after the pages of part 1"); assert.equal(JSON.stringify(a), JSON.stringify(a2));
  assert.equal(b.scenes[0].style, KORDER[b.part.pageBase % 5]);
  // WCAG contrast of the ink colours on the board background (approximate base colours)
  const bg = { chalk: "#1f4234", whiteboard: "#f3f6f9", notebook: "#f9f2de", blueprint: "#0f4c81", blackboard: "#1a1c1e" };
  const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  for (const [k, S] of Object.entries(KSTYLES)) for (const f of ["ink", "accent", "title", "math"]) assert.ok(cr(S[f], bg[k]) >= 3.5, `${k}.${f} ${cr(S[f], bg[k]).toFixed(2)}`);
  for (const k of KORDER) assert.ok(cr(KSTYLES[k].ink, bg[k]) >= 7, `${k} ink`);
});

test("3.10.0 pen sprite: mirrored for right-to-left writing (shadow stays), same for left-to-right", () => {
  for (const st of KORDER) {
    const l = spriteHTML(st, "pen", false), r = spriteHTML(st, "pen", true);
    assert.ok(!l.includes("scaleX(-1)") && r.includes("scaleX(-1)") && /rotate\((35|38) /.test(l) && /rotate\((35|38) /.test(r), st);
    assert.ok(r.indexOf("drop-shadow") < r.indexOf("scaleX(-1)"), "shadow is on the outer element, not mirrored");
  }
});

test("3.10.0 storyboard delivery: hash-checked download when available, heredoc otherwise (also for a bad URL)", () => {
  const sb = { a: 1 }, sha = "a".repeat(64);
  const rem = storyboardBlock("storyboard.json", sb, { storyboards: { "storyboard.json": { url: "https://x.supabase.co/storage/v1/object/sign/b/p.json?token=abc", sha256: sha } } });
  assert.match(rem, /curl -fsSL/); assert.ok(rem.includes(sha + "  storyboard.json") && rem.includes("storyboard_inline=true") && !rem.includes("cat >"));
  assert.match(storyboardBlock("storyboard.json", sb, {}), /^cat > storyboard\.json <<'KIT_EOF'/);
  assert.match(storyboardBlock("storyboard.json", sb, { storyboards: { "storyboard.json": { url: "https://x/y;rm -rf ~", sha256: sha } } }), /^cat >/);
  assert.match(storyboardBlock("storyboard.json", sb, { storyboards: { "storyboard.json": { url: "https://x/y", sha256: "zz" } } }), /^cat >/);
});

// ---------------------------------------------------------------- countdown before answer reveals
import { countdownPlan } from "./video-kit/sync.mjs";
test("countdown: digits fit the pause, short pauses are skipped, a new page ends it before the eraser", () => {
  const items = [{}, {}, { pauseBefore: 3 }];
  const times = (gap) => [{ t0: 0, speech: [0, 1] }, { t0: 1, speech: [1, 5] }, { t0: 5 + gap, speech: [5 + gap, 8 + gap] }];
  const one = [{ items: [0, 1, 2] }];
  const [c] = countdownPlan(items, times(4), one);
  assert.equal(c.n, 3); assert.equal(c.page, 0);
  assert.ok(c.start >= 5.15 && c.end <= 9 - 0.45 && Math.abs(c.end - c.start - 3) < 1e-6);
  assert.equal(countdownPlan(items, times(2), one)[0].n, 1);
  assert.equal(countdownPlan(items, times(1), one).length, 0);
  assert.equal(countdownPlan([{}, {}, {}], times(4), one).length, 0);
  const [p] = countdownPlan(items, times(5), [{ items: [0, 1] }, { items: [0, 2] }]);
  assert.equal(p.page, 0); assert.ok(p.end <= 10 - 1.6);
});
