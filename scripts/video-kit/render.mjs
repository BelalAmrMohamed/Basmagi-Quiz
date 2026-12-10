// Renders one mp4 (video only) per scene from timeline.json, then joins them with xfade and muxes master.wav.
// RESUMABLE: a scene is drawn in 20 s segments, each cached under clips/<scene>.<key>/; a finished scene is clips/<scene>.mp4 + .key.
// When RUN_DEADLINE (epoch seconds) is close it stops with exit code 75 (run.sh prints CONTINUE); running it again resumes.
// in: storyboard.json layout.json timeline.json master.wav   out: <out>.mp4
import fs from "fs";
import crypto from "crypto";
import { spawn, spawnSync } from "child_process";
import { sceneHTML } from "./board.mjs";
import { launch, FONTS, KATEX, bgFile } from "./browser.mjs";
import { join } from "./join.mjs";
const SB = JSON.parse(fs.readFileSync("storyboard.json", "utf8"));
const LAY = JSON.parse(fs.readFileSync("layout.json", "utf8"));
const TL = JSON.parse(fs.readFileSync("timeline.json", "utf8"));
const LANG = SB.lesson?.lang === "en" ? "en" : "ar";   // "en" = left-to-right board
const out = process.argv[2] || "lesson_part.mp4";
const FPS = SB.video.fps || 30, W = SB.video.w || 1280, H = SB.video.h || 720;
const STEP = Math.max(1, +(process.env.WRITE_STEP || 2)); // animation is re-drawn every STEP frames; static phases are not re-drawn at all
const ERASE = 0.9, SEG = 20 * FPS - ((20 * FPS) % STEP);  // frames per segment
const DEADLINE = +process.env.RUN_DEADLINE || 0;
const left = () => (DEADLINE ? DEADLINE - Date.now() / 1000 : 1e9);
const SEG_SEC = 0.06 * SEG;       // rough cost of one segment on 1 CPU (measured ~0.05 s/frame)
const t0 = Date.now();
const kitSig = crypto.createHash("sha1").update(fs.readFileSync("board.mjs")).update(fs.readFileSync("render.mjs")).digest("hex");
fs.mkdirSync("clips", { recursive: true });
let b = null, page = null, frames = 0, shots = 0, didWork = false;
const clips = [];
const stop = async () => { if (b) await b.close(); console.log("[render] stopped at the time budget"); process.exit(75); };
for (const s of SB.scenes) {
  const tl = TL.scenes.find((x) => x.id === s.id), lay = LAY.scenes[s.id];
  const clipPath = `clips/${s.id}.mp4`, keyPath = `clips/${s.id}.key`;
  clips.push({ path: clipPath, dur: tl.clip });
  const key = crypto.createHash("sha1").update(JSON.stringify([s, tl, lay, FPS, W, H, STEP, bgFile(s) || "", kitSig, LANG])).digest("hex").slice(0, 16);
  if (fs.existsSync(clipPath) && fs.existsSync(keyPath) && fs.readFileSync(keyPath, "utf8") === key) { console.log(`scene ${s.id}: cached`); continue; }
  const dir = `clips/${s.id}.${key}`;
  for (const d of fs.readdirSync("clips")) if (d.startsWith(s.id + ".") && d !== `${s.id}.${key}` && fs.statSync("clips/" + d).isDirectory()) fs.rmSync("clips/" + d, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  const n = Math.round(tl.clip * FPS), nseg = Math.ceil(n / SEG);
  let sceneReady = false;
  for (let k = 0; k < nseg; k++) {
    const segPath = `${dir}/seg${k}.mp4`;
    if (fs.existsSync(segPath)) continue;
    if (didWork && left() < SEG_SEC + 8) await stop();
    if (!b) { b = await launch(); page = await b.newPage({ viewport: { width: 1280, height: 720 } }); }
    if (!sceneReady) {
      fs.writeFileSync("_scene.html", sceneHTML(s, s.style, FONTS, KATEX, bgFile(s), LANG));
      await page.goto("file://" + process.cwd() + "/_scene.html");
      await page.evaluate(() => document.fonts.ready);
      const plan = {
        erase: ERASE,
        items: s.items.map((_, i) => ({ t0: tl.items[i]?.t0 ?? 0, dur: tl.items[i]?.dur ?? 1, scale: lay.scale[i] || 1 })),
        pages: lay.pages.map((pg, pi) => ({ items: pg.items, start: pi === 0 ? 0 : tl.items[pg.items[1]].t0 })),
      };
      await page.evaluate((pl) => window.build(pl), plan);
      sceneReady = true;
    }
    const tmp = `${dir}/_tmp${k}.mp4`;
    const vf = W === 1280 ? [] : ["-vf", `scale=${W}:${H}`];
    const ff = spawn("ffmpeg", ["-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", ...vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", tmp], { stdio: ["pipe", "inherit", "inherit"] });
    let prevSig = null, prevBuf = null;
    for (let f = k * SEG; f < Math.min(n, (k + 1) * SEG); f++) {
      const t = Math.floor(f / STEP) * STEP / FPS;
      const sig = await page.evaluate((x) => window.setT(x), t);
      if (sig !== prevSig || !prevBuf) { prevBuf = await page.screenshot({ type: "jpeg", quality: 92 }); prevSig = sig; shots++; }
      if (!ff.stdin.write(prevBuf)) await new Promise((r) => ff.stdin.once("drain", r));
      frames++;
    }
    ff.stdin.end(); await new Promise((r) => ff.on("close", r));
    fs.renameSync(tmp, segPath); didWork = true;
  }
  const list = Array.from({ length: nseg }, (_, k) => `file 'seg${k}.mp4'`).join("\n");
  fs.writeFileSync(`${dir}/list.txt`, list);
  const r = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", `${dir}/list.txt`, "-c", "copy", `${dir}/all.mp4`], { stdio: "inherit" });
  if (r.status !== 0) { console.error("segment concat failed"); process.exit(1); }
  fs.renameSync(`${dir}/all.mp4`, clipPath); fs.writeFileSync(keyPath, key); fs.rmSync(dir, { recursive: true });
  console.log(`scene ${s.id}: ${n} frames`);
}
if (b) await b.close();

// join with xfade (every scene change looks different), one re-encode, mux audio. ~0.3 s of CPU per second of video, so only start it with enough time left.
const total = clips.reduce((a, c) => a + c.dur, 0);
if (left() < total * 0.35 + 5) { console.log("[render] join needs a fresh time budget"); process.exit(75); }
join(clips, out);
console.log(JSON.stringify({ out, frames, screenshots: shots, wall_s: +((Date.now() - t0) / 1000).toFixed(1) }));
