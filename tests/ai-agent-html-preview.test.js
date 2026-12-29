import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHtmlPreview, PREVIEW_FRAME_URL } from "../public/src/components/ai-agent/core/html-preview.js";

function setup() {
  const listeners = new Set();
  const sent = [];
  const attrs = {};
  const frame = { contentWindow: { postMessage: (data) => sent.push(data) }, setAttribute: (k, v) => { attrs[k] = v; } };
  const win = { addEventListener: (_t, fn) => listeners.add(fn), removeEventListener: (_t, fn) => listeners.delete(fn) };
  const preview = createHtmlPreview("<b>x</b>", { doc: { createElement: () => frame }, win });
  const emit = (source, type) => listeners.forEach((fn) => fn({ source, data: { type } }));
  return { preview, frame, attrs, sent, emit, listeners };
}

test("the preview frame only allows scripts and gets the HTML when it says it is ready", () => {
  const { preview, frame, attrs, sent, emit, listeners } = setup();
  assert.equal(attrs.sandbox, "allow-scripts");
  assert.equal(frame.src, PREVIEW_FRAME_URL);
  emit({}, "basmagi:preview-ready"); // another window
  assert.equal(sent.length, 0);
  emit(frame.contentWindow, "basmagi:preview-ready");
  assert.deepEqual(sent, [{ type: "basmagi:preview-html", html: "<b>x</b>" }]);
  preview.dispose();
  assert.equal(listeners.size, 0);
});

test("vercel.json gives the frame its own locked-down CSP", () => {
  const { headers } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const rule = headers.find((h) => h.source.startsWith("/assets/preview/frame"));
  const csp = rule.headers.find((h) => h.key === "Content-Security-Policy").value;
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.match(csp, /sandbox allow-scripts;/);
  assert.doesNotMatch(csp, /allow-same-origin/);
  assert.ok(headers.indexOf(rule) > headers.findIndex((h) => h.source === "/(.*)"), "must override the site-wide CSP");
});

test("errors are forwarded only from the preview's own window", () => {
  const seen = [];
  const listeners = [];
  const frame = { setAttribute() {}, contentWindow: { postMessage() {} } };
  createHtmlPreview("x", {
    doc: { createElement: () => frame },
    win: { addEventListener: (_, fn) => listeners.push(fn), removeEventListener() {} },
    onError: (error) => seen.push(error),
  });
  const data = { type: "basmagi:preview-error", kind: "error", message: "boom", line: 2 };
  listeners[0]({ source: {}, data });
  listeners[0]({ source: frame.contentWindow, data });
  assert.deepEqual(seen, [{ kind: "error", message: "boom", line: 2 }]);
});
