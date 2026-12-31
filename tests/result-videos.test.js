import test from "node:test";
import assert from "node:assert/strict";
import { RESULT_VIDEO_THEMES, defaultPrefs, normalizePrefs, readPrefs, writePrefs, hashSeed, attemptSeed, pickResultVideo, bandCoverage, PREFS_KEY } from "../public/src/shared/result-video-pick.js";
import { fitSize, videoBitrateFor, COMPRESS_LIMITS, MB } from "../public/src/features/control/result-video-compress.js";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { handleResultVideoAction, cleanResultVideoFields, RESULT_VIDEO_ACTIONS, RESULT_VIDEO_LIMITS } from "../api/_resultVideos.js";
import { AUDIT_ACTIONS } from "../api/_audit.js";

// ── result-video-pick ──
{
const vid = (id, theme, min, max) => ({ id, theme, min_pct: min, max_pct: max, enabled: true });
const memStorage = (init = {}) => {
  const m = { ...init };
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m };
};

test("defaults: everything on; malformed input falls back to on", () => {
  const d = defaultPrefs();
  assert.equal(d.enabled, true);
  assert.deepEqual(Object.keys(d.themes).sort(), RESULT_VIDEO_THEMES.map((t) => t.id).sort());
  assert.ok(Object.values(d.themes).every((v) => v === true));
  for (const bad of [null, undefined, 5, "x", [], { themes: 3 }, { enabled: "no" }]) assert.deepEqual(normalizePrefs(bad), d);
});

test("normalizePrefs keeps only explicit false and ignores unknown themes", () => {
  const p = normalizePrefs({ enabled: false, themes: { quran: false, ghost: false, dawah: "x" } });
  assert.equal(p.enabled, false);
  assert.equal(p.themes.quran, false);
  assert.equal(p.themes.dawah, true);
  assert.equal("ghost" in p.themes, false);
});

test("prefs round-trip through storage; broken storage never throws", () => {
  const s = memStorage();
  assert.deepEqual(readPrefs(s), defaultPrefs());
  assert.equal(writePrefs({ enabled: true, themes: { meme_negative: false } }, s), true);
  assert.equal(readPrefs(s).themes.meme_negative, false);
  assert.equal(readPrefs(memStorage({ [PREFS_KEY]: "{not json" })).enabled, true);
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.deepEqual(readPrefs(broken), defaultPrefs());
  assert.equal(writePrefs(defaultPrefs(), broken), false);
});

test("hashSeed is stable and spreads", () => {
  assert.equal(hashSeed("a|b"), hashSeed("a|b"));
  assert.notEqual(hashSeed("a|b"), hashSeed("a|c"));
  assert.ok(Number.isInteger(hashSeed("")) && hashSeed("") >= 0);
});

test("attemptSeed: same attempt same seed, different attempt different seed", () => {
  const r = { examId: "e1", timeElapsed: 90, score: 7, total: 10, userAnswers: [1, 2, 3] };
  assert.equal(attemptSeed(r), attemptSeed({ ...r }));
  assert.notEqual(attemptSeed(r), attemptSeed({ ...r, userAnswers: [1, 2, 4] }));
  assert.doesNotThrow(() => attemptSeed(null));
});

test("pick: only videos whose range contains the score, boundaries inclusive", () => {
  const vs = [vid("a", "meme_negative", 0, 49), vid("b", "dawah", 50, 69), vid("c", "meme_positive", 70, 100)];
  const at = (pct) => pickResultVideo(vs, pct, defaultPrefs(), "s")?.id;
  assert.equal(at(0), "a");
  assert.equal(at(49), "a");
  assert.equal(at(50), "b");
  assert.equal(at(69), "b");
  assert.equal(at(70), "c");
  assert.equal(at(100), "c");
  assert.equal(at(49.6), "b", "rounds like the hero percentage");
});

