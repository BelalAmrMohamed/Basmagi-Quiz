import test from "node:test";
import assert from "node:assert/strict";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { handleResultVideoAction, cleanResultVideoFields, RESULT_VIDEO_ACTIONS, RESULT_VIDEO_LIMITS } from "../api/_resultVideos.js";
import { AUDIT_ACTIONS } from "../api/_audit.js";

const OWNER = { isOwner: true, email: "Dev@x.com" };
const ADMIN = { isOwner: false, email: "mod@x.com" };
const MB = 1024 * 1024;
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

function setup({ files = {}, reserveOk = true } = {}) {
  const db = makeFakeDb({
    rpc: {
      storage_reserve: (args, st) => {
        if (!reserveOk) return { data: { ok: false, reason: "cap" }, error: null };
        (st.tables.storage_objects ||= []).push({ bucket: args.p_bucket, path: args.p_path, size: args.p_size });
        return { data: { ok: true }, error: null };
      },
      storage_release: () => ({ data: null, error: null }),
    },
  });
  db.storage = {
    from: () => ({
      remove: async (p) => { db.state.removed.push(...p); return { error: null }; },
      list: async (id) => ({ data: files[id] || [], error: null }),
      createSignedUploadUrl: async (path) => ({ data: { token: `tok:${path}` }, error: null }),
    }),
  };
  const run = async (action, body, payload = OWNER) => {
    const res = makeRes();
    await handleResultVideoAction({ body }, res, action, "admin-1", db, payload);
    return res;
  };
  return { db, run };
}

const fields = { theme: "quran", title: " عنوان ", credit: " ", minPct: 70, maxPct: 89 };
const prep = { videoSize: 2 * MB, videoMime: "video/mp4", posterSize: 40 * 1024, posterMime: "image/webp" };
const filesFor = (id, v = 2 * MB, p = 40 * 1024) => ({ [id]: [{ name: "video.mp4", metadata: { size: v } }, { name: "poster.webp", metadata: { size: p } }] });

test("all actions are registered and audited", () => {
  assert.equal(RESULT_VIDEO_ACTIONS.size, 5);
  for (const a of ["result_video_add", "result_video_update", "result_video_delete"]) assert.ok(AUDIT_ACTIONS.includes(a));
});

test("cleanResultVideoFields validates and normalises", () => {
  assert.deepEqual(cleanResultVideoFields(fields).value, { theme: "quran", title: "عنوان", credit: null, min_pct: 70, max_pct: 89 });
  for (const bad of [
    { ...fields, theme: "x" }, { ...fields, title: "  " }, { ...fields, title: "t".repeat(121) },
    { ...fields, credit: "c".repeat(201) }, { ...fields, minPct: 90, maxPct: 10 }, { ...fields, minPct: -1 },
    { ...fields, maxPct: 101 }, { ...fields, minPct: 1.5 }, { ...fields, minPct: "a" },
  ]) assert.ok(cleanResultVideoFields(bad).error, JSON.stringify(bad));
  assert.deepEqual(cleanResultVideoFields({ enabled: false }, { partial: true }).value, { enabled: false });
  assert.ok(cleanResultVideoFields({ enabled: "yes" }, { partial: true }).error);
});

test("developer only: a scoped admin gets 403 on every action", async () => {
  const { run, db } = setup();
  for (const a of RESULT_VIDEO_ACTIONS) assert.equal((await run(a, {}, ADMIN)).statusCode, 403, a);
  assert.equal(db.state.rpcCalls.length, 0);
  assert.equal((await run("result-video-list", {}, null)).statusCode, 403);
});

test("prepare: rejects oversize, wrong mime, and a full quota; accepts a good request", async () => {
  const { run, db } = setup();
  assert.equal((await run("result-video-prepare", { ...prep, videoSize: 7 * MB })).statusCode, 413);
  assert.equal((await run("result-video-prepare", { ...prep, posterSize: 600 * 1024 })).statusCode, 413);
  assert.equal((await run("result-video-prepare", { ...prep, videoSize: 0 })).statusCode, 413);
  assert.equal((await run("result-video-prepare", { ...prep, videoMime: "video/webm" })).statusCode, 400);
  assert.equal((await run("result-video-prepare", { ...prep, posterMime: "image/png" })).statusCode, 400);
  assert.equal(db.state.rpcCalls.length, 0, "nothing reserved for rejected requests");
  const ok = await run("result-video-prepare", prep);
  assert.equal(ok.statusCode, 200);
  assert.match(ok.body.id, /^[0-9a-f-]{36}$/);
  assert.equal(ok.body.video.path, `${ok.body.id}/video.mp4`);
  assert.equal(ok.body.poster.path, `${ok.body.id}/poster.webp`);
  assert.ok(ok.body.video.token && ok.body.poster.token);
  const reserved = db.state.rpcCalls.filter((c) => c.fn === "storage_reserve").map((c) => [c.args.p_bucket, c.args.p_kind]);
  assert.deepEqual(reserved, [["result-videos", "video"], ["result-videos", "image"]]);

  const full = setup({ reserveOk: false });
  const res = await full.run("result-video-prepare", prep);
  assert.equal(res.statusCode, 413);
});

