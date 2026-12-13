// Measures every item in Chromium and splits each scene into board pages (nothing may leave the frame).
// in: storyboard.json   out: layout.json  {scenes:{<id>:{pages:[{items:[idx..]}], scale:{idx:s}, z:text size factor}}}
import fs from "fs";
import { sceneHTML, pageStyle } from "./board.mjs";
import { launch, FONTS, KATEX } from "./browser.mjs";
const SB = JSON.parse(fs.readFileSync("storyboard.json", "utf8"));
const LANG = SB.lesson?.lang === "en" ? "en" : "ar";   // "en" = left-to-right board
const b = await launch();
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const out = { scenes: {} };
// Every page flip costs an erase sweep (~2 s). For each scene the text size z is the LARGEST one that reaches the fewest pages the
// smallest size (0.75 x) would need, so a long scene shrinks a little instead of being cut into many pages.
const ZOOMS = [1, 0.9, 0.82, 0.75];
function paginate(H, avail) {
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
  return { pages, scale };
}
for (const s of SB.scenes) {
  const tries = [];
  for (const z of ZOOMS) {
    fs.writeFileSync("_m.html", sceneHTML(s, "notebook", FONTS, KATEX, null, LANG, z));   // the pages change style, so measure with the narrowest text box (notebook): a page that fits there fits in every style
    await p.goto("file://" + process.cwd() + "/_m.html");
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(150);
    const { heights: H, avail } = await p.evaluate(() => window.measure());
    tries.push({ z, n: H.length, ...paginate(H, avail) });
    if (z === 1 && tries[0].pages.length === 1) break;
  }
  const fewest = tries.at(-1).pages.length;
  const pick = tries.find((t) => t.pages.length <= fewest);
  out.scenes[s.id] = { pages: pick.pages, scale: pick.scale, z: pick.z };
  console.log(`layout ${s.id}: ${pick.n} items, ${pick.pages.length} page(s), text x${pick.z}`);
}
// Board style per PAGE: chalk -> whiteboard -> notebook -> blueprint -> blackboard -> ..., one step at every page (the erase), continuing across scenes and across PARTS.
// Part N starts where part N-1 ended: pages.json (this sandbox) remembers how many pages every earlier part had; when a part is missing there, the server's estimate
// (storyboard.part.pageBase) is used. Deterministic: the same lesson, parts and layout always give the same styles.
let ledger = {}; try { ledger = JSON.parse(fs.readFileSync("pages.json", "utf8")); } catch {}
const LID = String(SB.lesson?.id || "lesson"), PI = SB.part?.i || 1, mine = (ledger[LID] = ledger[LID] || {});
const before = Array.from({ length: PI - 1 }, (_, k) => mine[k + 1]);
let ord = before.length && before.every(Number.isInteger) ? before.reduce((a, b) => a + b, 0) : Math.max(0, Math.floor(SB.part?.pageBase || 0));
const base = ord;
for (const s of SB.scenes) {
  const L = out.scenes[s.id]; L.styles = L.pages.map((_, p) => pageStyle(ord + p)); ord += L.pages.length;
  console.log(`styles ${s.id}: ${L.styles.join(" > ")}`);
}
mine[PI] = ord - base; out.pageBase = base; fs.writeFileSync("pages.json", JSON.stringify(ledger));
fs.writeFileSync("layout.json", JSON.stringify(out));
await b.close();
