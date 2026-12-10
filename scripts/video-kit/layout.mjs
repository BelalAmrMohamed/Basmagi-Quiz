// Measures every item in Chromium and splits each scene into board pages (nothing may leave the frame).
// in: storyboard.json   out: layout.json  {scenes:{<id>:{pages:[{items:[idx..]}], scale:{idx:s}}}}
import fs from "fs";
import { sceneHTML } from "./board.mjs";
import { launch, FONTS, KATEX } from "./browser.mjs";
const SB = JSON.parse(fs.readFileSync("storyboard.json", "utf8"));
const LANG = SB.lesson?.lang === "en" ? "en" : "ar";   // "en" = left-to-right board
const b = await launch();
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const out = { scenes: {} };
for (const s of SB.scenes) {
  fs.writeFileSync("_m.html", sceneHTML(s, s.style, FONTS, KATEX, null, LANG));
  await p.goto("file://" + process.cwd() + "/_m.html");
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(150);
  const { heights: H, avail } = await p.evaluate(() => window.measure());
  const pages = [{ items: [0] }];
  let used = H[0];
  const scale = {};
  const room = avail - H[0];
  for (let i = 1; i < H.length; i++) {
    let h = H[i];
    if (h > room) { scale[i] = Math.max(0.5, room / h); h = Math.min(h, room); }
    if (used + h > avail && pages.at(-1).items.length > 1) { pages.push({ items: [0] }); used = H[0]; }
    pages.at(-1).items.push(i); used += h;
  }
  out.scenes[s.id] = { pages, scale };
  console.log(`layout ${s.id} ${s.style}: ${H.length} items, ${pages.length} page(s)`);
}
fs.writeFileSync("layout.json", JSON.stringify(out));
await b.close();
