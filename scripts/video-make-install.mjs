// Dev helper: writes the exact install block create_lesson_video would return, so the kit can be run in a clean sandbox.
//   node --experimental-strip-types scripts/video-make-install.mjs <lesson.json> [chromium|manim] [part] [out.sh] [bgImages-json]
//   bash out.sh && bash ~/lessonvideo/setup.sh && bash ~/lessonvideo/run.sh test.mp4
import fs from "node:fs";
import katex from "katex";
import { buildStoryboard, cleanBgImages, formatVideoResult } from "../supabase/functions/mcp/video-engine.ts";
import { KIT_FILES } from "../supabase/functions/mcp/video-kit.ts";
const [f, backend = "chromium", part = "1", out = "install.sh", bg = "{}"] = process.argv.slice(2);
const r = buildStoryboard(JSON.parse(fs.readFileSync(f, "utf8")), { part: +part, backend, bgImages: cleanBgImages(JSON.parse(bg)).map }, katex.__parse);
if (r.error) throw new Error(r.error);
fs.writeFileSync(out, formatVideoResult(r.storyboard, KIT_FILES, []).split("```bash\n")[1].split("\n```")[0]);
console.log(`${out}: part ${r.storyboard.part.i}/${r.storyboard.part.n}, backend ${r.storyboard.backend}, files: ${Object.keys(KIT_FILES).join(" ")}`);
