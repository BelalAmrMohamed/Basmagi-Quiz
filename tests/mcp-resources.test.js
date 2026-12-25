import test from "node:test";
import assert from "node:assert/strict";
import { listMcpResources, readMcpResource } from "../public/src/components/ai-agent/core/mcp-store.js";

const reply = (data) => async () => ({ ok: true, json: async () => ({ ok: true, data }) });
const server = { name: "S", url: "https://x.example" };

test("resources are listed, a missing capability is empty, and text is attached as a file", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = reply({ result: { resources: [{ uri: "a://1", name: "one" }] } });
  assert.equal((await listMcpResources(server)).length, 1);
  globalThis.fetch = reply({ error: { code: -32601, message: "Method not found" } });
  assert.deepEqual(await listMcpResources(server), []);
  globalThis.fetch = reply({ result: { contents: [{ uri: "a://1", text: "مرحبا" }] } });
  const att = await readMcpResource(server, { uri: "a://1", name: "one" });
  assert.equal(Buffer.from(att.base64, "base64").toString(), "مرحبا");
  assert.equal(att.mimeType, "text/plain");
});
