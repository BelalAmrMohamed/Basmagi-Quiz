// YouTube-ready extras for a rendered lesson: captions (lesson_full.srt), chapters + description (description.txt) and title.txt.
//   node youtube.mjs [dir]     (default: the current folder = ~/lessonvideo)
// Reads storyboard_<i>.json + timeline_<i>.json (copied by run.sh after every finished part) and the durations of lesson_part_<i>.mp4 (+ intro.mp4 when it exists).
// The functions below are pure (no files, no ffprobe) so they are unit-tested from tests/video-youtube.test.js; the CLI at the bottom only reads and writes files.
//
// Time model: global time = intro seconds + durations of the earlier parts + part-relative time, and part-relative time = scene.start + w
// (a word's [start, end] is relative to the START OF ITS SCENE; the item's t0 is already inside it and must not be added again).
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const CUE_MAX_WORDS = 9, CUE_MAX_SECONDS = 4.5, CUE_MAX_GAP = 0.6;
export const CHAPTER_MIN_SECONDS = 10, CHAPTER_MIN_COUNT = 3, TITLE_MAX = 70, BRAND_SUFFIX = " — بصمجي", PLATFORM = "منصة امتحانات بصمجي";

// ---------------------------------------------------------------- formatting
const r3 = (x) => Math.round(x * 1000) / 1000;
/** 3723.456 -> "01:02:03,456" (SRT). */
export function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, f = ms % 1000;
  const p = (n, k = 2) => String(n).padStart(k, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(f, 3)}`;
}
/** 65 -> "1:05", 3725 -> "1:02:05" (YouTube chapter timestamps; seconds are floored). */
export function chapterTime(sec) {
  const t = Math.max(0, Math.floor(sec + 1e-6));
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/** Markdown / LaTeX / HTML stripped from a title: "## **Matrix** $A^{-1}$" -> "Matrix A^-1". */
export function stripMarkup(t) {
  let s = String(t ?? "");
  s = s.replace(/\$\$([\s\S]*?)\$\$/g, " $1 ").replace(/\$([^$\n]+)\$/g, " $1 ");
  s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf)\s*\{([^{}]*)\}/g, "$1");
  s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2").replace(/\\sqrt\s*\{([^{}]*)\}/g, "sqrt($1)");
  s = s.replace(/\\(?:left|right|,|;|!|quad|qquad|cdot|times)\b\s?/g, " ").replace(/\\[a-zA-Z]+/g, " ").replace(/[{}]/g, "");
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/<[^>\n]*>/g, " ").replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "");
  s = s.replace(/(\*\*|__|\*|_|`|~~)/g, "");
  return s.replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- captions
/** One part's timeline -> words [{t, s, e}] in PART time (scene.start + w). When a run's word count differs from its timings, the words are spread evenly over ls..le. */
export function partWords(timeline) {
  const out = []; let acc = 0;
  for (const sc of timeline?.scenes || []) {
    const start = Number.isFinite(sc.start) ? sc.start : acc;     // continuous (external whole-part) timelines carry `start`; otherwise scenes are laid end to end
    acc += Number(sc.audio) || 0;
    for (const it of sc.items || []) {
      for (const run of it?.runs || []) {
        const words = String(run.text ?? "").split(/\s+/).filter(Boolean);
        if (!words.length) continue;
        const w = Array.isArray(run.w) ? run.w : null;
        if (w && w.length === words.length && w.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
          words.forEach((t, k) => out.push({ t, s: r3(start + w[k][0]), e: r3(start + w[k][1]) }));
        } else if (Number.isFinite(run.ls) && Number.isFinite(run.le) && run.le > run.ls) {
          const d = (run.le - run.ls) / words.length;
          words.forEach((t, k) => out.push({ t, s: r3(start + run.ls + d * k), e: r3(start + run.ls + d * (k + 1)) }));
        }
      }
    }
  }
  return out.sort((a, b) => a.s - b.s);
}