test("save: verifies stored files, inserts the row, writes the audit entry", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const { run, db } = setup({ files: filesFor(id) });
  await run("result-video-prepare", prep); // seed unrelated reservation, ignored
  db.state.tables.storage_objects = [
    { bucket: "result-videos", path: `${id}/video.mp4`, size: 2 * MB },
    { bucket: "result-videos", path: `${id}/poster.webp`, size: 40 * 1024 },
  ];
  const res = await run("result-video-save", { id, ...fields, durationSec: 12.345 });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const row = db.state.tables.result_videos[0];
  assert.equal(row.id, id);
  assert.equal(row.video_path, `${id}/video.mp4`);
  assert.equal(row.size_bytes, 2 * MB, "size comes from storage, not from the client");
  assert.equal(row.duration_sec, 12.35);
  assert.equal(row.enabled, true);
  assert.equal(row.created_by, "Dev@x.com");
  assert.equal(db.state.tables.admin_audit_log[0].action, "result_video_add");
});

test("save: missing files, over-reservation, bad fields and bad duration are rejected and cleaned up", async () => {
  await quiet(async () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const reservation = (v, p) => [
      { bucket: "result-videos", path: `${id}/video.mp4`, size: v },
      { bucket: "result-videos", path: `${id}/poster.webp`, size: p },
    ];
    // nothing uploaded
    let t = setup();
    t.db.state.tables.storage_objects = reservation(2 * MB, 40 * 1024);
    assert.equal((await t.run("result-video-save", { id, ...fields, durationSec: 10 })).statusCode, 400);
    assert.deepEqual(t.db.state.removed.sort(), [`${id}/poster.webp`, `${id}/video.mp4`]);
    assert.equal(t.db.state.tables.result_videos?.length || 0, 0);
    // uploaded more than reserved
    t = setup({ files: filesFor(id, 5 * MB) });
    t.db.state.tables.storage_objects = reservation(2 * MB, 40 * 1024);
    assert.equal((await t.run("result-video-save", { id, ...fields, durationSec: 10 })).statusCode, 400);
    // over the hard cap even if "reserved"
    t = setup({ files: filesFor(id, 7 * MB) });
    t.db.state.tables.storage_objects = reservation(8 * MB, 40 * 1024);
    assert.equal((await t.run("result-video-save", { id, ...fields, durationSec: 10 })).statusCode, 400);
    // invalid fields / duration / id
    t = setup({ files: filesFor(id) });
    t.db.state.tables.storage_objects = reservation(2 * MB, 40 * 1024);
    assert.equal((await t.run("result-video-save", { id, ...fields, theme: "nope", durationSec: 10 })).statusCode, 400);
    assert.equal((await t.run("result-video-save", { id, ...fields, durationSec: RESULT_VIDEO_LIMITS.maxDurationSec + 5 })).statusCode, 400);
    assert.equal((await t.run("result-video-save", { id: "../x", ...fields, durationSec: 10 })).statusCode, 400);
  });
});

test("update changes only what is sent; unknown id is 404; invalid values are 400", async () => {
  const id = "33333333-3333-4333-8333-333333333333";
  const { run, db } = setup();
  db.state.tables.result_videos = [{ id, title: "old", theme: "dawah", min_pct: 50, max_pct: 69, enabled: true, credit: null }];
  const off = await run("result-video-update", { id, enabled: false });
  assert.equal(off.statusCode, 200);
  assert.equal(db.state.tables.result_videos[0].enabled, false);
  assert.equal(db.state.tables.result_videos[0].title, "old");
  const range = await run("result-video-update", { id, minPct: 0, maxPct: 100, title: "new" });
  assert.equal(range.statusCode, 200);
  assert.deepEqual([db.state.tables.result_videos[0].min_pct, db.state.tables.result_videos[0].max_pct, db.state.tables.result_videos[0].title], [0, 100, "new"]);
  assert.equal((await run("result-video-update", { id, minPct: 80, maxPct: 10 })).statusCode, 400);
  assert.equal((await run("result-video-update", { id })).statusCode, 400);
  assert.equal((await run("result-video-update", { id: "44444444-4444-4444-8444-444444444444", enabled: true })).statusCode, 404);
  assert.deepEqual(db.state.tables.admin_audit_log.map((r) => r.action), ["result_video_update", "result_video_update"]);
});

test("delete removes the row, both files and the reservation, and audits", async () => {
  const id = "55555555-5555-4555-8555-555555555555";
  const { run, db } = setup();
  db.state.tables.result_videos = [{ id, title: "gone", theme: "quran" }];
  const res = await run("result-video-delete", { id });
  assert.equal(res.statusCode, 200);
  assert.equal(db.state.tables.result_videos.length, 0);
  assert.deepEqual(db.state.removed.sort(), [`${id}/poster.webp`, `${id}/video.mp4`]);
  assert.ok(db.state.rpcCalls.some((c) => c.fn === "storage_release" && c.args.p_bucket === "result-videos"));
  assert.equal(db.state.tables.admin_audit_log[0].action, "result_video_delete");
  assert.equal((await run("result-video-delete", { id })).statusCode, 404);
});

test("list returns every row (including disabled) plus limits", async () => {
  const { run, db } = setup();
  db.state.tables.result_videos = [
    { id: "a", enabled: true, created_at: "2026-01-01" }, { id: "b", enabled: false, created_at: "2026-01-02" },
  ];
  const res = await run("result-video-list", {});
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.videos.map((v) => v.id), ["b", "a"]);
  assert.equal(res.body.limits.maxVideoBytes, 6 * MB);
});

test("a database failure gives a generic 500, not the raw error", async () => {
  await quiet(async () => {
    const { run, db } = setup();
    db.state.failTables.add("result_videos");
    const res = await run("result-video-list", {});
    assert.equal(res.statusCode, 500);
    assert.doesNotMatch(JSON.stringify(res.body), /fail: result_videos/);
  });
});
