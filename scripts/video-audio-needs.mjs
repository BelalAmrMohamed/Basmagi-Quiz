// Lists the narration audio an AI voice has to provide for a lesson (remote mode, see docs/plans/lesson-video-export-plan.md "AI voice").
//   node --experimental-strip-types scripts/video-audio-needs.mjs <lesson.json> <provider[:voice]> [--out needs.json] [--have <dir>] [--ext mp3]
// Prints [{key, lang, text}] for every distinct narration run of every part. The generator (any TTS) writes <key>.<ext> for each
// entry and the files are committed to the public GitHub folder that the server secret VIDEO_AUDIO_BASE points at.
// --have <dir>: only list entries whose <key>.<ext> is missing in that folder.
import fs from "node:fs";
import crypto from "node:crypto";
import katex from "katex";
import { buildStoryboard, parseVoice } from "../supabase/functions/mcp/video-engine.ts";
const a = process.argv.slice(2);
const opt = (n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
const [file, voiceId] = a;
const pv = parseVoice(voiceId || "");
if (!file || !pv) { console.error("usage: video-audio-needs.mjs <lesson.json> <provider[:voice]> [--out f] [--have dir] [--ext mp3]"); process.exit(1); }
const ext = opt("--ext", "mp3"), have = opt("--have", "");
export const runKey = (provider, voice, lang, text) => crypto.createHash("sha256").update(`${provider}|${voice}|${lang}|${text}`, "utf8").digest("hex");
const lesson = JSON.parse(fs.readFileSync(file, "utf8"));
const seen = new Map();
for (let part = 1, n = 1; part <= n; part++) {
  const r = buildStoryboard(lesson, { part }, katex.__parse);
  if (r.error) throw new Error(r.error);
  n = r.storyboard.part.n;
  for (const sc of r.storyboard.scenes) for (const it of sc.items) for (const run of it.say) {
    if (!/[\p{L}\p{N}]/u.test(run.text)) continue;
    const key = runKey(pv.provider, pv.voice, run.lang, run.text);
    if (!seen.has(key)) seen.set(key, { key, lang: run.lang, text: run.text });
  }
}
let list = [...seen.values()];
if (have) list = list.filter((e) => !fs.existsSync(`${have}/${e.key}.${ext}`));
const out = JSON.stringify(list, null, 1);
if (opt("--out")) fs.writeFileSync(opt("--out"), out); else console.log(out);
console.error(`${list.length} audio file(s) needed for ${pv.provider}:${pv.voice} (.${ext})`);
