import test from "node:test";
import assert from "node:assert/strict";

globalThis.self = { location: { origin: "http://localhost" } };
const { runOnline } = await import("../public/src/components/ai-agent/core/cpp-tool.js");

test("the online compiler gets one cell with its stdin, and its errors are passed on", async () => {
  let body;
  const data = await runOnline("int main(){}", "5", undefined, async (url, init) => {
    body = JSON.parse(init.body);
    return { ok: true, json: async () => ({ ok: true }) };
  });
  assert.deepEqual(body, { cells: [{ src: "int main(){}", stdin: "5" }], target: 0 });
  assert.equal(data.ok, true);
  await assert.rejects(runOnline("x", "", undefined, async () => ({ ok: false, status: 429, json: async () => ({ error: "Too many runs" }) })), /Too many runs/);
});
