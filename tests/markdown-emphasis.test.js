import test from "node:test";
import assert from "node:assert/strict";

globalThis.window ??= {};
const { applyInline, escHtml } = await import("../public/src/shared/markdown.js");

const inline = (md) => applyInline(escHtml(md));

test("nested bold and italic: **90 degrees to the *left***", () => {
  assert.equal(
    inline("**90 degrees to the *left*** (counter-clockwise) is:"),
    "<strong>90 degrees to the <em>left</em></strong> (counter-clockwise) is:",
  );
});

test("nested bold and italic variations", () => {
  assert.equal(inline("***both***"), "<em><strong>both</strong></em>");
  assert.equal(inline("***left* right**"), "<strong><em>left</em> right</strong>");
  assert.equal(inline("**bold *italic* bold**"), "<strong>bold <em>italic</em> bold</strong>");
  assert.equal(inline("*italic **bold** italic*"), "<em>italic <strong>bold</strong> italic</em>");
  assert.equal(inline("__bold _italic___"), "<strong>bold <em>italic</em></strong>");
});

test("non-flanking and intraword delimiters are left literal", () => {
  assert.equal(inline("2 * 3 * 4"), "2 * 3 * 4");
  assert.equal(inline("foo_bar_baz"), "foo_bar_baz");
  assert.equal(inline("**unclosed"), "**unclosed");
  assert.equal(inline("`a *b* c`"), '<code class="inline-code">a *b* c</code>');
});
