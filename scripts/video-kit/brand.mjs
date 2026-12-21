// Branded extras for the YouTube-ready mode: intro.mp4, outro.mp4 (silent) and thumbnail.png, rendered with Chromium (browser.mjs) and the board fonts (board.mjs).
//   node brand.mjs [dir]      (default: the current folder = ~/lessonvideo; needs fonts/ from setup.sh)
// Reads the `youtube` block of storyboard_1.json (or storyboard.json): {enabled, intro, outro, introSeconds, outroSeconds, title, courseName, creatorHandle, shortUrl, questionCount, estimatedMinutes}.
// Clips match the part mp4s exactly (h264 1280x720 30 fps yuv420p, aac 44100 Hz mono silence) so concat.sh can join them with `-c copy`.
// brandHTML() is pure (no browser) and unit-tested; no music, only a 0.3 s fade / scale-in.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const W = 1280, H = 720, FPS = 30, ANIM_SECONDS = 0.3, ANIM_FRAMES = Math.round(ANIM_SECONDS * FPS);
export const GOLD = "#D1A258", NAVY = "#1F2A44", PLATFORM = "منصة امتحانات بصمجي";
export const THUMB_MAX_BYTES = 2 * 1024 * 1024;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isAr = (s) => /[\u0600-\u06FF]/.test(String(s ?? ""));
/** Thumbnail title: "Decision Trees in Brief (Machine Learning, Section 5)" -> {main: "Decision Trees in Brief", sub: "Machine Learning, Section 5"}; also "A: B", "A | B" and "A - B". Markup is stripped, nothing is cut. */
export function splitTitle(title) {
  const t = String(title ?? "").replace(/[*_`$#>]+/g, "").replace(/\s+/g, " ").trim();
  let m = t.match(/^(.+?)\s*[(\[（]\s*(.+?)\s*[)\]）]\s*$/);
  if (m) return { main: m[1].trim(), sub: m[2].trim() };
  m = t.match(/^(.{4,}?)(?:\s*[:：|]\s+|\s+[-–—]\s+)(.{3,})$/);
  if (m) return { main: m[1].trim(), sub: m[2].trim() };
  return { main: t, sub: "" };
}

/** The platform icon: a light bulb with a "?" (inline SVG, 100x100 box). */
export const ICON_SVG = (px = 100) => `<img width="${px}" height="${px}" alt="" src="data:image/svg+xml;base64,${fs.readFileSync(new URL("./icon.svg", import.meta.url)).toString("base64")}">`;

/** The @font-face rules of the board fonts, taken from board.mjs itself (Hand = Playpen Sans Arabic, Ruqaa = Aref Ruqaa); needs katex (installed by setup.sh) because board.mjs imports it. */
export async function boardFontCSS(fontBase) {
  const { boardCSS } = await import("./board.mjs");
  return boardCSS(fontBase).split("\n").filter((l) => l.startsWith("@font-face")).join("\n");
}

const BASE_CSS = `*{box-sizing:border-box;margin:0;padding:0}html,body{width:${W}px;height:${H}px;overflow:hidden}
body{background:linear-gradient(135deg,#fff 0%,${GOLD} 100%);color:${NAVY};font-family:Hand,sans-serif;direction:rtl;position:relative}
#c{position:absolute;left:0;top:0;width:${W}px;display:flex;flex-direction:column;align-items:center;text-align:center;transform-origin:50% 40%}
.t{font-family:Ruqaa,Hand,serif;font-weight:700;color:${NAVY};line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.chip{display:inline-block;background:${NAVY};color:#fff;border-radius:999px;padding:6px 26px;font-weight:600;line-height:1.5}
.chip.o{background:rgba(255,255,255,.65);color:${NAVY};border:2px solid ${NAVY}}
.row{display:flex;gap:16px;align-items:center;justify-content:center;flex-wrap:wrap}
.h{font-weight:600;color:${NAVY};direction:ltr;unicode-bidi:isolate}.pf{font-weight:600}.u{direction:ltr;unicode-bidi:isolate;font-weight:600;color:${NAVY};letter-spacing:.5px}
body.thumb{background:radial-gradient(ellipse 55% 75% at var(--gx,20%) 45%,rgba(209,162,88,.38),transparent 70%),radial-gradient(circle at 1px 1px,rgba(255,255,255,.07) 1.5px,transparent 2px) 0 0/26px 26px,linear-gradient(135deg,#131c33 0%,${NAVY} 55%,#2c3b61 100%);color:#fff}
.th-text{position:absolute;top:56px;bottom:150px;width:740px;display:flex;flex-direction:column;justify-content:center;gap:26px;text-align:start}
.th-text>*{max-width:100%}
.th-kick{align-self:flex-start;font-size:34px;font-weight:600;color:${NAVY};background:${GOLD};border-radius:999px;padding:4px 24px}
.th-main{font-family:Hand,Ruqaa,sans-serif;font-weight:600;color:#fff;line-height:1.14;text-shadow:0 5px 0 rgba(0,0,0,.28);overflow:hidden;overflow-wrap:anywhere}
.th-main.ar{font-family:Ruqaa,Hand,serif;font-weight:700;line-height:1.3}
.th-sub{align-self:flex-start;font-family:Hand,Ruqaa,sans-serif;font-weight:600;color:${NAVY};background:${GOLD};border-radius:22px;padding:6px 28px;line-height:1.3;overflow:hidden;overflow-wrap:anywhere}
.th-icon{position:absolute;top:50%;margin-top:-190px;width:380px;height:380px;border-radius:50%;background:radial-gradient(circle at 35% 28%,#fff 0%,#f7ebcf 42%,${GOLD} 100%);display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 14px rgba(209,162,88,.22),0 0 110px rgba(209,162,88,.5)}
.th-bar{position:absolute;bottom:40px;width:760px;display:flex;align-items:center;gap:22px;flex-wrap:nowrap}
.th-bar .pf{font-size:34px;font-weight:600;color:${NAVY};background:#fff;border-radius:999px;padding:6px 30px;white-space:nowrap}
.th-bar .h{font-size:36px;color:#fff;font-weight:600;white-space:nowrap}
body.thumb.t2{background:linear-gradient(135deg,#fff 45%,#f7ebcf 75%,${GOLD} 100%);color:${NAVY}}
.t2 .th-main{color:${NAVY};text-shadow:none}.t2 .th-icon{background:${NAVY}}.t2 .th-bar .pf{background:${NAVY};color:#fff}.t2 .th-bar .h{color:${NAVY}}
body.thumb.t3{background:${NAVY}}
.t3 .th-icon{border-radius:40px;background:#fff;box-shadow:18px 18px 0 ${GOLD};transform:rotate(-6deg)}.t3 .th-main{color:${GOLD}}.t3 .th-kick,.t3 .th-sub{background:#fff}`;

// shrink the title until it fits its box (long titles), then expose setP(p) for the 0.3 s fade / scale-in
const SCRIPT = `(function(){var t=document.querySelector('.t');if(t){var max=parseFloat(t.dataset.max);var fs=parseFloat(t.dataset.fs);t.style.fontSize=fs+'px';while(t.scrollHeight>max+1&&fs>28){fs-=2;t.style.fontSize=fs+'px';}}
function fit(){document.querySelectorAll('.fit').forEach(function(e){var fs=parseFloat(e.dataset.fs),mn=parseFloat(e.dataset.min),mx=parseFloat(e.dataset.max);e.style.fontSize=fs+'px';while((e.scrollHeight>mx+1||e.scrollWidth>e.clientWidth+1)&&fs>mn){fs-=2;e.style.fontSize=fs+'px';}});}
fit();if(document.fonts){document.fonts.ready.then(fit);document.fonts.addEventListener('loadingdone',fit);}
window.setP=function(p){var e=1-Math.pow(1-p,3),c=document.getElementById('c');c.style.opacity=p;c.style.transform='scale('+(0.94+0.06*e)+')';};window.setP(1);})();`;

/**
 * Pure: the HTML of one branded page. kind: "intro" | "outro" | "thumb"; y = storyboard.youtube; fontCss = the @font-face rules (boardFontCSS).
 * Layout is right-to-left (Arabic); the outro keeps its lower 40% empty (YouTube end-screen elements), the intro/outro are centered in the top 60% / the full frame.
 */
export function brandHTML(kind, y, fontCss = "") {
  const course = String(y.courseName || "").trim(), handle = String(y.creatorHandle || "").replace(/^@+/, "").trim();
  const layout = kind.startsWith("thumb") ? "thumb" : kind;
  const chip = course ? `<span class="chip" style="font-size:${layout === "thumb" ? 40 : 30}px">${esc(course)}</span>` : "";
  const hd = handle ? `<span class="h" style="font-size:${layout === "thumb" ? 40 : 30}px">@${esc(handle)}</span>` : "";
  let body = "";
  if (layout === "intro") {
    const stats = [Number(y.questionCount) > 0 ? `<span class="chip o" style="font-size:26px">${Number(y.questionCount)} سؤال</span>` : "", Number(y.estimatedMinutes) > 0 ? `<span class="chip o" style="font-size:26px">${Number(y.estimatedMinutes)} دقيقة</span>` : ""].filter(Boolean).join("");
    body = `<div id="c" style="top:56px;gap:22px">${ICON_SVG(110)}<div class="t" data-fs="68" data-max="180" style="width:1080px;font-size:68px">${esc(y.title)}</div>
<div class="row">${chip}${hd}</div><div class="pf" style="font-size:34px;margin-top:6px">${PLATFORM}</div>${stats ? `<div class="row">${stats}</div>` : ""}</div>`;
  } else if (layout === "outro") {
    body = `<div id="c" style="top:34px;gap:14px;height:${Math.round(H * 0.6) - 34}px">${ICON_SVG(84)}<div class="pf" style="font-size:38px">${PLATFORM}</div>
<div class="u" style="font-size:${String(y.shortUrl || "").length > 38 ? 40 : 52}px;margin:2px 0">${esc(y.shortUrl)}</div><div class="row">${chip}${hd}</div></div>`;
  } else {
    // thumbnail: big readable title (never cut, shrunk to fit), the part in brackets as a gold sub-title, platform + creator at the bottom (the bottom-end corner stays free for YouTube's duration badge)
    const { main, sub } = splitTitle(y.title), rtl = isAr(main), side = rtl ? "right" : "left", other = rtl ? "left" : "right";
    const kick = course && course !== PLATFORM && !PLATFORM.includes(course) ? `<div class="th-kick" dir="auto">${esc(course)}</div>` : "";
    body = `<div id="c" style="top:0;left:0;height:${H}px;display:block;direction:${rtl ? "rtl" : "ltr"}"><div class="th-text" style="${side}:64px">${kick}
<div class="th-main fit${rtl ? " ar" : ""}" dir="${rtl ? "rtl" : "ltr"}" data-fs="150" data-min="56" data-max="${sub ? 300 : 400}">${esc(main)}</div>${sub ? `<div class="th-sub fit" dir="${isAr(sub) ? "rtl" : "ltr"}" data-fs="58" data-min="30" data-max="100">${esc(sub)}</div>` : ""}</div>
<div class="th-icon" style="${other}:56px">${ICON_SVG(250)}</div>
<div class="th-bar" style="${side}:64px"><span class="pf">${PLATFORM}</span>${hd}</div></div>`;
  }
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>${fontCss}\n${BASE_CSS}</style></head><body class="${/^thumb[23]$/.test(kind) ? `thumb t${kind.slice(5)}` : kind}">${body}<script>${SCRIPT}</script></body></html>`;
}

// ---------------------------------------------------------------- CLI
const run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: "utf8" }); if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.stderr || "").trim().split("\n").slice(-3).join(" | ")}`); };

/** PNG frames -> silent clip: the 0.3 s animation frames, then the final frame held; h264 1280x720 30 fps yuv420p + aac 44100 mono silence. */
export function encodeClip(frameDir, out, seconds) {
  const hold = Math.max(0.1, seconds - ANIM_SECONDS);
  run("ffmpeg", ["-loglevel", "error", "-y", "-framerate", String(FPS), "-start_number", "0", "-i", path.join(frameDir, "f%d.png"), "-framerate", String(FPS), "-loop", "1", "-t", hold.toFixed(3), "-i", path.join(frameDir, "hold.png"),
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-filter_complex", `[0:v][1:v]concat=n=2:v=1:a=0,fps=${FPS},format=yuv420p[v]`, "-map", "[v]", "-map", "2:a", "-t", seconds.toFixed(3),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-ar", "44100", "-ac", "1", "-b:a", "128k", "-movflags", "+faststart", out]);
}

export async function main(dir = ".") {
  process.chdir(dir);
  const sb = JSON.parse(fs.readFileSync(fs.existsSync("storyboard_1.json") ? "storyboard_1.json" : "storyboard.json", "utf8"));
  const y = sb.youtube;
  if (!y) { console.log("ERROR: the storyboard has no `youtube` block: call create_lesson_video with youtube=true (or intro / outro)"); return 1; }
  if (!fs.existsSync("fonts")) { console.log("ERROR: ~/lessonvideo/fonts is missing: run `bash ~/lessonvideo/setup.sh` first"); return 1; }
  const { launch, FONTS } = await import("./browser.mjs");
  const fontCss = await boardFontCSS(FONTS);
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    // a file:// page can load the file:// fonts (a setContent page may not)
    const load = async (kind) => { fs.writeFileSync(`brand_${kind}.html`, brandHTML(kind, y, fontCss)); await page.goto("file://" + process.cwd() + `/brand_${kind}.html`, { waitUntil: "load" });  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(150); };
    for (const [kind, on, secs, out] of [["intro", y.intro, y.introSeconds || 2.5, "intro.mp4"], ["outro", y.outro, y.outroSeconds || 5, "outro.mp4"]]) {
      if (!on) { try { fs.unlinkSync(out); } catch {} continue; }
      const d = `brand_${kind}`; fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d);
      await load(kind);
      for (let k = 0; k < ANIM_FRAMES; k++) { await page.evaluate((p) => window.setP(p), k / ANIM_FRAMES); await page.screenshot({ path: path.join(d, `f${k}.png`) }); }
      await page.evaluate(() => window.setP(1)); await page.screenshot({ path: path.join(d, "hold.png") });
      encodeClip(d, "tmp_" + out, secs); fs.renameSync("tmp_" + out, out); fs.rmSync(d, { recursive: true, force: true });
      console.log(`BRAND: ${out} ${secs}s`);
    }
    if (y.enabled) {
      await load("thumb"); await page.screenshot({ path: "thumbnail.png" });
      let size = fs.statSync("thumbnail.png").size;
      if (size > THUMB_MAX_BYTES) { run("ffmpeg", ["-loglevel", "error", "-y", "-i", "thumbnail.png", "-vf", "palettegen=max_colors=256", "pal.png"]); run("ffmpeg", ["-loglevel", "error", "-y", "-i", "thumbnail.png", "-i", "pal.png", "-lavfi", "paletteuse=dither=none", "thumb_small.png"]); fs.renameSync("thumb_small.png", "thumbnail.png"); size = fs.statSync("thumbnail.png").size; fs.rmSync("pal.png", { force: true }); }
      console.log(`BRAND: thumbnail.png ${W}x${H} ${Math.round(size / 1024)} KB`);
      for (const n of [2, 3]) {   // extra templates for the user to choose from (same markup, different look)
        await load("thumb" + n); await page.screenshot({ path: `thumbnail_${n}.png` });
        if (fs.existsSync(process.env.LV_OUT || "/mnt/user-data/outputs")) fs.copyFileSync(`thumbnail_${n}.png`, path.join(process.env.LV_OUT || "/mnt/user-data/outputs", `thumbnail_${n}.png`));
        console.log(`BRAND: thumbnail_${n}.png`);
      }
    }
  } finally { await browser.close(); for (const k of ["intro", "outro", "thumb", "thumb2", "thumb3"]) fs.rmSync(`brand_${k}.html`, { force: true }); }
  fs.writeFileSync("brand.json", JSON.stringify({ lessonId: sb.lesson?.id, intro: !!y.intro, outro: !!y.outro }));
  const outDir = process.env.LV_OUT || "/mnt/user-data/outputs";
  if (y.enabled && fs.existsSync(outDir)) { try { fs.copyFileSync("thumbnail.png", path.join(outDir, "thumbnail.png")); console.log(`OUTPUT: ${outDir}/thumbnail.png`); } catch { console.log("OUTPUT: ~/lessonvideo/thumbnail.png"); } }
  else if (y.enabled) console.log("OUTPUT: ~/lessonvideo/thumbnail.png");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2] || ".").then((c) => process.exit(c), (e) => { console.log("FAILED at: brand.mjs - " + e.message); process.exit(1); });
