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

test("telegram chapter: pinned conversation, real icons, mount kept, optional screenshots", () => {
  const sec = html.slice(html.indexOf('id="ch-telegram"'), html.indexOf('id="creator"'));
  assert.match(sec, /data-fx="pin" data-steps="4"/);
  assert.ok(sec.includes('id="aboutTelegramCardMount"'));
  const win = sec.slice(sec.indexOf('class="ab-win"'));
  assert.equal(/<div class="ab-win-bar"[^>]*>[^]*?<\/div>/.exec(win)[0].includes("ab-win-brand"), false, "brand must be in the sidebar only");
  assert.ok(win.includes('src="/favicon.png"'));
  assert.equal((win.match(/<span class="ab-open-ic"><svg/g) || []).length >= 3, true);
  assert.equal(/…|\.\.\./.test(win.slice(0, win.indexOf('class="ab-try"'))), false, "no ellipsis in the window copy");
  assert.equal(/text-overflow\s*:\s*ellipsis/.test(chatCss), false);
});
test("telegram chapter: three scenes behind real tabs, same steps and timeline", () => {
  const sec = html.slice(html.indexOf('id="ch-telegram"'), html.indexOf('id="creator"'));
  assert.match(sec, /role="tablist"/);
  const tabs = [...sec.matchAll(/<button type="button" class="ab-chat-tab[^"]*" role="tab"[^>]*data-scene="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ["course", "notebook", "youtube"]);
  assert.equal((sec.match(/aria-selected="true"/g) || []).length, 2, "one selected tab in each of the two tablists");
  const side = [...sec.matchAll(/<button type="button" class="ab-win-chat[^"]*" role="tab"[^>]*data-scene="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(side, ["course", "notebook", "youtube"], "desktop: the sidebar chats are the tabs");
  assert.equal((sec.match(/data-chat-tabs/g) || []).length, 2);
  assert.equal((sec.match(/<div class="ab-scene" data-scene="/g) || []).length, 3);
  assert.equal((sec.match(/<div class="ab-scene" data-scene="[a-z]+" hidden>/g) || []).length, 2, "only the first scene is visible at load");
  for (const code of ["create_course", "create_lesson", "create_notebook", "search_youtube", "add_youtube"]) assert.ok(sec.includes(`<code>${code}</code>`), code);
  assert.ok(sec.includes("Endeavoring") && sec.includes("إنشاء دفتر: أساسيات MATLAB") && sec.includes("افتح الدفتر") && sec.includes("شغّل الفيديو"));
  assert.equal(/ab-secs|>\d+s</.test(sec), false, "no seconds counter");
  assert.equal((sec.match(/class="ab-win-list" data-step="3"/g) || []).length, 3);
  assert.equal((sec.match(/class="ab-win-feed"/g) || []).length, 3);
  assert.equal((sec.match(/data-steps="4"/g) || []).length, 1, "one pin, one pager");
  const win = sec.slice(sec.indexOf('class="ab-win"'), sec.indexOf('<a class="ab-try"'));
  const main = win.slice(win.indexOf('class="ab-win-main"'));
  assert.match(main, /^class="ab-win-main" aria-hidden="true"/);
  assert.equal(/<button|<a |<input|tabindex/.test(main), false, "no tab stops inside the decorative chat area");
  assert.equal(/<div class="ab-win" id="abWin" aria-hidden/.test(sec), false, "the window holds real buttons, so it is not aria-hidden as a whole");
  assert.equal((win.match(/<span class="ab-open-ic"><svg/g) || []).length >= 6, true);
  assert.equal(/ab-win-shots|ab-shot/.test(sec), false, "the drawn window is the only version");
  assert.match(css, /\.ab-scene\[hidden\] \{ display: none; \}/);
  assert.match(css, /@container \(min-width: 702px\) \{ \.ab-chat-tabs \{ display: none; \} \}/);
  assert.match(css, /\.ab-chat-visual \{ container-type: inline-size; \}/);
  assert.match(css, /--ab-nb: color-mix\(/);
  const js = read("public/src/features/about/about-journey.js");
  assert.match(js, /function initChatTabs/);
  assert.match(js, /"ArrowUp"[\s\S]*"ArrowLeft"[\s\S]*"Home"[\s\S]*stopPropagation/);
  assert.equal(/scroll-behavior|behavior:\s*"smooth"/.test(js.slice(js.indexOf("function initChatTabs"), js.indexOf("function initCountUp"))), false);
});
test("tour numeral 04 stays visible on short phones and clears the pager", () => {
  assert.equal(/\.ab-tour-stage \.ab-num \{ display: none/.test(css), false);
  assert.match(css, /@media \(max-width: 768px\) and \(max-height: 720px\) \{\s*\.ab-tour-stage \{ gap: \.8rem; padding-top: 1\.7rem; \}/);
  assert.match(css, /\.ab-chat-stage \{ padding-block: 1\.7rem 1rem;/);
});
test("pinned stages and the stat sheet clear the platform's bottom bar; the flow's last step can finish", () => {
  assert.match(css, /--ab-nav:\s*calc\(var\(--bottom-nav-height/);
  for (const sel of [".ab-tour-stage", ".ab-flow-stage", ".ab-build-stage", ".ab-chat-stage"]) {
    const rule = css.split("\n").find((l) => l.startsWith(sel + " {"));
    assert.ok(rule && rule.includes("var(--ab-nav)"), sel);
  }
  assert.match(css, /\.stat-popover\.is-sheet \{[^}]*inset: auto 0 var\(--ab-nav\) 0/);
  assert.match(html, /id="ch-flow"[^>]*data-finish/);
});
test("about css is split per chapter group and bundled in order; pager, top bar and try-now exist", () => {
  assert.ok(aboutCssFiles.length >= 6);
  assert.equal(aboutCssFiles[0], "src/features/about/about.css");
  assert.equal(aboutCssFiles.at(-1), "src/features/about/about-responsive.css");
  assert.match(html, /class="ab-topbar"/);
  assert.match(html, /class="ab-try" href="\/ai-agent"/);
  assert.match(read("public/src/features/about/about-journey.js"), /initPagers[\s\S]*initCountUp/);
});
