import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import katex from "katex";
import { collectPieces, collectRangePieces, rangeForOffsets } from "../public/src/shared/tts/speech-dom.js";
import { buildStream, planSpeech } from "../public/src/shared/tts/speech-text.js";

const parse = (tex) => katex.__parse(tex, { throwOnError: true });
const math = (tex, displayMode = false) => katex.renderToString(tex, { displayMode, throwOnError: false });

function dom(html) {
  const { window } = new JSDOM(`<!doctype html><body><div id="root">${html}</div></body>`);
  return { window, document: window.document, root: window.document.getElementById("root") };
}
const plan = (root, opts = {}) => {
  const stream = buildStream(collectPieces(root, { parse, lessonLang: "ar", ...opts }));
  return { stream, ...planSpeech(stream, { baseLang: opts.lessonLang || "ar" }) };
};

test("rendered KaTeX is spoken once, from its TeX, in English (not MathML + HTML text)", () => {
  const { root } = dom(`<p>الكسر ${math("\\frac{1}{2}")} نصف.</p>`);
  const { stream, units } = plan(root);
  assert.equal(stream.text, "الكسر one half نصف.");
  assert.deepEqual(units.map((u) => [u.lang, u.text]), [["ar", "الكسر"], ["en", "one half"], ["ar", "نصف."]]);
  // what textContent (the old source) contained: the raw TeX plus MathML and HTML glyphs
  assert.ok(root.textContent.includes("\\frac{1}{2}"));
  assert.ok(!stream.text.includes("frac"));
});

test("display math blocks are read too", () => {
  const { root } = dom(`<div class="math-block">${math("x^2+1=0", true)}</div>`);
  assert.equal(plan(root).stream.text, "x squared plus one equals zero");
});

test("a formula KaTeX cannot parse is announced instead of read as gibberish", () => {
  const { root } = dom(`<p>قبل <span class="katex"><annotation encoding="application/x-tex">\\frac{1}{</annotation></span> بعد</p>`);
  assert.equal(plan(root).stream.text, "قبل معادلة بعد");
  assert.equal(plan(root, { lessonLang: "en" }).stream.text, "قبل formula بعد");
});

test("code blocks are announced in the lesson language and their content is skipped", () => {
  const html = `<p>مثال:</p><div class="code-block-wrapper"><button>Copy</button><span class="code-lang-label">python</span><pre class="code-block"><code>print("hi")</code></pre></div>`;
  const { root } = dom(html);
  const ar = plan(root, { lessonLang: "ar" });
  assert.equal(ar.stream.text, "مثال: كتلة كود بلغة python، تم تخطيها.");
  assert.ok(!ar.stream.text.includes("print"));
  const { root: root2 } = dom(`<div class="code-block-wrapper"><pre class="code-block"><code>int x;</code></pre></div>`);
  assert.equal(plan(root2, { lessonLang: "en" }).stream.text, "Code block skipped.");
});

test("a bare <pre> is announced; inline <code> is read as text", () => {
  assert.equal(plan(dom(`<pre>raw code</pre>`).root, { lessonLang: "en" }).stream.text, "Code block skipped.");
  assert.equal(plan(dom(`<p>use <code>printf</code> now</p>`).root, { lessonLang: "en" }).stream.text, "use printf now");
});

test("hidden and aria-hidden content, buttons and images are skipped; emoji dropped", () => {
  const { root } = dom(`<p>Hello 😀<span hidden>secret</span><span aria-hidden="true">decor</span><button>Copy</button><img alt="pic"> world ★</p>`);
  assert.equal(plan(root, { lessonLang: "en" }).stream.text, "Hello world");
});

test("selection ranges read only the selected characters, and formulas inside a selection once", () => {
  const { document, root } = dom(`<p id="p">قبل ${math("a+b")} بعد الصيغة وما بعدها</p>`);
  const p = document.getElementById("p");
  const first = p.firstChild, last = p.lastChild;
  const range = document.createRange();
  range.setStart(first, 2);        // "ل ..."
  range.setEnd(last, 11);          // " بعد الصيغة"
  const stream = buildStream(collectRangePieces(range, { parse, lessonLang: "ar" }));
  assert.equal(stream.text, "ل ay plus b بعد الصيغة");
  assert.ok(root);
});

test("rangeForOffsets maps spoken words back to exact DOM characters", () => {
  const { document, root } = dom(`<p id="p">Hello <strong>brave</strong> new world.</p>`);
  const { stream, units } = plan(root, { lessonLang: "en" });
  const at = stream.text.indexOf("brave");
  const r = rangeForOffsets(stream, at, at + 5, document);
  assert.equal(r.toString(), "brave");
  const sentence = rangeForOffsets(stream, units[0].start, units[0].end, document);
  assert.equal(sentence.toString(), "Hello brave new world.");
});

test("a word range inside text with dropped emoji still lands on the right characters", () => {
  const { document, root } = dom(`<p>one 😀 two ★ three</p>`);
  const { stream } = plan(root, { lessonLang: "en" });
  assert.equal(stream.text, "one two three");
  const a = stream.text.indexOf("three");
  assert.equal(rangeForOffsets(stream, a, a + 5, document).toString(), "three");
  const b = stream.text.indexOf("two");
  assert.equal(rangeForOffsets(stream, b, b + 3, document).toString(), "two");
});

test("a spoken formula maps to the whole formula element", () => {
  const { document, root } = dom(`<p>Value ${math("x^2")} here.</p>`);
  const { stream } = plan(root, { lessonLang: "en" });
  const at = stream.text.indexOf("squared");
  const r = rangeForOffsets(stream, at, at + 7, document);
  const katexEl = root.querySelector(".katex");
  assert.ok(r.intersectsNode(katexEl));
  assert.ok(katexEl.contains(r.startContainer) || r.startContainer === katexEl.parentNode);
});

test("rangeForOffsets rejects out-of-range input", () => {
  const { document, root } = dom(`<p>hi</p>`);
  const { stream } = plan(root, { lessonLang: "en" });
  assert.equal(rangeForOffsets(stream, 3, 3, document), null);
  assert.equal(rangeForOffsets(stream, 0, 99, document), null);
});
