import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const html = read("public/about.html");
const themes = read("public/src/styles/themes.css");
const bundles = JSON.parse(read("scripts/page-bundles.json"));
const aboutCssFiles = bundles.about.css.filter((f) => f.includes("features/about/"));
const css = aboutCssFiles.map((f) => read(`public/${f}`)).join("\n");
const chatCss = read("public/src/features/about/about-chat.css");





test("every id used by about-stats.js exists in about.html", () => {
  const js = read("public/src/features/documents/about-stats.js");
  const ids = new Set([...js.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]));
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
});


