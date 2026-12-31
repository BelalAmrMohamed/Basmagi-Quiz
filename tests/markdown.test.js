import test from "node:test";
import { test as test_2 } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { _processElement, _buildCodeBlockHtml, COPY_LABEL, COPIED_LABEL, ICON_CHEVRON } from "../public/src/shared/markdown.js";
import { MARKDOWN_CSS } from "../public/src/shared/markdown-css.js";
import { parseMarkdown } from "../public/src/shared/rich-input/markdown-parser.js";
import { toMarkdown } from "../public/src/shared/rich-input/markdown-serializer.js";
import { gradeEssay } from "../public/src/shared/rate-answers.js";

// ── markdown-list-direction ──
{
function createList(firstItemText) {
  const firstItem = {
    childNodes: [{ nodeType: 3, textContent: firstItemText }],
  };

  return {
    tagName: "OL",
    direction: null,
    matches: (selector) => selector === "ol.md-list, ul.md-list",
    querySelector: () => firstItem,
    getAttribute(name) {
      return name === "dir" ? this.direction : null;
    },
    setAttribute(name, value) {
      if (name === "dir") this.direction = value;
    },
  };
}

function createListItem(text) {
  return {
    tagName: "LI",
    direction: null,
    matches: (selector) => selector === "li",
    childNodes: [{ nodeType: 3, textContent: text }],
    setAttribute(name, value) {
      if (name === "dir") this.direction = value;
    },
  };
}

test("Markdown list items explicitly use RTL direction for Arabic text", () => {
  const item = createListItem("إدارة الامتحانات والدروس والملفات");

  _processElement(item);

  assert.equal(item.direction, "rtl");
});

test("Markdown list items explicitly use LTR direction for English text", () => {
  const item = createListItem("Create and manage exams");

  _processElement(item);

  assert.equal(item.direction, "ltr");
});

test("Markdown lists explicitly use RTL direction when their first item is Arabic", () => {
  const list = createList("إنشاء وإدارة الامتحانات");

  _processElement(list);

  assert.equal(list.direction, "rtl");
});

test("Markdown lists explicitly use LTR direction when their first item is English", () => {
  const list = createList("Create and manage exams");

  _processElement(list);

  assert.equal(list.direction, "ltr");
});
}

// ── markdown-quote-code-lists ──
{
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const markdownCss = read("../public/src/styles/markdown.css");

test("code block copy button is labelled Copy", () => {
  assert.equal(COPY_LABEL, "Copy");
  const html = _buildCodeBlockHtml("python", "python", "print(1)", "print(1)");
  assert.match(html, /<span class="copy-label">Copy<\/span>/);
});

test("code block download button is icon-only and keeps the file-name tooltip", () => {
  const html = _buildCodeBlockHtml("python", "python", "print(1)", "print(1)");
  assert.doesNotMatch(html, /download-label/);
  assert.match(html, /class="code-download-btn"[^>]*data-filename="[^"]+"[^>]*title="[^"]+"/s);
});

test("copy button label switches to Copied after a successful copy", () => {
  assert.equal(COPIED_LABEL, "Copied");
});

test("collapse button carries both glyphs and contains the language label", () => {
  assert.match(ICON_CHEVRON, /cb-ic-collapse/);
  assert.match(ICON_CHEVRON, /cb-ic-expand/);
  const html = _buildCodeBlockHtml("cpp", "cpp", "int x;", "int x;");
  const btn = html.match(/<button[^>]*class="code-collapse-btn"[\s\S]*?<\/button>/)?.[0] ?? "";
  assert.match(btn, /<span class="code-lang-label">cpp<\/span>/);
  assert.equal(html.match(/code-lang-label/g).length, 1);
  assert.doesNotMatch(html, />\s*Collapse\s*</);
});

test("no language tag: the collapse button is icon-only", () => {
  const html = _buildCodeBlockHtml("", "text", "x", "x");
  assert.doesNotMatch(html, /code-lang-label/);
});

for (const [name, css] of [["markdown.css", markdownCss], ["MARKDOWN_CSS", MARKDOWN_CSS]]) {
  test(`${name}: quotes use the Telegram style`, () => {
    const rule = css.match(/\.md-blockquote\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(rule, /border-radius:\s*7px/);
    assert.match(rule, /rgba\(75,\s*160,\s*45,\s*0\.14\)/);
    assert.match(rule, /border-inline-start:\s*3\.5px solid #4ba02d/);
    assert.match(rule, /padding-inline:\s*1rem 2rem/);
    assert.doesNotMatch(rule, /border-right|border-left/);
    const icon = css.match(/\.md-blockquote::after\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(icon, /content:\s*"\u201d"/);
    assert.match(icon, /inset-inline-end:\s*0\.55rem/);
    assert.match(icon, /top:\s*0\.25rem/);
    assert.match(icon, /rgba\(75,\s*160,\s*45,\s*0\.75\)/);
  });

  test(`${name}: header buttons outweigh host button resets`, () => {
    assert.match(css, /\.code-block-wrapper > button\.copy-code-btn[\s\S]*?min-height:\s*0/);
    assert.match(css, /button\.copy-code-btn:hover:not\(:disabled\)/);
  });

  test(`${name}: mixed-direction list items reserve their own marker indent`, () => {
    assert.match(
      css,
      /:where\(\.md-list\[dir="ltr"\] > li\[dir="rtl"\], \.md-list\[dir="rtl"\] > li\[dir="ltr"\]\)\s*\{\s*margin-inline-start:\s*1\.4em/
    );
  });
}
}

// ── rich-input-markdown ──
{
const test = test_2;
// Markdown <-> rich input: parser round-trip, markdown property, essay grading.

const SAMPLE = [
  "# Title",
  "",
  "Hello **bold** and *it* and ~~x~~ `c` <u>u</u>",
  "",
  "- a",
  "- b",
  "  - nested",
  "",
  "1. one",
  "2. two",
  "",
  "> quote",
  "",
  "```js",
  "let a = 1;",
  "```",
].join("\n");

test("parseMarkdown is the inverse of toMarkdown", () => {
  assert.equal(toMarkdown(parseMarkdown(SAMPLE)), SAMPLE);
});

test("plain multi-line text (legacy textarea answers) keeps its line breaks", () => {
  const doc = parseMarkdown("first\nsecond");
  assert.equal(doc.content.length, 1);
  assert.deepEqual(doc.content[0].content.map((n) => n.type), ["text", "hardBreak", "text"]);
});

test("empty input gives an empty paragraph, never an invalid doc", () => {
  assert.deepEqual(parseMarkdown(""), { type: "doc", content: [{ type: "paragraph" }] });
});

test("gradeEssay compares words, not markdown syntax", () => {
  const model = "الإجابة هي **القيمة** المثلى\n\n- أول\n- ثاني";
  assert.equal(gradeEssay("# الإجابة هي القيمة المثلى\n\n- أول\n- ثاني", model), gradeEssay(model, model));
  assert.equal(gradeEssay(model, model), 5);
});
}
