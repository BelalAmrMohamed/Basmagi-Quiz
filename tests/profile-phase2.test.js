import test from "node:test";
import assert from "node:assert/strict";
import { createProfileStore } from "../public/src/shared/profileStore.js";
import { createAttemptQueue, OWNER_KEY, QUEUE_KEY, legacyAttemptId, isValidAttemptId, newAttemptId, backoffDelay } from "../public/src/shared/attemptQueue.js";
import { compressImage, fitWithin, MEDIA_LIMITS } from "../public/src/shared/imageCompress.js";
import { leaderboardHtml } from "../public/src/features/profile/studentLeaderboard.js";
import { createFakeStudentServer, createMemoryStorage } from "./helpers/fake-student-server.js";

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
