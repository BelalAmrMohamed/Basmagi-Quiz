// node --experimental-strip-types --test tests/video-youtube.test.js
// YouTube-ready mode of create_lesson_video: youtube.mjs (captions, chapters, description, title), brand.mjs (pure HTML), the storyboard `youtube` block,
// and the external.py check of words.json / .srt (Python; skipped when numpy / soundfile are missing).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import katex from "katex";
import { spawnSync } from "node:child_process";
import { srtTime, chapterTime, stripMarkup, partWords, groupCues, buildSrt, buildChapters, buildDescription, buildYoutube, baseSceneId, sceneTitle } from "../scripts/video-kit/youtube.mjs";
import { brandHTML, splitTitle, W, H, ANIM_FRAMES } from "../scripts/video-kit/brand.mjs";
import { buildStoryboard, cleanYoutube, cleanHandle, youtubeSteps, INTRO_SECONDS } from "../supabase/functions/mcp/video-engine.ts";

const KIT = path.resolve(import.meta.dirname, "../scripts/video-kit");
const words = (n, t0 = 0, step = 0.3, dur = 0.25) => Array.from({ length: n }, (_, k) => [t0 + k * step, t0 + k * step + dur]);
const txt = (n, p = "w") => Array.from({ length: n }, (_, k) => `${p}${k + 1}`).join(" ");
/** a timeline scene with ONE item (t0 = 1.0, which must NOT be added to the word times) holding one run of n words starting at `at` seconds into the scene */
const scene = (id, start, n, at = 1.2) => ({ id, start, audio: at + n * 0.3 + 0.5, clip: at + n * 0.3 + 1.1, items: [{ t0: 1.0, dur: n * 0.3, runs: [{ text: txt(n, id), ls: at, le: at + n * 0.3, p: [], w: words(n, at) }] }] });
const sbScene = (id, title) => ({ id, items: [{ k: "title", md: title }, { k: "text", md: "body" }] });

test("formats: SRT and chapter timestamps", () => {
  assert.equal(srtTime(3723.456), "01:02:03,456");
  assert.equal(srtTime(0), "00:00:00,000");
  assert.equal(chapterTime(0), "0:00");
  assert.equal(chapterTime(65.9), "1:05");
  assert.equal(chapterTime(3725), "1:02:05");
});

test("stripMarkup: markdown and LaTeX are removed from titles", () => {
  assert.equal(stripMarkup("## **المصفوفات** و `الكود`"), "المصفوفات و الكود");
  assert.equal(stripMarkup("Inverse $A^{-1}$ of \\frac{a}{b}"), "Inverse A^-1 of a/b");
  assert.equal(stripMarkup("[رابط](https://x.y) _نص_"), "رابط نص");
});

test("partWords: part time = scene.start + w (the item's t0 is NOT added again)", () => {
  const tl = { scenes: [scene("intro", 0, 3), scene("s1", 20, 2)] };
  const w = partWords(tl);
  assert.equal(w.length, 5);
  assert.deepEqual([w[0].t, w[0].s, w[0].e], ["intro1", 1.2, 1.45]);
  assert.equal(w[3].s, 21.2);                         // s1: start 20 + w 1.2, not + t0 1.0
  assert.equal(w[4].s, 21.5);
});

test("partWords: word count != timings -> spread evenly over ls..le; scenes without `start` lie end to end", () => {
  const a = scene("intro", undefined, 2); delete a.start;
  const b = { id: "s1", audio: 10, items: [{ runs: [{ text: "a b c d", ls: 2, le: 6 }] }] };   // no w at all
  const c = { id: "s2", audio: 5, items: [{ runs: [{ text: "x y z", ls: 1, le: 4, w: [[1, 2]] }] }] }; // 1 timing for 3 words
  const w = partWords({ scenes: [a, b, c] });
  const intro = a.audio;
  assert.equal(w[2].s, intro + 2);                     // b starts after a: acc = a.audio
  assert.deepEqual(w.slice(2, 6).map((x) => x.s), [intro + 2, intro + 3, intro + 4, intro + 5]);
  const cs = intro + b.audio;
  assert.deepEqual(w.slice(6).map((x) => [x.t, x.s, x.e]), [["x", cs + 1, cs + 2], ["y", cs + 2, cs + 3], ["z", cs + 3, cs + 4]]);
});

