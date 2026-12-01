import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// The browser (public/src/shared) and the server (scripts/lib) copies of the model must never drift.
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("youtube-mcp-model.js is identical in public/src/shared and scripts/lib", () => {
  assert.equal(read("../public/src/shared/youtube-mcp-model.js"), read("../scripts/lib/youtube-mcp-model.js"));
});
