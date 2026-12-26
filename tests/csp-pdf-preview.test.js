import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("CSP lets the AI agent preview PDFs from blob: iframes", () => {
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const csp = config.headers.flatMap((h) => h.headers).find((h) => h.key === "Content-Security-Policy").value;
  assert.match(csp, /frame-src[^;]*\bblob:/);
});
