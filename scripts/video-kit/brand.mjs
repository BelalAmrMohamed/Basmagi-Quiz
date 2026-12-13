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
export const THUMB_MAX_BYTES = 2 * 1024 * 1024, THUMB_MAX_WORDS = 6;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const clipWords = (t, max = THUMB_MAX_WORDS) => { const w = String(t ?? "").trim().split(/\s+/).filter(Boolean); return w.length > max ? w.slice(0, max).join(" ") + "…" : w.join(" "); };

/** The platform icon: a light bulb with a "?" (inline SVG, 100x100 box). */
export const ICON_SVG = (px = 100) => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="bulb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="${GOLD}"/></linearGradient></defs><path d="M50 6C30 6 15 21 15 40c0 12 6 20 13 28 4 5 6 9 6 14v2h32v-2c0-5 2-9 6-14 7-8 13-16 13-28C85 21 70 6 50 6z" fill="url(#bulb)" stroke="${NAVY}" stroke-width="5" stroke-linejoin="round"/><rect x="35" y="86" width="30" height="7" rx="3.5" fill="${NAVY}"/><rect x="40" y="94" width="20" height="5" rx="2.5" fill="${NAVY}"/><text x="50" y="55" text-anchor="middle" font-family="Ruqaa,Hand,sans-serif" font-weight="700" font-size="46" fill="${NAVY}">?</text></svg>`;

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
.h{font-weight:600;color:${NAVY};direction:ltr;unicode-bidi:isolate}.pf{font-weight:600}.u{direction:ltr;unicode-bidi:isolate;font-weight:600;color:${NAVY};letter-spacing:.5px}`;

// shrink the title until it fits its box (long titles), then expose setP(p) for the 0.3 s fade / scale-in
const SCRIPT = `(function(){var t=document.querySelector('.t');if(t){var max=parseFloat(t.dataset.max);var fs=parseFloat(t.dataset.fs);t.style.fontSize=fs+'px';while(t.scrollHeight>max+1&&fs>28){fs-=2;t.style.fontSize=fs+'px';}}
window.setP=function(p){var e=1-Math.pow(1-p,3),c=document.getElementById('c');c.style.opacity=p;c.style.transform='scale('+(0.94+0.06*e)+')';};window.setP(1);})();`;

/**
 * Pure: the HTML of one branded page. kind: "intro" | "outro" | "thumb"; y = storyboard.youtube; fontCss = the @font-face rules (boardFontCSS).
 * Layout is right-to-left (Arabic); the outro keeps its lower 40% empty (YouTube end-screen elements), the intro/outro are centered in the top 60% / the full frame.
 */
export function brandHTML(kind, y, fontCss = "") {
  const course = String(y.courseName || "").trim(), handle = String(y.creatorHandle || "").replace(/^@+/, "").trim();
  const chip = course ? `<span class="chip" style="font-size:${kind === "thumb" ? 40 : 30}px">${esc(course)}</span>` : "";
  const hd = handle ? `<span class="h" style="font-size:${kind === "thumb" ? 40 : 30}px">@${esc(handle)}</span>` : "";
  let body = "";
  if (kind === "intro") {
    const stats = [Number(y.questionCount) > 0 ? `<span class="chip o" style="font-size:26px">${Number(y.questionCount)} سؤال</span>` : "", Number(y.estimatedMinutes) > 0 ? `<span class="chip o" style="font-size:26px">${Number(y.estimatedMinutes)} دقيقة</span>` : ""].filter(Boolean).join("");
    body = `<div id="c" style="top:56px;gap:22px">${ICON_SVG(110)}<div class="t" data-fs="68" data-max="180" style="width:1080px;font-size:68px">${esc(y.title)}</div>
<div class="row">${chip}${hd}</div><div class="pf" style="font-size:34px;margin-top:6px">${PLATFORM}</div>${stats ? `<div class="row">${stats}</div>` : ""}</div>`;
  } else if (kind === "outro") {
    body = `<div id="c" style="top:34px;gap:14px;height:${Math.round(H * 0.6) - 34}px">${ICON_SVG(84)}<div class="pf" style="font-size:38px">${PLATFORM}</div>
<div class="u" style="font-size:${String(y.shortUrl || "").length > 38 ? 40 : 52}px;margin:2px 0">${esc(y.shortUrl)}</div><div class="row">${chip}${hd}</div></div>`;
  } else {
    body = `<div id="c" style="top:0;height:${H}px;justify-content:center;gap:26px;padding:0 70px"><div style="position:absolute;left:56px;top:46px">${ICON_SVG(130)}</div>
<div class="t" data-fs="132" data-max="380" style="width:1100px;font-size:132px;-webkit-line-clamp:3;margin-top:40px">${esc(clipWords(y.title))}</div><div class="row">${chip}${hd}</div><div class="pf" style="font-size:30px">${PLATFORM}</div></div>`;
  }
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>${fontCss}\n${BASE_CSS}</style></head><body>${body}<script>${SCRIPT}</script></body></html>`;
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
    }
  } finally { await browser.close(); for (const k of ["intro", "outro", "thumb"]) fs.rmSync(`brand_${k}.html`, { force: true }); }
  fs.writeFileSync("brand.json", JSON.stringify({ lessonId: sb.lesson?.id, intro: !!y.intro, outro: !!y.outro }));
  const outDir = process.env.LV_OUT || "/mnt/user-data/outputs";
  if (y.enabled && fs.existsSync(outDir)) { try { fs.copyFileSync("thumbnail.png", path.join(outDir, "thumbnail.png")); console.log(`OUTPUT: ${outDir}/thumbnail.png`); } catch { console.log("OUTPUT: ~/lessonvideo/thumbnail.png"); } }
  else if (y.enabled) console.log("OUTPUT: ~/lessonvideo/thumbnail.png");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2] || ".").then((c) => process.exit(c), (e) => { console.log("FAILED at: brand.mjs - " + e.message); process.exit(1); });
