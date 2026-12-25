import "./helpers/dom-stub.js";
import test from "node:test";
import assert from "node:assert/strict";
import { runSubagent } from "../public/src/components/ai-agent/core/subagent.js";
import { extractImageRefs, pickImage, toWireWithImages } from "../public/src/components/ai-agent/core/image-view.js";
import { toPersistedMessages } from "../public/src/components/ai-agent/core/chat-messages.js";
import { buildAskRecord } from "../public/src/components/ai-agent/components/ask-summary.js";

test("runSubagent records calls, tokens and the final report", async () => {
  const loop = async (p) => {
    const card = p.onToolCallStart({ name: "search_library", input: { query: "trees" } });
    card.updateStatus("success");
    p.onUsage({ input: 10, output: 4 });
    p.history.push({ role: "assistant", content: "Report" });
    return { success: true };
  };
  const { text, record } = await runSubagent({ title: "T", task: "find" }, { loop, loopParams: {} });
  assert.equal(text, "Report");
  assert.equal(record.status, "done");
  assert.deepEqual(record.calls, [{ name: "search_library", target: "trees", status: "done" }]);
  assert.deepEqual(record.usage, { input: 10, output: 4 });
});

test("a failed sub-agent throws with its record", async () => {
  await assert.rejects(
    runSubagent({ task: "x" }, { loop: async () => ({ success: false, error: "quota" }), loopParams: {} }),
    (e) => e.record.status === "failed" && e.record.error === "quota",
  );
});

test("extractImageRefs reads markdown, HTML and image fields, skipping audio and video", () => {
  const refs = extractImageRefs({ q: "![a](a.png) ![video](v.mp4)", blocks: ['<img src="b.jpg">'], image: "c.webp", src: "d.mp3" });
  assert.deepEqual(refs, ["a.png", "b.jpg", "c.webp"]);
});

test("pickImage selects by 1-based index and reports missing images", async () => {
  const { view } = await pickImage({ source: "quiz", index: 2 }, [{ src: "a" }, { src: "b", label: "Q" }], { convert: async (s) => s });
  assert.deepEqual(view, { source: "quiz", label: "Q", src: "b", index: 2, total: 2 });
  await assert.rejects(pickImage({ source: "lesson" }, []), /No images/);
});

test("images follow their tool results, for the current turn only", () => {
  const tool = (src) => ({ role: "tool", content: "ok", imageView: { src } });
  const wire = toWireWithImages([
    { role: "user", content: "1" }, tool("data:image/jpeg;base64,OLD"),
    { role: "user", content: "2" }, tool("data:image/jpeg;base64,AAA"), tool("data:image/png;base64,BBB"),
  ]);
  assert.equal(wire.length, 6);
  assert.deepEqual(wire[5].attachments.map((a) => a.base64), ["AAA", "BBB"]);
});

test("card data survives persistence; question records keep custom and skipped answers", () => {
  const record = buildAskRecord({ questions: [{ question: "q", type: "single", options: ["a"] }] }, [{ chosen: ["mine"], custom: "mine" }]);
  assert.equal(record.items[0].custom, "mine");
  assert.deepEqual(buildAskRecord({ questions: [{ question: "q" }] }, [], "skipped").items[0].chosen, []);
  const [saved] = toPersistedMessages([{ role: "tool", content: "x", askRecord: record, subagent: { status: "done" }, imageView: { src: "s" } }]);
  assert.deepEqual([saved.askRecord, saved.subagent.status, saved.imageView.src], [record, "done", "s"]);
});
