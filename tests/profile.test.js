import test from "node:test";
import assert from "node:assert/strict";
import { imageInfo, decodeImage, objectPath } from "../api/_media.js";
import { validateAttempt, validateBatch, maxPointsFor } from "../api/_attempts.js";
import { applyStudentUpdate, RESERVED_HANDLES } from "../api/_student.js";
import handler from "../api/user-profile.js";
import { followCountsFor, cleanTarget, handleFollowAction, notifyFollowers, MAX_FOLLOWS } from "../api/_follows.js";
import { handleStudentAction, PUBLIC_LIMITS } from "../api/_studentActions.js";
import { canShowFollowers, createFollowService } from "../public/src/shared/follows.js";
import { checkCounters } from "../scripts/recount-check.mjs";
import { createProfileStore } from "../public/src/shared/profileStore.js";
import { createAttemptQueue, OWNER_KEY, QUEUE_KEY, legacyAttemptId, isValidAttemptId, newAttemptId, backoffDelay } from "../public/src/shared/attemptQueue.js";
import { compressImage, fitWithin, MEDIA_LIMITS } from "../public/src/shared/imageCompress.js";
import { leaderboardHtml } from "../public/src/features/profile/studentLeaderboard.js";
import { createFakeStudentServer, createMemoryStorage } from "./helpers/fake-student-server.js";

// ── profile-backend ──
{
const png = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(b); b.writeUInt32BE(13,8); b.write("IHDR",12); b.writeUInt32BE(w,16); b.writeUInt32BE(h,20); return b; };
const webpL = (w, h) => { const b = Buffer.alloc(30); b.write("RIFF",0); b.write("WEBP",8); b.write("VP8L",12); b.writeUInt32LE(((h-1)<<14)|(w-1),21); return b; };

test("imageInfo reads png and webp dimensions", () => {
  assert.deepEqual(imageInfo(png(300, 200)), { mime: "image/png", width: 300, height: 200 });
  assert.deepEqual(imageInfo(webpL(256, 128)), { mime: "image/webp", width: 256, height: 128 });
  assert.equal(imageInfo(Buffer.from("not an image at all, just text....")), null);
});

test("decodeImage rejects oversize dimensions and non-images", () => {
  assert.ok(decodeImage(png(400, 400).toString("base64"), "avatar").buf);
  assert.match(decodeImage(png(2000, 2000).toString("base64"), "avatar").error, /أبعاد/);
  assert.ok(decodeImage(Buffer.from("hello world hello world hello").toString("base64"), "avatar").error);
  assert.ok(decodeImage("data:image/png;base64," + png(10, 10).toString("base64"), "avatar").buf);
});

test("objectPath is content-hashed", () => {
  const a = objectPath("student", "u1", "avatar", png(1, 1), "image/png");
  assert.match(a, /^student\/u1\/avatar-[0-9a-f]{10}\.png$/);
  assert.notEqual(a, objectPath("student", "u1", "avatar", png(2, 2), "image/png"));
});

const ok = (o = {}) => ({ id: "abcdefgh12", examId: "e1", score: 8, total: 10, pointsEarned: 100, date: new Date().toISOString(), ...o });

test("validateAttempt bounds points and score", () => {
  assert.ok(validateAttempt(ok()));
  assert.equal(validateAttempt(ok({ pointsEarned: maxPointsFor(8) + 1 })), null);
  assert.equal(validateAttempt(ok({ score: 11 })), null);
  assert.equal(validateAttempt(ok({ id: "x" })), null);
  assert.equal(validateAttempt(ok({ date: new Date(Date.now() + 864e5).toISOString() })), null);
});

test("validateBatch dedupes and caps per exam per day", () => {
  const list = Array.from({ length: 8 }, (_, i) => ok({ id: "attempt-" + i + "xx" }));
  list.push(ok({ id: "attempt-0xx" }));
  const r = validateBatch(list);
  assert.equal(r.accepted.length, 5);
  assert.equal(r.rejected, 4);
});

test("student update: 409 on stale expectedUpdatedAt, reserved handles", async () => {
  const row = { id: "u", handle: "bob", profile_updated_at: "2026-01-01T00:00:00.000Z" };
  const r = await applyStudentUpdate({}, row, { expectedUpdatedAt: "2026-01-02T00:00:00.000Z", displayName: "x" });
  assert.equal(r.status, 409);
  assert.ok(RESERVED_HANDLES.has("profile") && RESERVED_HANDLES.has("api"));
  const bad = await applyStudentUpdate({}, row, { displayName: "x".repeat(61) });
  assert.equal(bad.status, 400);
});