test("global time = intro seconds + earlier part durations + part time", () => {
  const y = { title: "T", courseName: "C", shortUrl: "h/lesson/t" };
  const p1 = { storyboard: { scenes: [sbScene("intro", "T")] }, timeline: { scenes: [scene("intro", 0, 3)] }, duration: 100 };
  const p2 = { storyboard: { scenes: [sbScene("s2", "Two")] }, timeline: { scenes: [scene("s2", 4, 3)] }, duration: 50 };
  const r = buildYoutube({ parts: [p1, p2], y, introSeconds: 2.5, outroSeconds: 5 });
  assert.equal(r.cues[0].s, 2.5 + 1.2);                              // part 1, first word
  const c2 = r.cues.find((c) => c.text.startsWith("s21"));
  assert.equal(c2.s, 2.5 + 100 + 4 + 1.2);                           // part 2: + intro + part 1 duration + scene.start + w
  assert.equal(r.total, 2.5 + 150 + 5);
  assert.match(r.srt, /00:01:47,700 --> /);                          // 107.7 s
});

test("SRT grouping: 9 words, 4.5 s and a gap over 0.6 s end a cue", () => {
  const mk = (n, step, gapAt = -1, gap = 0) => Array.from({ length: n }, (_, k) => ({ t: `w${k}`, s: k * step + (gapAt >= 0 && k >= gapAt ? gap : 0), e: k * step + 0.2 + (gapAt >= 0 && k >= gapAt ? gap : 0) }));
  const by9 = groupCues(mk(20, 0.25));
  assert.deepEqual(by9.map((c) => c.text.split(" ").length), [9, 9, 2]);
  const by45 = groupCues(mk(8, 0.7));                                   // 8 words span 4.9 s > 4.5 s -> cut before the word that would pass 4.5 s
  assert.ok(by45.length === 2 && by45.every((c) => c.e - c.s <= 4.5), JSON.stringify(by45));
  const byGap = groupCues(mk(6, 0.25, 3, 0.7));                         // 0.7 s of silence after word 3
  assert.deepEqual(byGap.map((c) => c.text), ["w0 w1 w2", "w3 w4 w5"]);
  const noGap = groupCues(mk(6, 0.25, 3, 0.3));                         // 0.3 s is not a gap
  assert.equal(noGap.length, 1);
  const srt = buildSrt(by9);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:02,200\nw0 w1 w2 w3 w4 w5 w6 w7 w8\n\n2\n/);
  assert.ok(srt.endsWith("\n"));
});

test("cues never overlap and never go backwards", () => {
  const cues = groupCues([{ t: "a", s: 0, e: 1.2 }, { t: "b", s: 1.0, e: 1.3 }, { t: "c", s: 5, e: 5.2 }]);
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].s >= cues[i - 1].e, "cue " + i);
});

test("chapters: continuation scenes merge, first chapter is 0:00", () => {
  assert.equal(baseSceneId("s3b"), "s3"); assert.equal(baseSceneId("intro"), "intro"); assert.equal(baseSceneId("s12"), "s12");
  const scenes = [{ id: "intro", t: 2.5, title: "Lesson" }, { id: "s1", t: 30, title: "One" }, { id: "s1b", t: 60, title: "One" }, { id: "s2", t: 90, title: "Two" }, { id: "s4", t: 130, title: "Four" }];
  const r = buildChapters(scenes, 200);
  assert.equal(r.omitted, false);
  assert.deepEqual(r.chapters, [{ t: 0, title: "Lesson" }, { t: 30, title: "One" }, { t: 90, title: "Two" }, { t: 130, title: "Four" }]);   // s1b is a continuation of s1
});

test("chapters: a chapter under 10 s disappears into the previous one; a short first chapter absorbs the next", () => {
  const a = buildChapters([{ id: "intro", t: 0, title: "A" }, { id: "s1", t: 40, title: "B" }, { id: "s2", t: 45, title: "C" }, { id: "s3", t: 100, title: "D" }, { id: "s4", t: 150, title: "E" }], 200);
  assert.deepEqual(a.chapters.map((c) => c.title), ["A", "C", "D", "E"]);          // B lasts 5 s (40 -> 45) -> merged into A
  const b = buildChapters([{ id: "intro", t: 2.5, title: "A" }, { id: "s1", t: 7, title: "B" }, { id: "s2", t: 60, title: "C" }, { id: "s3", t: 120, title: "D" }], 200);
  assert.deepEqual(b.chapters.map((c) => [c.t, c.title]), [[0, "A"], [60, "C"], [120, "D"]]);   // A would last 7 s: it keeps 0:00 and swallows B
  const last = buildChapters([{ id: "intro", t: 0, title: "A" }, { id: "s1", t: 50, title: "B" }, { id: "s2", t: 100, title: "C" }, { id: "s3", t: 195, title: "D" }], 200);
  assert.deepEqual(last.chapters.map((c) => c.title), ["A", "B", "C"]);            // the last chapter (5 s) merges into the previous one
});

