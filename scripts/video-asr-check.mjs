// Extracts the Arabic runs (>= 4 words) a lesson would speak, as JSON for scripts/video-asr-check.py.
//   node --experimental-strip-types scripts/video-asr-check.mjs [lesson.json ...] > runs.json
import fs from "node:fs";
import katex from "katex";
import { buildStoryboard } from "../supabase/functions/mcp/video-engine.ts";
const files = process.argv.slice(2);
if (!files.length) files.push(new URL("./video-fixtures/simplex-lesson.json", import.meta.url).pathname);
const out = [];
const seen = new Set();
for (const f of files) for (const mathLang of ["en", "ar"]) {
  const lesson = JSON.parse(fs.readFileSync(f, "utf8"));
  for (let part = 1; ; part++) {
    const r = buildStoryboard(lesson, { part, mathLang }, katex.__parse);
    if (r.error) break;
    for (const sc of r.storyboard.scenes) for (const it of sc.items) for (const run of it.say)
      if (run.lang === "ar" && run.text.trim().split(/\s+/).length >= 4 && !seen.has(run.text) && seen.add(run.text)) out.push({ src: f.split("/").pop(), mathLang, text: run.text });
    if (part >= r.storyboard.part.n) break;
  }
}
console.log(JSON.stringify(out));