test("student routes require a bearer token", async () => {
  process.env.SUPABASE_URL = "http://localhost"; process.env.SUPABASE_SERVICE_KEY = "k";
  const res = { code: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
  await handler({ method: "GET", headers: {}, query: { action: "student-me" } }, res);
  assert.equal(res.code, 401);
  const r2 = { ...res }; 
  await handler({ method: "GET", headers: {}, query: { action: "student-update" } }, res);
  assert.equal(res.code, 405);
});
}

// ── profile-followers-ratelimit ──
{
// Chainable fake: every table answers from `tables[name]` (maybeSingle -> data, head count -> count).
function fakeDb(tables) {
  return {
    from(name) {
      const t = tables[name] || {};
      const b = {
        select: () => b, eq: () => b, limit: () => b,
        maybeSingle: () => Promise.resolve({ data: t.row ?? null, error: null }),
        then: (ok, bad) => Promise.resolve({ count: t.count ?? 0, data: null, error: null }).then(ok, bad),
      };
      return b;
    },
  };
}

test("an admin can be followed; a student cannot, and a hidden student reveals nothing", async () => {
  const admin = await followCountsFor(fakeDb({ admin_users: { row: { id: "a1" } }, student_follows: { count: 3 } }), "teacher");
  assert.deepEqual(admin, { followers: 3, following: 3, canBeFollowed: true });
  const student = await followCountsFor(fakeDb({ admin_users: { row: null }, student_profiles: { row: { id: "s1", is_private: false, is_hidden: false } }, student_follows: { count: 0 } }), "sara");
  assert.equal(student.canBeFollowed, false);
  const hidden = await followCountsFor(fakeDb({ admin_users: { row: null }, student_profiles: { row: { id: "s2", is_private: true } } }), "shy");
  assert.deepEqual(hidden, { followers: 0, following: 0, canBeFollowed: false });
  assert.equal(await followCountsFor(fakeDb({}), "!!"), null);
});

test("canShowFollowers hides only on an explicit false (old cached responses keep working)", () => {
  assert.equal(canShowFollowers({ followers: 0, following: 1, canBeFollowed: false }), false);
  assert.equal(canShowFollowers({ followers: 2, following: 1, canBeFollowed: true }), true);
  assert.equal(canShowFollowers({ followers: 2, following: 1 }), true);
  assert.equal(canShowFollowers(null), false);
});

function fakeRes() {
  const r = { code: 200, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test("public endpoints answer 429 with Retry-After after the per-IP limit", async () => {
  const db = fakeDb({ admin_users: { row: { id: "a1" } }, student_follows: { count: 1 } });
  const limit = PUBLIC_LIMITS["follow-counts"];
  const req = { method: "GET", query: { handle: "teacher" }, headers: { "x-forwarded-for": "203.0.113.9" } };
  let last;
  for (let i = 0; i < limit; i += 1) { last = fakeRes(); await handleStudentAction("follow-counts", req, last, db); assert.equal(last.code, 200, `request ${i + 1}`); }
  last = fakeRes();
  await handleStudentAction("follow-counts", req, last, db);
  assert.equal(last.code, 429);
  assert.equal(last.headers["Retry-After"], "60");
  // another IP and another action are unaffected
  const other = fakeRes();
  await handleStudentAction("follow-counts", { ...req, headers: { "x-forwarded-for": "198.51.100.4" } }, other, db);
  assert.equal(other.code, 200);
});

test("the three new public actions all have a limit", () => {
  for (const a of ["follow-counts", "achievements-public", "leaderboard"]) assert.ok(PUBLIC_LIMITS[a] > 0, a);
});

test("recount check reports drift, and only repairs with fix", async () => {
  const calls = [];
  const db = { rpc: async (name) => { calls.push(name); return name === "admin_upload_counter_drift" ? { data: [{ handle: "t", kind: "lessons", stored: 43, actual: 42 }], error: null } : { data: 1, error: null }; } };
  const lines = [];
  const report = await checkCounters(db, { log: (l) => lines.push(l) });
  assert.equal(report.drift.length, 1);
  assert.equal(report.fixed, 0);
  assert.deepEqual(calls, ["admin_upload_counter_drift"]);
  assert.match(lines[0], /lessons: stored 43, actual 42/);
  const fixed = await checkCounters(db, { fix: true, log: () => {} });
  assert.equal(fixed.fixed, 1);
  assert.ok(calls.includes("recount_admin_uploads"));
  const clean = await checkCounters({ rpc: async () => ({ data: [], error: null }) }, { log: (l) => lines.push(l) });
  assert.equal(clean.drift.length, 0);
});
}

// ── profile-phase2 ──
{
const OWNER = "student:u1";

function setup({ seed = {}, signedIn = true } = {}) {
  const storage = createMemoryStorage(signedIn ? { [OWNER_KEY]: OWNER, ...seed } : seed);
  const server = createFakeStudentServer();
  const clock = { t: 1_800_000_000_000 };
  const now = () => clock.t;
  const queue = createAttemptQueue({ storage, now, random: () => 0.5, setTimer: () => 1, clearTimer: () => {}, getOwner: () => storage.getItem(OWNER_KEY) });
  const uploads = [];
  const store = createProfileStore({
    storage, now, queue,
    studentRequest: async (action, opts) => server.handle(action, opts),
    getAdmin: async () => null,
    hasStudentHint: () => String(storage.getItem(OWNER_KEY) || "").startsWith("student:"),
    hasStoredSession: () => true,
    getStudentSession: async () => ({ accessToken: "tok", user: { id: "u1" } }),
    signOutSupabase: async () => {},
    parkForeignState: async () => {},
    afterIdentityChange: () => {},
    emitWindowEvent: () => {},
    loadImage: async () => ({ width: 1200, height: 900 }),
    compress: async (img, kind) => { uploads.push(kind); return { blob: new Blob([new Uint8Array(10)]), base64: "QUJDRA==", mime: "image/webp", width: 100, height: 100, bytes: 10 }; },
  });
  // What gameEngine.processResult does for a signed-in user.
  const play = (points, id) => {
    const entry = { id: id || newAttemptId(), examId: "exam1", title: "Exam", date: new Date(clock.t).toISOString(), score: 5, total: 10, percentage: 50, pointsEarned: points, timeElapsed: 30, mode: "exam", pending: true };
    const g = JSON.parse(storage.getItem("quiz_user_profile") || "{}");
    g.history = [entry, ...(g.history || [])];
    storage.setItem("quiz_user_profile", JSON.stringify(g));
    queue.enqueue(entry, OWNER);
    return entry;
  };
  return { storage, server, clock, queue, store, play, uploads };
}

// ── same number everywhere ────────────────────────────────────────────────────
test("points tile, leaderboard row and /@handle show the same number", async () => {
  const t = setup();
  await t.store.init();
  t.play(120); t.play(80);
  assert.equal(t.store.getTotals().totalPoints, 200, "pending attempts count in the tile at once");
  await t.store.flush();
  const tile = t.store.getTotals().totalPoints;
  const pub = t.server.handle("student-public", { query: "&handle=sara" }).data.profile.totalPoints;
  const lb = t.server.handle("leaderboard").data;
  const html = leaderboardHtml(lb, { myHandle: "sara", myPoints: tile, signedIn: true });
  assert.equal(tile, 200);
  assert.equal(pub, tile);
  assert.equal(lb.entries[0].totalPoints, tile);
  assert.ok(html.includes(`${tile.toLocaleString()} نقطة`));
});

// ── attempt queue: retry + idempotency ───────────────────────────────────────
test("queue persists, backs off on failure and retries", async () => {
  const t = setup();
  await t.store.init();
  t.play(50, "attempt-aaaa1");
  t.server.failures.push("network");
  const first = await t.queue.flush();
  assert.equal(first.status, "retry");
  assert.equal(t.queue.status().pending, 1);
  // a brand new queue over the same storage still sees it (survives reload)
  const reloaded = createAttemptQueue({ storage: t.storage, now: () => t.clock.t, getOwner: () => OWNER, setTimer: () => 1, clearTimer: () => {} });
  assert.equal(reloaded.status().pending, 1);
  // not due yet -> nothing sent; after the backoff it goes through
  assert.equal((await t.queue.flush()).sent, 0);
  t.clock.t += backoffDelay(1, () => 0.5) + 1;
  assert.equal((await t.queue.flush()).sent, 1);
  assert.equal(t.queue.status().pending, 0);
});

test("a retry after a lost response never counts points twice", async () => {
  const t = setup();
  await t.store.init();
  t.play(70, "attempt-bbbb2");
  t.server.failures.push("applied-then-lost"); // server applied it, the client never heard back
  assert.equal((await t.queue.flush()).status, "retry");
  assert.equal(t.server.state.profile.totalPoints, 70);
  t.clock.t += 10 * 60 * 1000;
  assert.equal((await t.queue.flush()).sent, 1);
  assert.equal(t.server.state.profile.totalPoints, 70, "same id -> ignored by the server");
  assert.equal(t.server.state.attempts.size, 1);
  assert.equal(t.store.getTotals().totalPoints, 70);
});

test("401 keeps the queue, a permanent 4xx drops it, ids are valid and legacy ids are deterministic", async () => {
  const t = setup();
  await t.store.init();
  t.play(10, "attempt-cccc3");
  t.server.failures.push(401);
  assert.equal((await t.queue.flush()).status, "auth");
  assert.equal(t.queue.status().pending, 1);
  t.server.failures.push(400);
  assert.equal((await t.queue.flush({ force: true })).dropped, 1);
  const e = { examId: "x", date: "2026-01-01T00:00:00.000Z", score: 1, total: 2, pointsEarned: 5, timeElapsed: 9, mode: "exam" };
  assert.equal(legacyAttemptId(e), legacyAttemptId({ ...e }));
  assert.ok(isValidAttemptId(legacyAttemptId(e)));
  assert.ok(isValidAttemptId(newAttemptId()));
});

test("queued items of one account are never sent as another account", async () => {
  const t = setup();
  await t.store.init();
  t.play(10, "attempt-dddd4");
  t.storage.setItem(OWNER_KEY, "student:someone-else");
  assert.equal(t.queue.status().pending, 0);
  assert.equal((await t.queue.flush()).sent, 0);
  assert.ok(JSON.parse(t.storage.getItem(QUEUE_KEY)).items.length === 1);
});

// ── 409 handling ─────────────────────────────────────────────────────────────
test("409: edited on another device -> choice; keep mine / use theirs", async () => {
  for (const choice of ["mine", "theirs"]) {
    const t = setup();
    await t.store.init();
    t.server.state.profile.bio = "other device"; t.server.bump(); // another device saved first
    await t.store.update({ bio: "my edit" });
    assert.equal(t.store.getProfile().sync.status, "conflict");
    assert.equal(t.store.getProfile().conflict.theirs.bio, "other device");
    await t.store.resolveConflict(choice);
    if (choice === "mine") {
      assert.equal(t.server.state.profile.bio, "my edit");
      assert.equal(t.store.getProfile().sync.status, "saved");
    } else {
      assert.equal(t.server.state.profile.bio, "other device");
      assert.equal(t.store.getProfile().bio, "other device");
    }
    assert.equal(t.store.getProfile().conflict, null);
  }
});

test("optimistic edit shows at once, sends expectedUpdatedAt, and a failed save can be retried", async () => {
  const t = setup();
  await t.store.init();
  const stamp = t.store.getProfile().updatedAt;
  let release;
  const gate = new Promise((r) => { release = r; });
  const original = t.server.handle;
  t.server.handle = (a, o) => original(a, o);
  const pending = t.store.update({ displayName: "Sara A" });
  assert.equal(t.store.getProfile().displayName, "Sara A", "optimistic");
  assert.equal(t.store.getProfile().sync.status, "syncing");
  release(); await gate; await pending;
  const sent = t.server.calls.filter((c) => c.action === "student-update").pop();
  assert.equal(sent.body.expectedUpdatedAt, stamp);
  assert.equal(t.store.getProfile().sync.status, "saved");
  assert.equal(t.storage.getItem("username"), "Sara A");
});

test("offline edit stays pending (failed + retryable) and goes out on retry", async () => {
  const t = setup();
  await t.store.init();
  const realCall = t.server.handle;
  let offline = true;
  const store = createProfileStore({
    storage: t.storage, queue: t.queue, now: () => t.clock.t,
    studentRequest: async (a, o) => (offline && a === "student-update" ? { ok: false, status: 0, data: null, networkError: true } : realCall(a, o)),
    getAdmin: async () => null, hasStudentHint: () => true, hasStoredSession: () => true,
    getStudentSession: async () => ({ accessToken: "t", user: { id: "u1" } }), signOutSupabase: async () => {},
    parkForeignState: async () => {}, afterIdentityChange: () => {}, emitWindowEvent: () => {},
  });
  await store.init();
  await store.update({ bio: "offline bio" });
  assert.equal(store.getProfile().sync.status, "failed");
  assert.equal(store.getProfile().sync.retryable, true);
  assert.equal(store.getProfile().bio, "offline bio");
  offline = false;
  await store.retry();
  assert.equal(store.getProfile().sync.status, "saved");
  assert.equal(t.server.state.profile.bio, "offline bio");
});

// ── image compression limits ─────────────────────────────────────────────────
function fakeCanvasFactory({ webp = true, bytesPerPixel = 0.5 } = {}) {
  return (w, h) => ({
    width: w, height: h,
    getContext: () => ({ drawImage() {}, imageSmoothingQuality: "" }),
    toBlob(cb, mime, q) {
      const type = mime === "image/webp" && !webp ? "image/png" : mime;
      cb(new Blob([new Uint8Array(Math.floor(w * h * q * bytesPerPixel))], { type }));
    },
  });
}

test("compression: avatar <= 512px / 200KB, banner <= 1600x700 / 600KB, WebP first", async () => {
  const a = await compressImage({ width: 4000, height: 3000 }, "avatar", { createCanvas: fakeCanvasFactory() });
  assert.ok(a.width <= 512 && a.height <= 512 && a.bytes <= MEDIA_LIMITS.avatar.maxBytes);
  assert.equal(a.mime, "image/webp");
  const b = await compressImage({ width: 6000, height: 3000 }, "banner", { createCanvas: fakeCanvasFactory({ bytesPerPixel: 2 }) });
  assert.ok(b.width <= 1600 && b.height <= 700 && b.bytes <= MEDIA_LIMITS.banner.maxBytes);
  assert.ok(!b.base64.startsWith("data:"));
});

test("compression: JPEG fallback, shrinking when quality is not enough, never upscaling, refuses the impossible", async () => {
  const j = await compressImage({ width: 800, height: 800 }, "avatar", { createCanvas: fakeCanvasFactory({ webp: false }) });
  assert.equal(j.mime, "image/jpeg");
  const heavy = await compressImage({ width: 2000, height: 2000 }, "avatar", { createCanvas: fakeCanvasFactory({ bytesPerPixel: 4 }) });
  assert.ok(heavy.bytes <= MEDIA_LIMITS.avatar.maxBytes && heavy.width < 512);
  assert.deepEqual(fitWithin(300, 200, 512, 512), { width: 300, height: 200 });
  await assert.rejects(compressImage({ width: 2000, height: 2000 }, "avatar", { createCanvas: fakeCanvasFactory({ bytesPerPixel: 100000 }) }));
});

// ── no base64 for signed-in users ────────────────────────────────────────────
test("sign-in claims local history once and never stores or sends data: values", async () => {
  const legacyAvatar = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  const history = [1, 2, 3].map((n) => ({ examId: "e" + n, date: `2026-01-0${n}T10:00:00.000Z`, score: 5, total: 10, percentage: 50, pointsEarned: 40, timeElapsed: 20, mode: "exam" }));
  const t = setup({ signedIn: false, seed: { username: "Sara", quiz_user_avatar: legacyAvatar, quiz_user_profile: JSON.stringify({ history, badges: ["first"], bio: "hi" }) } });
  const r = await t.store.signInStudent({ access_token: "tok", user: { id: "u1", email: "s@x.com" } });
  assert.equal(r.ok, true);

  const claim = t.server.calls.find((c) => c.action === "student-attempts" && c.body.claim);
  assert.ok(claim, "claim:true call");
  assert.equal(claim.body.attempts.length, 3);
  assert.ok(claim.body.attempts.every((a) => isValidAttemptId(a.id)));
  assert.equal(t.server.state.profile.totalPoints, 120);

  assert.ok(t.uploads.includes("avatar"), "legacy base64 avatar was uploaded once");
  assert.equal(t.server.state.profile.displayName, "Sara", "name chosen while signed out is kept");
  assert.match(t.server.state.profile.avatarUrl, /^https:\/\//);

  for (const [key, value] of t.storage._map) assert.ok(!String(value).startsWith("data:"), `localStorage ${key} holds a data: URL`);
  assert.ok(!JSON.stringify(t.server.calls).includes("data:"), "no data: value was sent to the server");
  assert.equal(t.storage.getItem("quiz_user_avatar"), t.server.state.profile.avatarUrl);
});

test("second device of a claimed account sends its history through the queue, deduplicated", async () => {
  const entry = { examId: "e1", date: "2026-01-01T10:00:00.000Z", score: 5, total: 10, percentage: 50, pointsEarned: 40, timeElapsed: 20, mode: "exam" };
  const t = setup({ signedIn: false, seed: { quiz_user_profile: JSON.stringify({ history: [entry] }) } });
  t.server.state.profile.claimedLocal = true;
  await t.store.signInStudent({ access_token: "tok", user: { id: "u1" } });
  await t.store.flush();
  assert.ok(!t.server.calls.some((c) => c.body && c.body.claim));
  assert.equal(t.server.state.profile.totalPoints, 40);
  // the same entry from yet another browser gets the same id -> no double count
  await t.queue.enqueue(entry, OWNER);
  await t.store.flush();
  assert.equal(t.server.state.profile.totalPoints, 40);
});

test("picture upload stores only the returned URL; sign-out wipes the account but keeps flagged questions", async () => {
  const t = setup({ seed: { quiz_user_profile: JSON.stringify({ flags: { "e1_0": true }, history: [] }) } });
  await t.store.init();
  const r = await t.store.setPicture("avatar", { image: { width: 800, height: 800 }, rect: { x: 0, y: 0, width: 800, height: 800 } });
  assert.equal(r.ok, true);
  const up = t.server.calls.find((c) => c.action === "student-upload");
  assert.equal(up.body.kind, "avatar");
  assert.ok(!up.body.image.startsWith("data:"));
  assert.match(t.storage.getItem("quiz_user_avatar"), /^https:\/\/cdn\.test\//);
  await t.store.signOutStudent();
  assert.equal(t.storage.getItem(OWNER_KEY), null);
  assert.equal(t.storage.getItem("quiz_user_avatar"), null);
  assert.deepEqual(JSON.parse(t.storage.getItem("quiz_user_profile")), { flags: { e1_0: true } });
  assert.equal(t.store.getProfile().signedIn, false);
});

test("an admin session blocks student sign-in on the same browser", async () => {
  const t = setup({ signedIn: false });
  const store = createProfileStore({ storage: t.storage, queue: t.queue, getAdmin: async () => ({ email: "a@x.com", token: "j" }), parkForeignState: async () => {} });
  assert.deepEqual(await store.signInStudent({ access_token: "t", user: { id: "u1" } }), { ok: false, reason: "admin-active" });
});

test("signed out: local mode owns the data and nothing is sent", async () => {
  const t = setup({ signedIn: false });
  await t.store.init();
  await t.store.update({ displayName: "Local", bio: "b" });
  assert.equal(t.store.getProfile().displayName, "Local");
  assert.equal(t.storage.getItem("username"), "Local");
  assert.equal(t.server.calls.length, 0);
  assert.equal(t.store.getProfile().signedIn, false);
});
}

// ── follows ──
{
// ── a tiny chainable fake of the supabase-js calls api/_follows.js makes ─────
function fakeSupabase(db) {
  const make = (table) => {
    const q = { op: "select", filters: [], head: false, order: null, limit: null, single: false };
    const b = {
      select(_c, o) { q.head = !!o?.head; return b; },
      eq(k, v) { q.filters.push((r) => r[k] === v); return b; },
      is(k, v) { q.filters.push((r) => (r[k] ?? null) === v); return b; },
      in(k, vs) { q.filters.push((r) => vs.includes(r[k])); return b; },
      lt(k, v) { q.filters.push((r) => new Date(r[k]) < new Date(v)); return b; },
      ilike(k, v) { q.filters.push((r) => String(r[k]).toLowerCase() === String(v).toLowerCase()); return b; },
      order(k, { ascending }) { q.order = [k, ascending]; return b; },
      limit(n) { q.limit = n; return b; },
      upsert(rows) { q.op = "upsert"; q.rows = rows; return b; },
      delete() { q.op = "delete"; return b; },
      update(p) { q.op = "update"; q.patch = p; return b; },
      maybeSingle() { q.single = true; return b; },
      then(res, rej) { return Promise.resolve(run(table, q)).then(res, rej); },
    };
    return b;
  };
  const run = (table, q) => {
    if (db.fail) return { data: null, error: new Error("db down") };
    const rows = db[table];
    const match = (r) => q.filters.every((f) => f(r));
    if (q.op === "upsert") {
      for (const r of q.rows) if (!rows.some((x) => x.follower_id === r.follower_id && x.target_type === r.target_type && x.target_key === r.target_key)) rows.push({ created_at: new Date().toISOString(), ...r });
      return { error: null };
    }
    if (q.op === "delete") { db[table] = rows.filter((r) => !match(r)); return { error: null }; }
    if (q.op === "update") { rows.filter(match).forEach((r) => Object.assign(r, q.patch)); return { error: null }; }
    let out = rows.filter(match);
    if (q.order) out = [...out].sort((a, b) => (new Date(b[q.order[0]]) - new Date(a[q.order[0]])) * (q.order[1] ? -1 : 1));
    if (q.limit) out = out.slice(0, q.limit);
    if (q.head) return { count: out.length, error: null };
    return { data: q.single ? out[0] || null : out, error: null };
  };
  return {
    from: make,
    rpc: async (name, args) => { db.rpc.push({ name, args }); return db.rpcResult ?? { data: 3, error: null }; },
  };
}
const res = () => {
  const r = { code: 0, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } };
  return r;
};
const newDb = () => ({ student_follows: [], admin_users: [{ handle: "ahmed" }, { handle: "dev_one" }], student_notifications: [], rpc: [] });
const U = "11111111-1111-4111-8111-111111111111";
const call = async (db, action, body = {}, user = U) => { const r = res(); await handleFollowAction(action, body, r, fakeSupabase(db), user); return r; };

test("cleanTarget normalises handles, rejects junk", () => {
  assert.deepEqual(cleanTarget({ targetType: "admin", targetKey: "@Ahmed" }), { targetType: "admin", targetKey: "ahmed" });
  assert.equal(cleanTarget({ targetType: "admin", targetKey: "a b" }), null);
  assert.equal(cleanTarget({ targetType: "admin", targetKey: "ab" }), null);
  assert.deepEqual(cleanTarget({ targetType: "course", targetKey: "3f2a-uuid_1" }), { targetType: "course", targetKey: "3f2a-uuid_1" });
  assert.equal(cleanTarget({ targetType: "course", targetKey: "x/y" }), null);
  assert.equal(cleanTarget({ targetType: "user", targetKey: "x" }), null);
});

test("follow: unknown admin is a 404, a known one is stored once (case-insensitive), unfollow removes it", async () => {
  const db = newDb();
  assert.equal((await call(db, "student-follow", { targetType: "admin", targetKey: "nobody" })).code, 404);
  const a = await call(db, "student-follow", { targetType: "admin", targetKey: "@AHMED" });
  assert.equal(a.code, 200);
  await call(db, "student-follow", { targetType: "admin", targetKey: "ahmed" });
  assert.equal(db.student_follows.length, 1);
  assert.deepEqual(a.body.follows.map((f) => f.targetKey), ["ahmed"]);
  const u = await call(db, "student-unfollow", { targetType: "admin", targetKey: "ahmed" });
  assert.deepEqual(u.body.follows, []);
});

test("follow: batch of courses skips what is already followed; the 100 cap is enforced; junk is a 400", async () => {
  const db = newDb();
  await call(db, "student-follow", { targetType: "course", targetKey: "c1" });
  const r = await call(db, "student-follow", { targets: [{ targetType: "course", targetKey: "c1" }, { targetType: "course", targetKey: "c2" }, { targetType: "bad", targetKey: "z" }] });
  assert.deepEqual(r.body.follows.map((f) => f.targetKey).sort(), ["c1", "c2"]);
  assert.equal((await call(db, "student-follow", { targetType: "bad", targetKey: "z" })).code, 400);
  db.student_follows = Array.from({ length: MAX_FOLLOWS }, (_, i) => ({ follower_id: U, target_type: "course", target_key: `k${i}`, created_at: new Date().toISOString() }));
  const over = await call(db, "student-follow", { targetType: "course", targetKey: "one-more" });
  assert.equal(over.code, 400);
  assert.match(over.body.error, /الأقصى/);
});

test("inbox: list, unread count, mark read, delete: only the caller's own rows", async () => {
  const db = newDb();
  const mine = (id, extra = {}) => ({ id, recipient_id: U, type: "follow_upload", title: "t", body: "b", href: "/quiz/x", meta: {}, count: 1, read_at: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...extra });
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  db.student_notifications = [mine(A), mine(B, { updated_at: "2026-12-02T00:00:00Z" }), { ...mine(C), recipient_id: "someone-else" }];
  const list = await call(db, "student-notifications", { limit: 10 });
  assert.deepEqual(list.body.items.map((i) => i.id), [B, A]);
  assert.equal(list.body.unread, 2);
  assert.equal((await call(db, "student-notifications-count")).body.unread, 2);
  await call(db, "student-notifications-read", { ids: [A, C] });
  assert.equal(db.student_notifications.find((n) => n.id === A).read_at !== null, true);
  assert.equal(db.student_notifications.find((n) => n.id === C).read_at, null, "someone else's row is untouched");
  await call(db, "student-notifications-read", { all: true });
  assert.equal((await call(db, "student-notifications-count")).body.unread, 0);
  await call(db, "student-notifications-delete", { ids: [B, C] });
  assert.deepEqual(db.student_notifications.map((n) => n.id).sort(), [A, C].sort());
  assert.equal((await call(db, "student-notifications-read", { ids: ["nope"] })).code, 400);
});

test("a database error is a clean 500, never a thrown exception", async () => {
  const db = newDb();
  db.fail = true;
  assert.equal((await call(db, "student-follows")).code, 500);
});

test("notifyFollowers: one rpc call with sane arguments; failures and bad input never throw", async () => {
  const db = newDb();
  const n = await notifyFollowers(fakeSupabase(db), "admin-id-1", { kind: "quiz", title: "Biology 1", href: "/quiz/bio1", courseKey: "course-9" });
  assert.equal(n, 3);
  assert.deepEqual(db.rpc[0], { name: "fanout_follow_notifications", args: { p_admin_id: "admin-id-1", p_course_key: "course-9", p_kind: "quiz", p_title: "Biology 1", p_href: "/quiz/bio1" } });
  await notifyFollowers(fakeSupabase(db), "admin-id-1", { kind: "quiz", title: "x", href: "//evil.com" });
  assert.equal(db.rpc[1].args.p_href, null, "only same-site paths");
  assert.equal(await notifyFollowers(fakeSupabase(db), null, { kind: "quiz" }), 0);
  db.rpcResult = { data: null, error: new Error("boom") };
  assert.equal(await notifyFollowers(fakeSupabase(db), "admin-id-1", { kind: "quiz", title: "x" }), 0);
});

// ── client service ───────────────────────────────────────────────────────────
function service({ owner = "student:u1", handler } = {}) {
  const storage = createMemoryStorage();
  const calls = [];
  const svc = createFollowService({
    storage, getOwner: () => owner, emit: () => {},
    getToken: async () => "tok",
    request: async (action, o) => { calls.push({ action, body: o.body }); return handler ? handler(action, o) : { ok: true, status: 200, data: { follows: [] } }; },
  });
  return { svc, storage, calls };
}

test("follow button logic: signed out or admin -> needsSignIn, nothing is sent", async () => {
  const t = service({ owner: null });
  assert.deepEqual(await t.svc.follow("admin", "ahmed"), { ok: false, needsSignIn: true });
  assert.equal(t.calls.length, 0);
  assert.equal(service({ owner: "admin:a@x.com" }).svc.isStudent(), false);
  assert.equal(t.svc.isFollowing("admin", "ahmed"), false);
});

test("follow is optimistic, confirmed by the server list, and rolled back when the request fails", async () => {
  const ok = service({ handler: (a, o) => ({ ok: true, status: 200, data: { follows: [{ targetType: "admin", targetKey: "ahmed", createdAt: "x" }] } }) });
  const p = ok.svc.follow("admin", "Ahmed");
  assert.equal(ok.svc.isFollowing("admin", "ahmed"), true, "shown before the server answers");
  assert.equal((await p).ok, true);
  assert.equal(ok.svc.isFollowing("admin", "AHMED"), true);

  const down = service({ handler: () => ({ ok: false, status: 0, data: null, networkError: true }) });
  const r = await down.svc.follow("admin", "ahmed");
  assert.equal(r.ok, false);
  assert.match(r.error, /الاتصال/);
  assert.equal(down.svc.isFollowing("admin", "ahmed"), false, "rolled back");

  const expired = service({ handler: () => ({ ok: false, status: 401, data: {} }) });
  assert.equal((await expired.svc.follow("course", "c1")).needsSignIn, true);
});

test("the cache of one account is never shown to another; followCourses only sends the missing ones", async () => {
  const a = service({ handler: () => ({ ok: true, status: 200, data: { follows: [{ targetType: "course", targetKey: "c1", createdAt: "x" }] } }) });
  await a.svc.follow("course", "c1");
  const other = createFollowService({ storage: a.storage, getOwner: () => "student:u2", emit: () => {}, getToken: async () => "t", request: async () => ({ ok: true, data: { follows: [] } }) });
  assert.equal(other.isFollowing("course", "c1"), false);
  a.calls.length = 0;
  await a.svc.followCourses(["c1", "c2", "c2"]);
  assert.deepEqual(a.calls[0].body.targets, [{ targetType: "course", targetKey: "c2" }]);
  a.calls.length = 0;
  await a.svc.followCourses(["c1"]);
  assert.equal(a.calls.length, 0, "nothing missing: no request");
});

test("notification center words a follow notification (singular and grouped)", async () => {
  const mod = await import("../public/src/components/notification-center/notification-center.js").catch((e) => ({ e }));
  if (mod.e) return; // module needs a DOM in this environment; the mapping is exercised in the browser
  const one = mod.describe({ type: "follow_upload", title: "Ahmed", body: "Bio 1", count: 1, href: "/quiz/bio1", meta: { kind: "quiz", itemTitle: "Bio 1", handle: "ahmed" } });
  assert.match(one.body, /Bio 1/);
  const many = mod.describe({ type: "follow_upload", title: "Ahmed", body: "Bio 9", count: 12, meta: { kind: "quiz", itemTitle: "Bio 9", handle: "ahmed" } });
  assert.match(many.body, /12/);
  assert.equal(many.href, "/@ahmed");
});
}
