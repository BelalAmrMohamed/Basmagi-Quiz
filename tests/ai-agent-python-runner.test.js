import test from "node:test";
import assert from "node:assert/strict";
import { createPythonRunner, safeName } from "../public/src/components/ai-agent/core/python-runner.js";

// A fake worker that answers each run with the given messages.
const fake = (reply) => () => {
  const w = { terminate() {}, postMessage(m) { queueMicrotask(() => reply(m).forEach((d) => w.onmessage({ data: { id: m.id, ...d } }))); } };
  return w;
};

test("nothing runs without the download", async () => {
  const r = createPythonRunner({ createWorker: () => assert.fail("no worker"), getPacks: async () => [] });
  assert.deepEqual(await r.run("1", { conversation: "a" }), { notInstalled: true });
});

test("untrusted worker output is checked, and files persist per conversation", async () => {
  const sent = [];
  const r = createPythonRunner({
    getPacks: async () => ["basic"],
    createWorker: fake((m) => {
      sent.push(m.files.map((f) => f.name));
      return [
        { t: "out", o: { k: "img", w: 2, h: 2, rgb: new Uint8Array(3) } },
        { t: "out", o: { k: "text", s: "hi" } },
        { t: "done", ok: true, files: [{ name: "../../x.csv", bytes: new Uint8Array(1) }] },
      ];
    }),
  });
  const first = await r.run("a", { conversation: "a", attachments: [{ name: "in.txt", bytes: new Uint8Array(1) }] });
  assert.equal(first.images.length, 0);
  assert.equal(first.text, "hi");
  assert.equal(first.files[0].name, "x.csv");
  await r.run("b", { conversation: "a" });
  await r.run("c", { conversation: "b" });
  assert.deepEqual(sent, [["in.txt"], ["in.txt", "x.csv"], []]);
  assert.equal(safeName("..\\a/.env"), "env");
});
