// Renders one mp4 (video only) per scene from timeline.json, then joins them with xfade and muxes master.wav.
// in: storyboard.json layout.json timeline.json master.wav   out: <out>.mp4
import fs from "fs";
import { spawn } from "child_process";
import { sceneHTML } from "./board.mjs";
import { launch, FONTS, KATEX, bgFile } from "./browser.mjs";
import { join } from "./join.mjs";
const SB = JSON.parse(fs.readFileSync("storyboard.json", "utf8"));
const LAY = JSON.parse(fs.readFileSync("layout.json", "utf8"));
const TL = JSON.parse(fs.readFileSync("timeline.json", "utf8"));
const out = process.argv[2] || "lesson_part.mp4";
const FPS = SB.video.fps || 30, W = SB.video.w || 1280, H = SB.video.h || 720;
const STEP = Math.max(1, +(process.env.WRITE_STEP || 2)); // animation is re-drawn every STEP frames; static phases are not re-drawn at all
const ERASE = 0.9;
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
  fs.writeFileSync("_scene.html", sceneHTML(s, s.style, FONTS, KATEX, bgFile(s)));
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
join(clips, out);
console.log(JSON.stringify({ out, frames, screenshots: shots, wall_s: +((Date.now() - t0) / 1000).toFixed(1) }));