test("chapters: fewer than 3 are omitted (and the description says nothing about them)", () => {
  const r = buildChapters([{ id: "intro", t: 0, title: "A" }, { id: "s1", t: 60, title: "B" }], 120);
  assert.equal(r.omitted, true); assert.deepEqual(r.chapters, []);
  const y = { title: "درس", courseName: "مادة", shortUrl: "h/lesson/x", creatorHandle: null };
  const p = { storyboard: { scenes: [sbScene("intro", "درس"), sbScene("s1", "B")] }, timeline: { scenes: [scene("intro", 0, 3), scene("s1", 60, 3)] }, duration: 120 };
  const out = buildYoutube({ parts: [p], y, introSeconds: 2.5, outroSeconds: 5 });
  assert.equal(out.chaptersOmitted, true);
  assert.ok(out.warnings.some((w) => /chapters omitted/.test(w)));
  assert.ok(!out.description.includes("الفصول"));
});

test("chapter titles come from the scene's first title item with markdown / LaTeX stripped; first chapter at 0:00", () => {
  assert.equal(sceneTitle({ items: [{ k: "text", md: "x" }, { k: "title", md: "**مقدمة** $x^2$" }] }), "مقدمة x^2");
  const mkp = (ids) => ({ storyboard: { scenes: ids.map(([id, t]) => sbScene(id, t)) }, timeline: { scenes: ids.map(([id], k) => scene(id, k * 40, 3)) }, duration: ids.length * 40 + 5 });
  const r = buildYoutube({ parts: [mkp([["intro", "## **Intro**"], ["s1", "الجزء $a$"], ["s1b", "الجزء $a$"], ["s2", "ثانيا"]])], y: { title: "T", courseName: "C", shortUrl: "h/lesson/t" }, introSeconds: 2.5 });
  assert.deepEqual(r.chapters.map((c) => [c.t, c.title]), [[0, "Intro"], [42.5, "الجزء a"], [122.5, "ثانيا"]]);
  assert.match(r.description, /أجزاء الفيديو:\n\* 0:00 Intro\n\* 0:42 الجزء a\n\* 2:02 ثانيا/);
});

test("continuation across a part boundary is merged too", () => {
  const p1 = { storyboard: { scenes: [sbScene("intro", "A"), sbScene("s1", "B"), sbScene("s2", "C")] }, timeline: { scenes: [scene("intro", 0, 3), scene("s1", 30, 3), scene("s2", 60, 3)] }, duration: 100 };
  const p2 = { storyboard: { scenes: [sbScene("s2b", "C"), sbScene("s3", "D")] }, timeline: { scenes: [scene("s2b", 0, 3), scene("s3", 40, 3)] }, duration: 90 };
  const r = buildYoutube({ parts: [p1, p2], y: { title: "T", courseName: "C", shortUrl: "h" } });
  assert.deepEqual(r.chapters.map((c) => c.title), ["A", "B", "C", "D"]);
});

test("missing timeline_<i>.json: a warning, no captions or chapters for that range, everything else continues", () => {
  const p1 = { storyboard: { scenes: [sbScene("intro", "A"), sbScene("s1", "B")] }, timeline: { scenes: [scene("intro", 0, 3), scene("s1", 30, 3)] }, duration: 100 };
  const p2 = { storyboard: null, timeline: null, duration: 80 };
  const p3 = { storyboard: { scenes: [sbScene("s9", "Z")] }, timeline: { scenes: [scene("s9", 5, 3)] }, duration: 60 };
  const r = buildYoutube({ parts: [p1, p2, p3], y: { title: "T", courseName: "C", shortUrl: "h" }, introSeconds: 2.5 });
  assert.ok(r.warnings.some((w) => /part 2: timeline_2\.json is missing/.test(w) && /1:42/.test(w)));
  const last = r.cues[r.cues.length - 1];
  assert.equal(last.s, 2.5 + 180 + 5 + 1.2);                              // part 3 still sits after part 2's 80 s
  assert.ok(!r.cues.some((c) => c.s > 102.5 && c.s < 182.5));
});

