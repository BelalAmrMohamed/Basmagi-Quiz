// Launch a Chromium that works in the sandbox: preinstalled one first, else @sparticuz/chromium.
import { createRequire } from "module";
import fs from "fs";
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
