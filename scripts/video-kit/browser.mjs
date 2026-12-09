// Launch a Chromium that works in the sandbox: preinstalled one first, else @sparticuz/chromium.
import { createRequire } from "module";
import fs from "fs";
import crypto from "crypto";
import { spawnSync } from "child_process";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");
export async function launch() {
  const pre = (() => {
    try {
      for (const d of fs.readdirSync("/opt/pw-browsers")) {
        if (!d.startsWith("chromium-")) continue;
        const p = `/opt/pw-browsers/${d}/chrome-linux64/chrome`;
        if (fs.existsSync(p)) return p;
        const q = `/opt/pw-browsers/${d}/chrome-linux/chrome`;
        if (fs.existsSync(q)) return q;
      }
    } catch {}
    return null;
  })();
  const args = ["--no-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"];
  if (pre) return chromium.launch({ executablePath: pre, args });
  const sp = require("@sparticuz/chromium");
  const c = sp.default || sp;
  return chromium.launch({ executablePath: await c.executablePath(), args: [...c.args, ...args] });
}
export const BASE = process.cwd();
export const FONTS = "file://" + BASE + "/fonts";
export const KATEX = "file://" + BASE + "/node_modules/katex/dist";

// Optional scene.bgImage (public raw.githubusercontent.com image): download with curl (honours the sandbox proxy) into ./bg and
// return a file:// URL, or null (procedural background) if anything is wrong. Never fails the render.
export function bgFile(scene) {
  const u = scene.bgImage;
  if (!u || !/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[^\s"'<>()\\]+\.(png|jpe?g|webp)$/i.test(u)) return null;
  fs.mkdirSync("bg", { recursive: true });
  const f = "bg/" + crypto.createHash("sha1").update(u).digest("hex").slice(0, 16) + u.slice(u.lastIndexOf("."));
  if (!fs.existsSync(f)) {
    const r = spawnSync("curl", ["-sL", "--max-time", "30", "--max-filesize", "8000000", "-o", f + ".tmp", u]);
    const h = fs.existsSync(f + ".tmp") ? fs.readFileSync(f + ".tmp").subarray(0, 12) : Buffer.alloc(0);
    const okMagic = (h[0] === 0x89 && h[1] === 0x50) || (h[0] === 0xff && h[1] === 0xd8) || h.subarray(0, 4).toString() === "RIFF";
    if (r.status !== 0 || !okMagic) { try { fs.unlinkSync(f + ".tmp"); } catch {} console.log(`[bg] ${scene.id}: could not download ${u}; using the procedural background`); return null; }
    fs.renameSync(f + ".tmp", f);
  }
  return "file://" + process.cwd() + "/" + f;
}
