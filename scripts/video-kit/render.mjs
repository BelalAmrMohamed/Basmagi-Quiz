// Renders one mp4 (video only) per scene from timeline.json, then joins them with xfade and muxes master.wav.
// Per scene: Chromium captures the board ONCE as transparent layers (background, every item of every page, pen, wiping tool) plus the
// geometry of every word; compose.py then draws all frames at the full frame rate (soft write-on / highlight, pen, eraser sweep) with numpy.
// RESUMABLE: a scene is composed in 20 s segments, each cached under clips/<scene>.<key>/; a finished scene is clips/<scene>.mp4 + .key.
// When RUN_DEADLINE (epoch seconds) is close it stops with exit code 75 (run.sh prints CONTINUE); running it again resumes.
// in: storyboard.json layout.json timeline.json master.wav   out: <out>.mp4        env WRITING=pencil|highlight overrides storyboard.writing
import fs from "fs";
import crypto from "crypto";
import { spawnSync } from "child_process";
import { sceneHTML, STYLES, spriteHTML, TOOL_W, TOOL_H } from "./board.mjs";
import { launch, FONTS, KATEX, bgFile } from "./browser.mjs";
import { join } from "./join.mjs";
import { unitSpans, countdownPlan } from "./sync.mjs";
const SB = JSON.parse(fs.readFileSync("storyboard.json", "utf8"));
const LAY = JSON.parse(fs.readFileSync("layout.json", "utf8"));
const TL = JSON.parse(fs.readFileSync("timeline.json", "utf8"));
const LANG = SB.lesson?.lang === "en" ? "en" : "ar";   // "en" = left-to-right board
const WRITING = ["pencil", "highlight"].includes(process.env.WRITING) ? process.env.WRITING : ["pencil", "highlight"].includes(SB.writing) ? SB.writing : "highlight";
const out = process.argv[2] || "lesson_part.mp4";
const FPS = SB.video.fps || 30, W = SB.video.w || 1280, H = SB.video.h || 720;
const SEG = 20 * FPS;                                   // frames per segment
const DEADLINE = +process.env.RUN_DEADLINE || 0;
const left = () => (DEADLINE ? DEADLINE - Date.now() / 1000 : 1e9);
const t0 = Date.now();
const kitSig = crypto.createHash("sha1").update(["board.mjs", "render.mjs", "compose.py", "sync.mjs"].map((f) => fs.readFileSync(f)).join("|")).digest("hex");
fs.mkdirSync("clips", { recursive: true });
let b = null, page = null, frames = 0, didWork = false;
const clips = [], modes = {};
const stop = async () => { if (b) await b.close(); console.log("[render] stopped at the time budget"); process.exit(75); };
const PAD = 16;
let sceneNo = 0;
for (const s of SB.scenes) {
  sceneNo++;
  const tl = TL.scenes.find((x) => x.id === s.id), lay = LAY.scenes[s.id];
  const clipPath = `clips/${s.id}.mp4`, keyPath = `clips/${s.id}.key`;
  clips.push({ path: clipPath, dur: tl.clip });
  const styles = s.items && lay.pages.map((_, p) => (lay.styles && lay.styles[p]) || s.style || "chalk");   // style of every page (layout.mjs); old layouts: the scene style
  const bgOf = (st) => bgFile({ id: s.id, bgImage: (SB.bgImages && SB.bgImages[st]) || (st === s.style ? s.bgImage : null) });
  const key = crypto.createHash("sha1").update(JSON.stringify([s, tl, lay, FPS, W, H, [...new Set(styles)].map((st) => bgOf(st) || ""), kitSig, LANG, WRITING, TL.continuous ? 1 : 0])).digest("hex").slice(0, 16);
  if (fs.existsSync(clipPath) && fs.existsSync(keyPath) && fs.readFileSync(keyPath, "utf8") === key) { console.log(`scene ${s.id}: cached`); continue; }
  const dir = `clips/${s.id}.${key}`;
  for (const d of fs.readdirSync("clips")) if (d.startsWith(s.id + ".") && d !== `${s.id}.${key}` && fs.statSync("clips/" + d).isDirectory()) fs.rmSync("clips/" + d, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  const n = Math.round(tl.clip * FPS), nseg = Math.ceil(n / SEG);
  if (!fs.existsSync(`${dir}/geom.json`)) {
    if (didWork && left() < 25) await stop();
    if (!b) { b = await launch(); page = await b.newPage({ viewport: { width: 1280, height: 720 } }); }
    fs.writeFileSync("_scene.html", sceneHTML(s, styles[0], FONTS, KATEX, null, LANG, lay.z || 1));
    await page.goto("file://" + process.cwd() + "/_scene.html");
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate((pl) => window.build(pl), { pages: lay.pages.map((pg, i) => ({ ...pg, style: styles[i] })), items: s.items.map((_, i) => ({ scale: lay.scale[i] || 1 })) });
    await page.waitForTimeout(120);
    const pages = [];
    for (let p = 0; p < lay.pages.length; p++) {
      // every page has its own style: background + frame + text colours, pen and wiping tool
      const bgUrl = bgOf(styles[p]);
      await page.evaluate(([st, u]) => window.setStyle(st, u), [styles[p], bgUrl]);
      await page.waitForTimeout(40);
      const geom = [await page.evaluate((q) => window.geom(q)[0], p)];
      for (const g of geom[0]) g.units = g.units.filter((u) => u.rects && u.rects.length);   // an empty line of a code block has no box: it cannot be written or highlighted (it used to crash compose.py)
      await page.evaluate((q) => window.show(q, -2), p);   // background without content
      await page.screenshot({ path: `${dir}/bg${p}.png`, type: "png" });
      await page.evaluate(() => window.cap(true));
      const items = [];
      for (const g of geom[0]) {
        await page.evaluate(([p_, i_]) => window.show(p_, i_), [p, g.i]);
        const split = g.k === "code" || g.k === "table";   // panel / borders (skeleton) are drawn first, the text is written onto them
        const x = Math.max(0, Math.floor(g.bbox[0] - PAD)), y = Math.max(0, Math.floor(g.bbox[1] - PAD));
        const w = Math.min(W - x, Math.ceil(g.bbox[2] + 2 * PAD)), h = Math.min(H - y, Math.ceil(g.bbox[3] + 2 * PAD));
        const png = `p${p}i${g.i}.png`, skel = split ? `p${p}i${g.i}s.png` : null;
        if (split) {
          await page.evaluate(() => window.mode("skel")); await page.screenshot({ path: `${dir}/${skel}`, type: "png", omitBackground: true, clip: { x, y, width: w, height: h } });
          await page.evaluate(() => window.mode("text"));
        }
        await page.screenshot({ path: `${dir}/${png}`, type: "png", omitBackground: true, clip: { x, y, width: w, height: h } });
        if (split) await page.evaluate(() => window.mode(""));
        const ti = tl.items[g.i], r = unitSpans(s.items[g.i], g.units, ti);
        modes[r.mode] = (modes[r.mode] || 0) + 1;
        items.push({ i: g.i, k: g.k, png, skel, box: [x, y, w, h], t0: ti.t0, dur: ti.dur, speech: r.speech, mode: r.mode, units: g.units.map((u, k) => ({ dir: u.dir, rects: u.rects, span: r.spans[k] })) });
      }
      await page.evaluate(() => window.cap(false));
      const first = p === 0 ? null : tl.items[lay.pages[p].items[1]];
      pages.push({ start: p === 0 ? 0 : first.t0, style: styles[p], bg: `bg${p}.png`, pen: { ltr: `pen_${styles[p]}_ltr.png`, rtl: `pen_${styles[p]}_rtl.png` }, tool: `tool_${styles[p]}.png`, items });
    }
    const sp = await b.newPage({ viewport: { width: 200, height: 800 } });
    for (const st of new Set(styles)) {   // sprites of every style used on this scene: the pen in both writing directions (see spriteHTML), the wiping tool
      for (const d of ["ltr", "rtl"]) { await sp.setContent(spriteHTML(st, "pen", d === "rtl")); await sp.screenshot({ path: `${dir}/pen_${st}_${d}.png`, omitBackground: true, clip: { x: 0, y: 0, width: 80, height: 80 } }); }
      await sp.setContent(spriteHTML(st, "tool")); await sp.screenshot({ path: `${dir}/tool_${st}.png`, omitBackground: true, clip: { x: 0, y: 0, width: TOOL_W + 20, height: TOOL_H + 20 } });
    }
    await sp.close();
    const S = STYLES[styles[0]];
    fs.writeFileSync(`${dir}/geom.json`, JSON.stringify({ w: W, h: H, fps: FPS, rtl: LANG !== "en", writing: WRITING, style: styles[0], styles, ink: S.ink, accent: S.accent, hi: S.hi, chalk: S.pen === "chalk", clip: tl.clip, cont: !!TL.continuous, pages, countdowns: countdownPlan(s.items, tl.items, lay.pages, WRITING) }));
  }
  const r = spawnSync("python3", ["-I", "compose.py", dir, String(FPS), String(n), String(SEG), String(W), String(H)], { stdio: "inherit", env: process.env });
  if (r.status === 75) { if (b) await b.close(); console.log("[render] stopped at the time budget"); process.exit(75); }
  if (r.status !== 0) { console.error("compose.py failed"); process.exit(1); }
  didWork = true; frames += n;
  const list = Array.from({ length: nseg }, (_, k) => `file 'seg${k}.mp4'`).join("\n");
  fs.writeFileSync(`${dir}/list.txt`, list);
  const c = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", `${dir}/list.txt`, "-c", "copy", `${dir}/all.mp4`], { stdio: "inherit" });
  if (c.status !== 0) { console.error("segment concat failed"); process.exit(1); }
  fs.renameSync(`${dir}/all.mp4`, clipPath); fs.writeFileSync(keyPath, key); fs.copyFileSync(`${dir}/geom.json`, `clips/${s.id}.geom.json`); fs.rmSync(dir, { recursive: true });
  console.log(`scene ${s.id}: ${n} frames (${WRITING})`);
  console.log(`[progress] scene ${sceneNo}/${SB.scenes.length} done, ${Math.round(100 * sceneNo / SB.scenes.length)}% of this part`);
}
if (b) await b.close();
if (modes.fallback) console.log(`[sync] ${modes.fallback} item(s) timed by displayed length (no spoken weights); ${modes.voice || 0} by the voice`);

// join with xfade (every scene change looks different), one re-encode, mux audio. ~0.3 s of CPU per second of video, so only start it with enough time left.
const total = clips.reduce((a, c) => a + c.dur, 0);
if (left() < total * 0.35 + 5) { console.log("[render] join needs a fresh time budget"); process.exit(75); }
join(clips, out);
console.log(JSON.stringify({ out, frames, wall_s: +((Date.now() - t0) / 1000).toFixed(1) }));
