import test from "node:test";
import assert from "node:assert/strict";
import { summarizeMoveResults, summarizeRefresh, collectFreshYoutube, chunk } from "../public/src/features/home/admin-bulk-model.js";

test("summarizeMoveResults says how many moved and why the others did not", () => {
  const all = summarizeMoveResults([{ id: "a", ok: true }, { id: "b", ok: true }]);
  assert.equal(all.type, "success");
  const some = summarizeMoveResults([
    { id: "a", ok: true },
    { id: "b", ok: false, error: "يوجد درس آخر بهذا الاسم في المكان الوجهة." },
    { id: "c", ok: false, error: "يوجد درس آخر بهذا الاسم في المكان الوجهة." },
  ]);
  assert.equal(some.type, "warning");
  assert.match(some.message, /تم نقل 1 من 3/);
  assert.match(some.message, /\(2\)/);
  assert.equal(summarizeMoveResults([{ id: "a", ok: false, error: "x." }]).type, "error");
});

test("summarizeRefresh lists updated, unavailable, restored and failed", () => {
  assert.equal(summarizeRefresh({ updated: 3, unavailable: 1, restored: 2, failed: 4 }), "تم تحديث 3 · أصبح غير متاح 1 · أُعيد توفره 2 · فشل 4");
});

test("collectFreshYoutube batches videos by 50, flags missing ones, and never sends failed fetches", async () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ id: `r${i}`, kind: "video", youtubeId: `v${i}` }));
  rows.push({ id: "p1", kind: "playlist", playlistId: "PL1" }, { id: "p2", kind: "playlist", playlistId: "PL2" }, { id: "p3", kind: "playlist", playlistId: "PL3" });
  const calls = [];
  const getJson = async (q) => {
    calls.push(q);
    if (q.action === "video") {
      const ids = q.ids.split(",");
      if (ids.includes("v60")) return { ok: false, status: 429, body: { code: "quota" } }; // whole 2nd batch fails
      return { ok: true, status: 200, body: { items: ids.filter((id) => id !== "v1").map((id) => ({ videoId: id, title: id })), missing: ["v1"] } };
    }
    if (q.id === "PL1") return { ok: true, status: 200, body: { playlist: { title: "L", channelTitle: "c" }, items: [{ thumbnailUrl: "t" }] } };
    if (q.id === "PL2") return { ok: false, status: 404, body: { code: "not_found" } };
    return { ok: false, status: 502, body: { code: "upstream" } };
  };
  const { items, failed } = await collectFreshYoutube(rows, getJson);
  const videoCalls = calls.filter((c) => c.action === "video");
  assert.deepEqual(videoCalls.map((c) => c.ids.split(",").length), [50, 50, 20]);
  assert.equal(failed.length, 50 + 1, "the failed batch and the failed playlist");
  assert.ok(failed.includes("p3") && failed.includes("r60"));
  assert.deepEqual(items.find((i) => i.id === "r1"), { id: "r1", state: "missing" });
  assert.equal(items.find((i) => i.id === "r0").state, "ok");
  assert.equal(items.find((i) => i.id === "p1").meta.thumbnailUrl, "t");
  assert.equal(items.find((i) => i.id === "p2").state, "missing");
  assert.equal(items.some((i) => i.id === "p3"), false);
  assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]]);
});