/** Words -> cues. A cue ends at CUE_MAX_WORDS words, when it would last more than CUE_MAX_SECONDS, or before a gap longer than CUE_MAX_GAP. */
export function groupCues(words, o = {}) {
  const maxW = o.maxWords ?? CUE_MAX_WORDS, maxS = o.maxSeconds ?? CUE_MAX_SECONDS, gap = o.maxGap ?? CUE_MAX_GAP;
  const cues = []; let cur = null;
  for (const w of words) {
    if (cur && (cur.words.length >= maxW || w.s - cur.e > gap || w.e - cur.s > maxS)) { cues.push(cur); cur = null; }
    if (!cur) cur = { s: w.s, e: w.e, words: [] };
    cur.words.push(w.t); cur.e = Math.max(cur.e, w.e);
  }
  if (cur) cues.push(cur);
  // a cue never overlaps the next one
  for (let i = 0; i < cues.length - 1; i++) if (cues[i].e > cues[i + 1].s) cues[i].e = Math.max(cues[i].s + 0.05, cues[i + 1].s - 0.01);
  return cues.map((c) => ({ s: r3(c.s), e: r3(c.e), text: c.words.join(" ") }));
}
export function buildSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.s)} --> ${srtTime(c.e)}\n${c.text}\n`).join("\n");
}

// ---------------------------------------------------------------- chapters
/** "s3b" -> "s3" (a trailing letter marks a continuation of the same section); "intro" stays. */
export const baseSceneId = (id) => String(id || "").replace(/^(s\d+)[a-z]$/, "$1");
/** A scene's chapter title: its first title item, markup stripped (falls back to the first spoken text). */
export function sceneTitle(sbScene) {
  const items = sbScene?.items || [];
  const t = items.find((it) => it?.k === "title") || items[0];
  return stripMarkup(t?.md ?? t?.say?.map((r) => r.text).join(" ") ?? "");
}
/**
 * scenes: [{id, t (GLOBAL start seconds), title}] in order, total = GLOBAL end of the video.
 * Continuation scenes (s3b after s3, also across a part boundary) are merged; the first chapter starts at 0:00; chapters shorter than 10 s are merged into the previous one
 * (a short FIRST chapter swallows the next one instead). Fewer than 3 chapters -> {chapters: [], omitted: true}.
 */
export function buildChapters(scenes, total, o = {}) {
  const minLen = o.minSeconds ?? CHAPTER_MIN_SECONDS, minCount = o.minCount ?? CHAPTER_MIN_COUNT;
  let ch = [];
  for (const s of scenes) {
    const prev = ch[ch.length - 1];
    if (prev && baseSceneId(prev.id) === baseSceneId(s.id) && /^s\d+$/.test(baseSceneId(s.id))) continue;   // continuation of the same section
    if (!s.title) { if (prev) continue; }                                                                    // untitled scene: part of the previous chapter
    ch.push({ id: s.id, t: s.t, title: s.title || "" });
  }
  if (!ch.length) return { chapters: [], omitted: true };
  ch[0].t = 0;
  for (let i = 1; i < ch.length;) {                           // merge short chapters into the previous one (never leaves a gap: the previous simply lasts longer)
    const end = i + 1 < ch.length ? ch[i + 1].t : total;
    if (end - ch[i].t < minLen) ch.splice(i, 1); else i++;
  }
  if (ch.length > 1 && (ch[1].t - ch[0].t) < minLen) ch.splice(1, 1);   // the first chapter is too short and cannot merge backwards: it absorbs the next one
  const out = ch.map((c) => ({ t: c.t, title: c.title || "—" }));
  if (out.length < minCount) return { chapters: [], omitted: true };
  return { chapters: out, omitted: false };
}
export const chapterLines = (chapters) => chapters.map((c) => `${chapterTime(c.t)} ${c.title}`);

// ---------------------------------------------------------------- title / description
/** "{lesson} | {course} — بصمجي", at most 70 characters: the lesson title is shortened with an ellipsis first, the course name dropped last. */
export function buildTitle(lesson, course, max = TITLE_MAX) {
  const l = stripMarkup(lesson), c = stripMarkup(course);
  const fit = (t, withCourse) => {
    const tail = (withCourse && c ? ` | ${c}` : "") + BRAND_SUFFIX;
    if ([...t].length + [...tail].length <= max) return t + tail;
    return null;
  };
  let r = fit(l, true); if (r) return r;
  const tail = (c ? ` | ${c}` : "") + BRAND_SUFFIX, room = max - [...tail].length;
  if (room >= 20) return [...l].slice(0, room - 1).join("").trimEnd() + "…" + tail;
  const tail2 = BRAND_SUFFIX, room2 = max - [...tail2].length;
  return [...l].length <= room2 ? l + tail2 : [...l].slice(0, room2 - 1).join("").trimEnd() + "…" + tail2;
}
const hashtag = (t) => "#" + stripMarkup(t).replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "");
/** description.txt. y = storyboard.youtube, lang = "ar" | "en", chapters = buildChapters(...).chapters ([] = omitted). No channel links. */
export function buildDescription(y, lang, chapters) {
  const lesson = stripMarkup(y.title), course = stripMarkup(y.courseName);
  const link = `https://${String(y.shortUrl || "").replace(/^https?:\/\//, "")}`;
  const lines = [course ? `${lesson} | ${course}` : lesson, ""];
  lines.push(lang === "en"
    ? `A clear step-by-step explanation of "${lesson}"${course ? ` for ${course}` : ""} on ${PLATFORM}.`
    : `شرح مبسّط لدرس «${lesson}»${course ? ` في مادة ${course}` : ""} على ${PLATFORM}.`);
  lines.push("", lang === "en" ? `Lesson: ${link}` : `رابط الدرس: ${link}`);
  if (y.creatorHandle) lines.push(`شرح: @${String(y.creatorHandle).replace(/^@+/, "")}`);
  if (chapters?.length) lines.push("", "الفصول:", ...chapterLines(chapters));
  const tags = ["#بصمجي", course ? hashtag(course) : ""].filter((t) => t && t.length > 1);
  lines.push("", [...new Set(tags)].slice(0, 3).join(" "));
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- everything (pure)
/**
 * parts: [{storyboard, timeline|null, duration}] for part 1..n (duration = seconds of lesson_part_<i>.mp4).
 * -> {srt, cues, chapters, chaptersOmitted, description, title, warnings, total}
 */