test("description: lesson title, lesson link, creator link, chapter list - nothing else", () => {
  const y = { title: "Decision Trees in Brief (Machine Learning, Section 5)", courseName: "ML", shortUrl: "basmagi-quiz.vercel.app/lesson/26854b95", creatorHandle: "@belalamrofficial" };
  const ch = [{ t: 0, title: "Decision Trees in Brief (Machine Learning, Section 5)" }, { t: 16, title: "The idea" }, { t: 3700, title: "Summary" }];
  const d = buildDescription(y, "en", ch);
  assert.equal(d, "Decision Trees in Brief (Machine Learning, Section 5)\n\nLesson: https://basmagi-quiz.vercel.app/lesson/26854b95\nمنشئ الدرس: https://basmagi-quiz.vercel.app/@belalamrofficial\n\nأجزاء الفيديو:\n* 0:00 Decision Trees in Brief (Machine Learning, Section 5)\n* 0:16 The idea\n* 1:01:40 Summary\n");
  assert.ok(buildDescription({ ...y, title: "المصفوفات" }, "ar", []).includes("رابط الدرس: https://basmagi-quiz.vercel.app/lesson/26854b95"));
  const no = buildDescription({ ...y, creatorHandle: null }, "en", []);
  assert.ok(!no.includes("منشئ الدرس") && !no.includes("أجزاء الفيديو") && !no.includes("#") && !/youtube\.com|youtu\.be/i.test(no));
});

test("no title.txt: buildYoutube returns no title and the module has no buildTitle", async () => {
  const mod = await import("../scripts/video-kit/youtube.mjs");
  assert.equal(mod.buildTitle, undefined);
  assert.equal(buildYoutube({ parts: [], y: { title: "T", shortUrl: "h" } }).title, undefined);
});

