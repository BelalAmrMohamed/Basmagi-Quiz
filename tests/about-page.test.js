import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(import.meta.url), "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const css = read("public/src/features/about/about.css");
const html = read("public/about.html");
const themes = read("public/src/styles/themes.css");
const bundles = JSON.parse(read("scripts/page-bundles.json"));

test("about.css uses theme tokens only (no literal colors)", () => {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(stripped), false, "hex color found");
  assert.equal(/\b(rgba?|hsla?)\(/.test(stripped), false, "rgb/hsl color found");
});

test("about.css only reads --color-* tokens that every theme defines", () => {
  const used = new Set([...css.matchAll(/var\(\s*(--color-[a-z-]+)/g)].map((m) => m[1]));
  assert.ok(used.size > 0);
  const blocks = [...themes.matchAll(/html\[data-theme="([^"]+)"\]\s*\{([\s\S]*?)\n\}/g)];
  assert.ok(blocks.length >= 3);
  for (const token of used) {
    for (const [, name, body] of blocks) {
      assert.ok(body.includes(`${token}:`), `${token} missing in theme ${name}`);
    }
  }
});

test("about animations also run in High-Performance Mode", () => {
  for (const [name, src] of [["about.css", css], ["about-journey.js", read("public/src/features/about/about-journey.js")]]) {
    assert.equal(src.includes("prefers-reduced-motion"), false, name);
    assert.equal(/data-motion/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")), false, `${name} must not switch off for data-motion`);
  }
  assert.equal(/scroll-behavior\s*:\s*smooth/.test(css), false);
  // themes.css's global kill-switch must exempt the page in every one of its selector lists
  const lists = themes.split('html[data-motion="reduced"] *:not(').slice(1);
  assert.ok(lists.length >= 3);
  for (const l of lists) assert.ok(l.slice(0, l.indexOf(")")).includes(".ab-main *"), "kill-switch list lacks .ab-main exemption");
  assert.match(html, /<main class="ab-main">/);
});

test("about bundle is self-contained", () => {
  const b = bundles.about;
  assert.ok(b.css.includes("src/features/about/about.css"));
  assert.equal(b.css.some((f) => /documents\.css|documents\/about\.css/.test(f)), false);
  assert.ok(b.js.includes("src/features/about/about-journey.js"));
  assert.ok(html.includes("data-own-motion"));
  assert.ok(read("public/src/features/documents/documents-shell.js").includes("data-own-motion"));
});

test("every id used by about-stats.js exists in about.html", () => {
  const js = read("public/src/features/documents/about-stats.js");
  const ids = new Set([...js.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]));
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
});

test("chapters animate on their own and the rail points at real chapters", () => {
  const rail = [...html.matchAll(/<a href="#([^"]+)"><span>/g)].map((m) => m[1]);
  assert.ok(rail.length >= 8);
  for (const id of rail) assert.ok(html.includes(`id="${id}"`), `rail target #${id} missing`);
  for (const id of ["prologue", "ch-flow", "ch-tour", "ch-build"]) {
    assert.match(html, new RegExp(`id="${id}"[^>]*data-fx=`));
  }
});
