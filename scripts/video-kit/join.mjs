// Joins per-scene clips (video only) with xfade (every scene change looks different), one re-encode, and muxes master.wav.
// node join.mjs <out.mp4>     reads timeline.json + clips/<id>.mp4 + master.wav
import fs from "fs";
import { spawnSync } from "child_process";
const TL = JSON.parse(fs.readFileSync("timeline.json", "utf8"));
const out = process.argv[2] || "lesson_part.mp4";
const XF = 0.6, TRANS = ["slideleft", "circleopen", "wipeleft", "fadeblack", "dissolve"];
export function join(clips, out) {
  const args = ["-loglevel", "error", "-y"];
  clips.forEach((c) => args.push("-i", c.path));
  args.push("-i", "master.wav");
  let filter = "", acc = clips[0].dur, last = "[0:v]";
  for (let i = 1; i < clips.length; i++) {
    filter += `${last}[${i}:v]xfade=transition=${TRANS[(i - 1) % TRANS.length]}:duration=${XF}:offset=${(acc - XF).toFixed(3)}[v${i}];`;
    last = `[v${i}]`; acc += clips[i].dur - XF;
  }
  const map = clips.length === 1 ? ["-map", "0:v"] : ["-filter_complex", filter.slice(0, -1), "-map", last];
  const r = spawnSync("ffmpeg", [...args, ...map, "-map", `${clips.length}:a`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "tmp_" + out], { stdio: "inherit" });
  if (r.status !== 0) { console.error("ffmpeg join failed"); process.exit(1); }
  fs.renameSync("tmp_" + out, out);
}
if (process.argv[1] && process.argv[1].endsWith("join.mjs")) {
  join(TL.scenes.map((s) => ({ path: `clips/${s.id}.mp4`, dur: s.clip })), out);
  console.log(JSON.stringify({ out }));
}