export function buildYoutube({ parts, y, lang = "ar", introSeconds = 0, outroSeconds = 0 }) {
  const warnings = [];
  let off = introSeconds || 0;
  const words = [], scenes = [];
  parts.forEach((p, k) => {
    const i = k + 1;
    if (!p || !p.timeline) {
      warnings.push(`part ${i}: timeline_${i}.json is missing (this part was rendered elsewhere or before this version of run.sh): no captions or chapters for ${chapterTime(off)}–${chapterTime(off + (p?.duration || 0))}; re-render the part to get them`);
    } else {
      for (const w of partWords(p.timeline)) words.push({ ...w, s: r3(w.s + off), e: r3(w.e + off) });
      let acc = 0;
      for (const sc of p.timeline.scenes || []) {
        const start = Number.isFinite(sc.start) ? sc.start : acc; acc += Number(sc.audio) || 0;
        const sbSc = (p.storyboard?.scenes || []).find((x) => x.id === sc.id);
        scenes.push({ id: sc.id, t: r3(start + off), title: sceneTitle(sbSc) });
      }
    }
    off += p?.duration || 0;
  });
  const total = off + (outroSeconds || 0);
  const cues = groupCues(words);
  const ch = buildChapters(scenes, off, {});
  if (ch.omitted) warnings.push("chapters omitted: fewer than 3 chapters of at least 10 s (a short lesson, or timelines missing); description.txt has no chapter list");
  return { srt: buildSrt(cues), cues, chapters: ch.chapters, chaptersOmitted: ch.omitted, description: buildDescription(y, lang, ch.chapters), title: buildTitle(y.title, y.courseName), warnings, total };
}

// ---------------------------------------------------------------- CLI
function probeDuration(f) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], { encoding: "utf8" });
  const d = parseFloat(String(r.stdout || "").trim());
  return Number.isFinite(d) ? d : 0;
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

export function main(dir = ".", outDir = process.env.LV_OUT || "/mnt/user-data/outputs") {
  const sb1 = readJson(path.join(dir, "storyboard_1.json")) || readJson(path.join(dir, "storyboard.json"));
  if (!sb1?.youtube) { console.log("ERROR: the storyboard has no `youtube` block: call create_lesson_video with youtube=true"); return 1; }
  const n = sb1.part?.n || 1, y = sb1.youtube;
  const hasIntro = fs.existsSync(path.join(dir, "intro.mp4")), hasOutro = fs.existsSync(path.join(dir, "outro.mp4"));
  const introSeconds = hasIntro ? probeDuration(path.join(dir, "intro.mp4")) : 0, outroSeconds = hasOutro ? probeDuration(path.join(dir, "outro.mp4")) : 0;
  const parts = [], missing = [];
  for (let i = 1; i <= n; i++) {
    const mp4 = path.join(dir, `lesson_part_${i}.mp4`);
    if (!fs.existsSync(mp4)) { missing.push(i); continue; }
    parts.push({ storyboard: readJson(path.join(dir, `storyboard_${i}.json`)), timeline: readJson(path.join(dir, `timeline_${i}.json`)), duration: probeDuration(mp4) });
  }
  if (missing.length) { console.log(`ERROR: part(s) ${missing.join(", ")} not rendered yet (lesson_part_N.mp4 missing): render them, then run this again`); return 1; }
  const r = buildYoutube({ parts, y, lang: sb1.lesson?.lang === "en" ? "en" : "ar", introSeconds, outroSeconds });
  const files = { "lesson_full.srt": r.srt, "description.txt": r.description, "title.txt": r.title + "\n" };
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), "﻿" === body[0] ? body : body, "utf8");
    try { if (fs.existsSync(outDir) && fs.statSync(outDir).isDirectory()) { fs.copyFileSync(path.join(dir, name), path.join(outDir, name)); console.log(`OUTPUT: ${outDir}/${name}`); } else console.log(`OUTPUT: ~/lessonvideo/${name}`); }
    catch { console.log(`OUTPUT: ~/lessonvideo/${name}`); }
  }
  for (const w of r.warnings) console.log("WARNING: " + w);
  console.log(`YOUTUBE: ${r.cues.length} caption cues, ${r.chapters.length} chapters${r.chaptersOmitted ? " (omitted)" : ""}, title ${[...r.title].length} chars, video ${chapterTime(r.total)}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv[2] || "."));
