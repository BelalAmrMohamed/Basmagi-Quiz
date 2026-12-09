// Renders one mp4 (video only) per scene from timeline.json, then joins them with xfade and muxes master.wav.
// in: storyboard.json layout.json timeline.json master.wav   out: <out>.mp4
import fs from "fs";
import { spawn, spawnSync } from "child_process";
import { sceneHTML } from "./board.mjs";
import { launch, FONTS, KATEX } from "./browser.mjs";
const SB = JSON.parse(fs.readFileSync("storyboard.json", "utf8"));
const LAY = JSON.parse(fs.readFileSync("layout.json", "utf8"));
const TL = JSON.parse(fs.readFileSync("timeline.json", "utf8"));
const out = process.argv[2] || "lesson_part.mp4";
const FPS = SB.video.fps || 30, W = SB.video.w || 1280, H = SB.video.h || 720;
const STEP = Math.max(1, +(process.env.WRITE_STEP || 2)); // animation is re-drawn every STEP frames; static phases are not re-drawn at all
const XF = 0.6, ERASE = 0.9;
const TRANS = ["slideleft", "circleopen", "wipeleft", "fadeblack", "dissolve"];
const t0 = Date.now();
fs.mkdirSync("clips", { recursive: true });
const b = await launch();
const page = await b.newPage({ viewport: { width: 1280, height: 720 } });
let frames = 0, shots = 0;
const clips = [];
for (const s of SB.scenes) {
  const tl = TL.scenes.find((x) => x.id === s.id), lay = LAY.scenes[s.id];
  const clipPath = `clips/${s.id}.mp4`;
  clips.push({ path: clipPath, dur: tl.clip });
  if (fs.existsSync(clipPath) && process.env.REUSE_CLIPS) continue;
  fs.writeFileSync("_scene.html", sceneHTML(s, s.style, FONTS, KATEX));
  await page.goto("file://" + process.cwd() + "/_scene.html");
  await page.evaluate(() => document.fonts.ready);
  const plan = {
    erase: ERASE,
    items: s.items.map((_, i) => ({ t0: tl.items[i]?.t0 ?? 0, dur: tl.items[i]?.dur ?? 1, scale: lay.scale[i] || 1 })),
    pages: lay.pages.map((pg, pi) => ({ items: pg.items, start: pi === 0 ? 0 : tl.items[pg.items[1]].t0 })),
  };
  await page.evaluate((pl) => window.build(pl), plan);
  const n = Math.round(tl.clip * FPS);
  const tmp = `clips/_tmp_${s.id}.mp4`;
  const vf = W === 1280 ? [] : ["-vf", `scale=${W}:${H}`];
  const ff = spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", ...vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", tmp], { stdio: ["pipe", "inherit", "inherit"] });
  let prevSig = null, prevBuf = null;
  for (let f = 0; f < n; f++) {
    const t = Math.floor(f / STEP) * STEP / FPS;
    const sig = await page.evaluate((x) => window.setT(x), t);
    if (sig !== prevSig || !prevBuf) { prevBuf = await page.screenshot({ type: "jpeg", quality: 92 }); prevSig = sig; shots++; }
    if (!ff.stdin.write(prevBuf)) await new Promise((r) => ff.stdin.once("drain", r));
    frames++;
  }
  ff.stdin.end(); await new Promise((r) => ff.on("close", r));
  fs.renameSync(tmp, clipPath);
  console.log(`scene ${s.id}: ${n} frames`);
}
await b.close();

// join with xfade (every scene change looks different), one re-encode, mux audio
const args = ["-loglevel", "error", "-y"];
clips.forEach((c) => args.push("-i", c.path));
args.push("-i", "master.wav");
let filter = "", acc = clips[0].dur, last = "[0:v]";
for (let i = 1; i < clips.length; i++) {
  const off = (acc - XF).toFixed(3);
  filter += `${last}[${i}:v]xfade=transition=${TRANS[(i - 1) % TRANS.length]}:duration=${XF}:offset=${off}[v${i}];`;
  last = `[v${i}]`; acc += clips[i].dur - XF;
}
const map = clips.length === 1 ? ["-map", "0:v"] : ["-filter_complex", filter.slice(0, -1), "-map", last];
const r = spawnSync("ffmpeg", [...args, ...map, "-map", `${clips.length}:a`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "tmp_" + out], { stdio: "inherit" });
if (r.status !== 0) { console.error("ffmpeg join failed"); process.exit(1); }
fs.renameSync("tmp_" + out, out);
console.log(JSON.stringify({ out, frames, screenshots: shots, wall_s: +((Date.now() - t0) / 1000).toFixed(1) }));