test("pick: clamps out-of-range and rejects non-numbers", () => {
  const vs = [vid("a", "meme_negative", 0, 100)];
  assert.equal(pickResultVideo(vs, -5, defaultPrefs(), "s")?.id, "a");
  assert.equal(pickResultVideo(vs, 250, defaultPrefs(), "s")?.id, "a");
  assert.equal(pickResultVideo(vs, NaN, defaultPrefs(), "s"), null);
  assert.equal(pickResultVideo(vs, undefined, defaultPrefs(), "s"), null);
});

test("pick: master switch and theme switches are respected", () => {
  const vs = [vid("q", "quran", 0, 100), vid("m", "meme_positive", 0, 100)];
  assert.equal(pickResultVideo(vs, 80, { enabled: false }, "s"), null);
  const noQuran = { enabled: true, themes: { quran: false } };
  for (let i = 0; i < 20; i++) assert.equal(pickResultVideo(vs, 80, noQuran, `seed${i}`).id, "m");
  const none = { enabled: true, themes: { quran: false, meme_positive: false } };
  assert.equal(pickResultVideo(vs, 80, none, "s"), null);
});

test("pick: stable per seed regardless of input order, and varies across seeds", () => {
  const vs = ["a", "b", "c", "d"].map((id) => vid(id, "meme_positive", 0, 100));
  const first = pickResultVideo(vs, 90, defaultPrefs(), "attempt-1").id;
  assert.equal(pickResultVideo([...vs].reverse(), 90, defaultPrefs(), "attempt-1").id, first);
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(pickResultVideo(vs, 90, defaultPrefs(), `attempt-${i}`).id);
  assert.equal(seen.size, 4, "every matching video gets picked sometimes");
});

test("pick: empty / bad lists give null", () => {
  assert.equal(pickResultVideo([], 50, defaultPrefs(), "s"), null);
  assert.equal(pickResultVideo(null, 50, defaultPrefs(), "s"), null);
  assert.equal(pickResultVideo([null, undefined], 50, defaultPrefs(), "s"), null);
});

test("bandCoverage counts enabled videos overlapping each band", () => {
  const vs = [vid("a", "meme_positive", 70, 100), vid("b", "quran", 70, 89), { ...vid("c", "dawah", 50, 69), enabled: false }];
  const cov = Object.fromEntries(bandCoverage(vs).map((b) => [`${b.min}-${b.max}`, b.count]));
  assert.deepEqual(cov, { "0-49": 0, "50-69": 0, "70-89": 2, "90-100": 1 });
});

test("compress helpers: fitSize keeps aspect, even numbers, never upscales", () => {
  assert.deepEqual(fitSize(1920, 1080), { width: 854, height: 480 });
  assert.deepEqual(fitSize(1080, 1920), { width: 480, height: 854 });
  assert.deepEqual(fitSize(320, 240), { width: 320, height: 240 });
  for (const [w, h] of [[1279, 721], [1001, 1999], [333, 777]]) {
    const o = fitSize(w, h);
    assert.ok(o.width % 2 === 0 && o.height % 2 === 0);
    assert.ok(Math.min(o.width, o.height) <= COMPRESS_LIMITS.shortSide && Math.max(o.width, o.height) <= COMPRESS_LIMITS.longSide);
  }
});

test("compress helpers: bitrate budget lands near the target and has a floor", () => {
  const d = 20;
  const bits = (videoBitrateFor(d) + COMPRESS_LIMITS.audioBps) * d;
  assert.ok(bits / 8 <= COMPRESS_LIMITS.targetBytes, "audio + video stays under the target");
  assert.ok(bits / 8 > COMPRESS_LIMITS.targetBytes * 0.85);
  assert.equal(videoBitrateFor(30, 100), 60000);
  assert.ok(COMPRESS_LIMITS.maxBytes === 6 * MB && COMPRESS_LIMITS.targetBytes < COMPRESS_LIMITS.acceptBytes);
});
}

// ── result-videos-api ──
{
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
}