test("brand HTML: RTL, escapes, handle/course optional, outro keeps its lower 40% empty, thumbnail keeps the whole title", () => {
  const y = { title: "عنوان <b>x</b> & \"q\"", courseName: "مادة", creatorHandle: "ahmed", shortUrl: "basmagi-quiz.vercel.app/lesson/a", questionCount: 12, estimatedMinutes: 9 };
  const intro = brandHTML("intro", y, "@font-face{}");
  assert.match(intro, /dir="rtl"/); assert.match(intro, /@ahmed/); assert.match(intro, /12 سؤال/); assert.match(intro, /9 دقيقة/); assert.match(intro, /منصة امتحانات بصمجي/);
  assert.ok(!intro.includes("<b>x</b>") && intro.includes("&lt;b&gt;x&lt;/b&gt;"));
  assert.ok(/#D1A258/i.test(intro) && /#1F2A44/i.test(intro));
  const bare = brandHTML("intro", { title: "T" }, "");
  assert.ok(!bare.includes("@") && !bare.includes("سؤال") && !bare.includes("chip\""));
  const outro = brandHTML("outro", y, "");
  assert.ok(outro.includes("basmagi-quiz.vercel.app/lesson/a") && /height:\d+px/.test(outro));
  const h = Number(outro.match(/id="c" style="top:(\d+)px;gap:\d+px;height:(\d+)px/).slice(1).reduce((a, b) => +a + +b));
  assert.ok(h <= H * 0.6 + 1, "outro content ends at " + h);
  assert.deepEqual(splitTitle("Decision Trees in Brief (Machine Learning, Section 5)"), { main: "Decision Trees in Brief", sub: "Machine Learning, Section 5" });
  assert.deepEqual(splitTitle("**Matrix** $A^2$"), { main: "Matrix A^2", sub: "" });
  assert.deepEqual(splitTitle("المصفوفات: الضرب والمحدد"), { main: "المصفوفات", sub: "الضرب والمحدد" });
  const thumb = brandHTML("thumb", { ...y, title: "واحد اثنان ثلاثة اربعة خمسة ستة سبعة" }, "");
  assert.ok(thumb.includes("واحد اثنان ثلاثة اربعة خمسة ستة سبعة") && !thumb.includes("…") && /dir="rtl"/.test(thumb));
  const en = brandHTML("thumb", { ...y, title: "Decision Trees in Brief (Machine Learning, Section 5)", courseName: "منصة امتحانات بصمجي" }, "");
  assert.ok(en.includes("Decision Trees in Brief") && en.includes("Machine Learning, Section 5") && /class="th-main fit" dir="ltr"/.test(en));
  assert.equal((en.match(/منصة امتحانات بصمجي/g) || []).length, 1, "the platform name appears once on the thumbnail");
  assert.equal(W, 1280); assert.equal(H, 720); assert.equal(ANIM_FRAMES, 9);
});

test("server: cleanYoutube / cleanHandle", () => {
  assert.deepEqual([cleanYoutube({}).enabled, cleanYoutube({}).intro, cleanYoutube({}).outro, cleanYoutube({}).outroSeconds], [false, false, false, 5]);
  const y = cleanYoutube({ youtube: true });
  assert.deepEqual([y.enabled, y.intro, y.outro], [true, true, true]);
  const o = cleanYoutube({ youtube: true, outro: false, outro_seconds: 1 });
  assert.deepEqual([o.intro, o.outro, o.outroSeconds], [true, false, 2]);              // min 2
  const only = cleanYoutube({ intro: true });
  assert.deepEqual([only.enabled, only.intro, only.outro], [false, true, false]);
  assert.equal(cleanYoutube({ youtube: true, outro_seconds: 7.5 }).outroSeconds, 7.5);
  assert.equal(cleanYoutube({ youtube: "yes" }).enabled, false);                      // only a real boolean enables it
  assert.equal(cleanHandle("@ahmed_1"), "ahmed_1"); assert.equal(cleanHandle(null), null); assert.equal(cleanHandle(""), null); assert.equal(cleanHandle("a b<script>"), null);
  assert.equal(cleanYoutube({ youtube: true }, { creatorHandle: "@x", questionCount: 7.9 }).questionCount, 7);
});

const lessonRow = { id: "76c7857c-0000-0000-0000-000000000000", slug: "simplex", title: "طريقة السمبلكس", password_protected: false, content: { sections: [{ id: "s1", title: "مقدمة", blocks: [{ type: "markdown", body: "نص تجريبي طويل قليلا للدرس " + "كلمة ".repeat(80) }] }] } };
test("storyboard: `youtube` block only when asked; short url, counts and minutes", () => {
  const parse = katex.__parse;
  assert.equal(buildStoryboard(lessonRow, {}, parse).storyboard.youtube, undefined);
  const sb = buildStoryboard(lessonRow, { courseName: "بحوث", url: "https://basmagi-quiz.vercel.app/lesson/simplex", youtube: { enabled: true, intro: true, outro: true, outroSeconds: 6, creatorHandle: "ahmed", questionCount: 5 } }, parse).storyboard;
  assert.deepEqual(Object.keys(sb.youtube).sort(), ["courseName", "creatorHandle", "enabled", "estimatedMinutes", "intro", "introSeconds", "outro", "outroSeconds", "questionCount", "shortUrl", "title"]);
  assert.equal(sb.youtube.shortUrl, "basmagi-quiz.vercel.app/lesson/simplex");
  assert.deepEqual([sb.youtube.introSeconds, sb.youtube.outroSeconds, sb.youtube.creatorHandle, sb.youtube.questionCount, sb.youtube.courseName], [INTRO_SECONDS, 6, "ahmed", 5, "بحوث"]);
  assert.ok(sb.youtube.estimatedMinutes >= 1);
  const noSlug = buildStoryboard({ ...lessonRow, slug: null }, { youtube: { enabled: true, intro: true, outro: true } }, parse).storyboard;
  assert.equal(noSlug.youtube.shortUrl, "basmagi-quiz.vercel.app/lesson/" + lessonRow.id);
  assert.equal(noSlug.youtube.creatorHandle, null);                                      // no credit
  const introOnly = buildStoryboard(lessonRow, { youtube: { enabled: false, intro: true, outro: false } }, parse).storyboard;
  assert.deepEqual([introOnly.youtube.enabled, introOnly.youtube.intro, introOnly.youtube.outro], [false, true, false]);
});

test("install text: YouTube steps appear after the last part only, with the files to hand over", () => {
  const sb = { part: { i: 2, n: 2 }, youtube: { enabled: true, intro: true, outro: true, introSeconds: 2.5, outroSeconds: 5 } };
  assert.deepEqual(youtubeSteps({ part: { i: 1, n: 2 }, youtube: sb.youtube }, 2, 1), []);
  assert.deepEqual(youtubeSteps({ part: { i: 1, n: 1 } }, 1, 1), []);
  const t = youtubeSteps(sb, 2, 2).join("\n");
  for (const f of ["brand.mjs", "concat.sh lesson_full.mp4 2", "youtube.mjs", "lesson_full.mp4", "thumbnail.png", "lesson_full.srt", "description.txt"]) assert.ok(t.includes(f), f);
  assert.ok(!youtubeSteps({ ...sb, youtube: { ...sb.youtube, enabled: false } }, 2, 2).join("\n").includes("youtube.mjs"));
});

test("kit: brand.mjs / youtube.mjs are registered; concat.sh, run.sh and run_all.sh know the YouTube files", () => {
  const b = fs.readFileSync(path.resolve(KIT, "../build-video-kit.mjs"), "utf8");
  assert.ok(b.includes('"brand.mjs"') && b.includes('"youtube.mjs"'));
  const c = fs.readFileSync(path.join(KIT, "concat.sh"), "utf8");
  assert.ok(c.includes("intro.mp4") && c.includes("outro.mp4") && c.includes("ffprobe") && c.includes("-c copy"));
  const r = fs.readFileSync(path.join(KIT, "run.sh"), "utf8");
  assert.ok(r.includes("storyboard_$I.json") && r.includes("timeline_$I.json"));
});

// ---------------------------------------------------------------- external.py validation
const haveNumpy = spawnSync("python3", ["-c", "import numpy, soundfile"]).status === 0;
const pyExt = (code) => spawnSync("python3", ["-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(KIT)})\nfrom external import validate_timings\n` + code], { encoding: "utf8" });
const tws = (n, step = 0.3, t0 = 0.4) => JSON.stringify(Array.from({ length: n }, (_, k) => [t0 + k * step, t0 + k * step + step * 0.8, "w"]));
const check = (n, script, dur, extra = "") => { const r = pyExt(`import json\ntw=${n.startsWith("[") ? "json.loads(" + JSON.stringify(n) + ")" : "json.loads('" + tws(+n) + "')"}\n${extra}\nprint(validate_timings([tuple(x) for x in tw], ${script}, ${dur}, 3, "part3.json"))`); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
test("external.py validate_timings: a good file passes", { skip: !haveNumpy }, () => {
  assert.equal(check("100", 100, 30.3), "None");                                    // 100 words * 0.3 s, last end 0.4 + 99*.3 + .24 = 30.34
  assert.equal(check("100", 102, 30.3), "None");                                    // 2% off is fine
});
test("external.py validate_timings: each failure is ONE line with mm:ss and what to do", { skip: !haveNumpy }, () => {
  const fix = /regenerate the timings for part3 or delete part3\.json\/\.srt to render without them$/;
  const cnt = check("100", 110, 30.3);
  assert.match(cnt, /part3\.json: 100 words but the script of part 3 has 110.* at 00:30: /); assert.match(cnt, fix); assert.ok(!cnt.includes("\n"));
  const first = check("100", 100, 33, "tw=[(a+2.0,b+2.0,c) for a,b,c in tw]");
  assert.match(first, /first word starts at 2\.4 s.* at 00:02: /); assert.match(first, fix);
  const last = check("100", 100, 40);
  assert.match(last, /the last word ends at 30\.3 s but the audio is 40\.0 s.* at 00:30: /);
  const back = check("100", 100, 30.3, "tw[50]=(1.0,1.2,'w')");
  assert.match(back, /go backwards \(.*\) at 00:01: /);
  const burst = check("100", 100, 30.3, "tw=tw[:40]+[(12.4+k*0.05,12.4+k*0.05+0.04,'w') for k in range(6)]+tw[46:]");
  assert.match(burst, /4\+ words are squeezed into 0\.3 s \(broken alignment\) at 00:12: /); assert.match(burst, fix);
  assert.match(check("[]", 100, 30, "tw=[]"), /no words/);
});
test("external.py: a bad whole-part timings file stops the voice-over with that one line (never switches to the offline voice)", { skip: !haveNumpy }, () => {
  const src = fs.readFileSync(path.join(KIT, "external.py"), "utf8");
  assert.ok(/msg = validate_timings\(tw, sum\(s\["words"\] for s in todo\), dur, self\.part, tn\)\s+if msg: raise ExtError\(msg\)/.test(src));
  assert.ok(!/EXT_ALLOW_MISSING[^\n]*validate_timings/.test(src));
});
