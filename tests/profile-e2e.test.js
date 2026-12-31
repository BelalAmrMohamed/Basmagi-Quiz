// End-to-end style tests of the main profile flows against in-memory servers (no network, no DOM
// beyond the shared stub). Each "device" is its own storage + queue + store, like a real browser.
import "./helpers/unref-long-timers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStorage, createFakeStudentServer } from "./helpers/fake-student-server.js";
import { createFakeAdminServer } from "./helpers/fake-admin-server.js";

// gameEngine (real) runs against the global localStorage: set it before the module graph loads.
const deviceA = createMemoryStorage();
globalThis.localStorage = deviceA;
globalThis.sessionStorage = createMemoryStorage();
const { installDomStub } = await import("./helpers/dom-stub.js").catch(() => ({}));
if (installDomStub) installDomStub();
if (globalThis.document?.createElement) {
  // Toasts (level-ups, the storage warning) schedule a removal that touches element.style: give the stub's elements one.
  const create = globalThis.document.createElement.bind(globalThis.document);
  globalThis.document.createElement = (tag) => { const el = create(tag); if (el && !el.style) el.style = {}; return el; };
}
globalThis.localStorage = deviceA; // the stub installs its own: the real engine must use this device's storage

const { gameEngine } = await import("../public/src/shared/gameEngine.js");
const { createProfileStore } = await import("../public/src/shared/profileStore.js");
const { createAttemptQueue, OWNER_KEY, QUEUE_KEY, newAttemptId } = await import("../public/src/shared/attemptQueue.js");
const { uploadFailure, storeImage } = await import("../api/_media.js");
const { activateAccount } = await import("../public/src/shared/adminAccounts.js");

const SESSION = { access_token: "tok", user: { id: "u1", email: "sara@example.com" } };
const OWNER = "student:u1";
const T0 = Date.now(); // real time: the engine stamps queue items with the real clock

function device({ storage = createMemoryStorage(), server, adminServer, admin = null, session = SESSION, storedSession = true, extra = {} } = {}) {
  const clock = { t: T0 };
  const now = () => clock.t;
  const queue = createAttemptQueue({ storage, now, random: () => 0.5, setTimer: () => 1, clearTimer: () => {}, getOwner: () => storage.getItem(OWNER_KEY) });
  const state = { session, online: true, admin };
  const store = createProfileStore({
    storage, now, queue,
    studentRequest: async (action, o) => (state.online ? server.handle(action, o) : { ok: false, status: 0, data: null, networkError: true }),
    adminFetch: async (path, init) => { if (!state.online) throw new Error("offline"); return adminServer.fetch(path, init); },
    getAdmin: async () => state.admin,
    hasStudentHint: () => String(storage.getItem(OWNER_KEY) || "").startsWith("student:"),
    hasStoredSession: () => storedSession,
    getStudentSession: async () => (state.session ? { accessToken: "tok", user: state.session.user } : null),
    signOutSupabase: async () => {}, parkForeignState: async () => {}, afterIdentityChange: () => {}, emitWindowEvent: () => {},
    loadImage: async () => ({ width: 800, height: 800 }),
    compress: async () => ({ blob: new Blob([new Uint8Array(4)]), base64: "QUJDRA==", mime: "image/webp", width: 10, height: 10, bytes: 4 }),
    ...extra,
  });
  // What a finished quiz does on another page: persist the attempt, nobody is flushing yet.
  const play = (points, id = newAttemptId(), date = new Date(clock.t).toISOString()) => {
    const entry = { id, examId: "exam1", title: "Exam", date, score: 6, total: 10, percentage: 60, pointsEarned: points, timeElapsed: 30, mode: "exam", pending: true };
    const g = JSON.parse(storage.getItem("quiz_user_profile") || "{}");
    g.history = [entry, ...(g.history || [])];
    storage.setItem("quiz_user_profile", JSON.stringify(g));
    queue.enqueue(entry, storage.getItem(OWNER_KEY));
    return entry;
  };
  return { storage, queue, store, state, clock, play };
}
const quizResult = (n) => ({ examId: `ex${n}`, examTitle: `Exam ${n}`, score: 8, total: 10, percentage: 80, timeElapsed: 40, mode: "exam", answers: [] });
const mirrored = (storage) => JSON.parse(storage.getItem("quiz_user_profile") || "{}").totalPoints;

// ── 1. unsigned quiz -> sign in with claim -> quiz page -> result page -> second device ───────────
test("main flow: unsigned quiz, sign-in with claim, a second device, one number everywhere", async () => {
  const server = createFakeStudentServer();

  // Unsigned: the real gameEngine stores the result locally, no queue, no server.
  gameEngine.processResult(quizResult(1));
  gameEngine.processResult(quizResult(2));
  const local = gameEngine.getUserData();
  const localPoints = local.history.reduce((s, h) => s + h.pointsEarned, 0);
  assert.equal(local.history.length, 2);
  assert.equal(deviceA.getItem(QUEUE_KEY), null);

  const a1 = device({ storage: deviceA, server });
  assert.equal(a1.store.getTotals().totalPoints, localPoints);
  const claim = await a1.store.signInStudent(SESSION);
  assert.equal(claim.ok, true);
  assert.equal(server.calls.filter((c) => c.body?.claim).length, 1, "claimed exactly once");
  assert.equal(server.state.profile.totalPoints, localPoints);
  assert.equal(a1.store.getTotals().totalPoints, localPoints);

  // Quiz page (no store loaded there): the real engine marks it pending and queues it, owner-tagged.
  gameEngine.processResult(quizResult(3));
  const queued = JSON.parse(deviceA.getItem(QUEUE_KEY)).items;
  assert.equal(queued.length, 1);
  assert.equal(queued[0].owner, OWNER);
  const newPoints = queued[0].attempt.pointsEarned;

  // Result page: fresh modules, same storage. It paints the total at once, then the queue goes out.
  const a2 = device({ storage: deviceA, server });
  assert.equal(a2.store.getTotals().totalPoints, mirrored(deviceA), "painted from the mirror before any network");
  await a2.store.init();
  await a2.store.flush();
  const serverTotal = server.state.profile.totalPoints;
  assert.equal(serverTotal, localPoints + newPoints);
  assert.equal(a2.store.getTotals().totalPoints, serverTotal, "points tile");
  assert.equal(mirrored(deviceA), serverTotal, "what the quiz page / other readers see");
  assert.equal(server.handle("student-public", { query: "&handle=sara" }).data.profile.totalPoints, serverTotal, "/@handle");
  assert.equal(server.handle("leaderboard").data.entries[0].totalPoints, serverTotal, "leaderboard");

  // Second device: its own local history, same account. Nothing is double counted.
  const b = device({ server });
  b.storage.setItem("quiz_user_profile", JSON.stringify({ history: [{ examId: "other", date: "2026-11-20T10:00:00.000Z", score: 7, total: 10, percentage: 70, pointsEarned: 90, timeElapsed: 50, mode: "exam" }] }));
  await b.store.signInStudent(SESSION);
  await b.store.flush();
  assert.equal(server.calls.filter((c) => c.body?.claim).length, 1, "the second device does not claim again");
  assert.equal(server.state.profile.totalPoints, serverTotal + 90);
  await b.store.flush({ force: true });
  assert.equal(server.state.profile.totalPoints, serverTotal + 90, "re-sending changes nothing");
  assert.equal(b.store.getTotals().totalPoints, serverTotal + 90);
  await a2.store.refresh();
  assert.equal(a2.store.getTotals().totalPoints, serverTotal + 90, "device A sees device B's quiz");
});

// ── 2. offline attempt, then reconnect ───────────────────────────────────────────────────────────
test("offline attempt then reconnect: sent exactly once, even with concurrent flushes", async () => {
  const server = createFakeStudentServer();
  const d = device({ storage: createMemoryStorage({ [OWNER_KEY]: OWNER }), server });
  await d.store.init();
  d.state.online = false;
  d.play(80, "offline-attempt-1");
  d.play(60, "offline-attempt-2");
  assert.equal((await d.store.flush()).status, "retry");
  assert.equal(d.store.getTotals().totalPoints, 140, "still counted locally");
  assert.equal(d.store.getProfile().sync.pendingAttempts, 2);
  d.state.online = true;
  d.clock.t += 10 * 60 * 1000;
  await Promise.all([d.store.flush(), d.store.flush(), d.store.flush()]);
  assert.equal(server.state.attempts.size, 2);
  assert.equal(server.state.profile.totalPoints, 140);
  assert.equal(server.calls.filter((c) => c.action === "student-attempts").length, 1, "three concurrent flushes are one request");
  assert.equal(d.store.getProfile().sync.pendingAttempts, 0);
});

// ── 3. two devices edit the profile: 409 ─────────────────────────────────────────────────────────
test("409: two devices edit the bio; the second chooses to keep its own", async () => {
  const server = createFakeStudentServer();
  const a = device({ storage: createMemoryStorage({ [OWNER_KEY]: OWNER }), server });
  const b = device({ storage: createMemoryStorage({ [OWNER_KEY]: OWNER }), server });
  await a.store.init(); await b.store.init();
  await a.store.update({ bio: "from device A" });
  await b.store.update({ bio: "from device B" });
  assert.equal(b.store.getProfile().sync.status, "conflict");
  assert.equal(server.state.profile.bio, "from device A", "nothing was overwritten silently");
  await b.store.resolveConflict("mine");
  assert.equal(server.state.profile.bio, "from device B");
  await a.store.refresh();
  assert.equal(a.store.getProfile().bio, "from device B");
});

// ── 4. admins: switching accounts on one browser ────────────────────────────────────────────────
test("account switching between admins never moves attempts or identity across accounts", async () => {
  const admins = createFakeAdminServer();
  const storage = createMemoryStorage();
  const A = { email: "alice@x.com", token: "tok-alice@x.com" };
  const B = { email: "bob@x.com", token: "tok-bob@x.com" };

  const a1 = device({ storage, adminServer: admins, admin: A });
  await a1.store.init();
  a1.state.online = false; // Alice finishes two quizzes offline
  a1.play(100, "alice-attempt-1"); a1.play(50, "alice-attempt-2");
  await a1.store.flush();
  assert.equal(a1.queue.status().pending, 2);

  // Bob signs in on the same browser (a page load: new modules, same storage).
  const b1 = device({ storage, adminServer: admins, admin: B });
  await b1.store.init();
  await b1.store.flush({ force: true });
  assert.equal(b1.store.getProfile().displayName, "bob");
  assert.equal(b1.store.getTotals().totalPoints, 0, "Bob does not see Alice's points");
  assert.equal(admins.get("bob@x.com").attempts.size, 0, "Alice's attempts were not sent as Bob");
  assert.equal(admins.get("alice@x.com").attempts.size, 0);
  b1.play(30, "bob-attempt-1");
  await b1.store.flush();
  assert.equal(admins.get("bob@x.com").totalPoints, 30);

  // Alice comes back: her attempts are still queued, and go to her account only.
  const a2 = device({ storage, adminServer: admins, admin: A });
  a2.clock.t += 10 * 60 * 1000; // time has passed: the backoff is over
  await a2.store.init();
  await a2.store.flush();
  assert.equal(admins.get("alice@x.com").totalPoints, 150);
  assert.equal(admins.get("bob@x.com").totalPoints, 30);
  assert.equal(a2.store.getTotals().totalPoints, 150);
  assert.equal(a2.store.getProgress(new Date(T0)).streak.current >= 1, true, "streak counts the days just sent");
});

test("a student's cache is dropped when an admin signs in on the same browser", () => {
  const saved = globalThis.localStorage;
  const s = createMemoryStorage({ [OWNER_KEY]: OWNER, bq_profile_cache_v1: "{}", bq_follows_v1: "{}", username: "Sara", quiz_user_profile: "{\"history\":[1]}", quiz_user_avatar: "https://x/a.webp" });
  globalThis.localStorage = s;
  try {
    activateAccount("admin@x.com");
    for (const k of [OWNER_KEY, "bq_profile_cache_v1", "bq_follows_v1", "username", "quiz_user_avatar"]) assert.equal(s.getItem(k), null, k);
  } finally {
    globalThis.localStorage = saved;
  }
});

// ── 5. failure paths ─────────────────────────────────────────────────────────────────────────────
test("expired session with queued attempts: nothing is dropped, the student is asked to sign in again", async () => {
  const server = createFakeStudentServer();
  const storage = createMemoryStorage({ [OWNER_KEY]: OWNER });
  const d1 = device({ storage, server });
  await d1.store.init();
  d1.play(70, "expiring-attempt");

  // Later: the Supabase session is gone (expired / revoked), the cache and the queue are not.
  const d2 = device({ storage, server, session: null, storedSession: false });
  await d2.store.init();
  let p = d2.store.getProfile();
  assert.equal(p.mode, "student", "kept, not wiped");
  assert.equal(p.sync.needsSignIn, true);
  assert.match(p.sync.message, /سجّل الدخول/);
  assert.equal(d2.queue.status().pending, 1);
  assert.equal(d2.store.getTotals().totalPoints, 70);
  await d2.store.flush();
  assert.equal(d2.queue.status().pending, 1, "401 keeps the queue");
  assert.equal(server.state.attempts.size, 0);

  // Signing in again as the same student sends it, once.
  const d3 = device({ storage, server });
  assert.equal((await d3.store.signInStudent(SESSION)).ok, true);
  await d3.store.flush();
  assert.equal(server.state.attempts.size, 1);
  assert.equal(server.state.profile.totalPoints, 70);
  assert.equal(d3.store.getProfile().sync.needsSignIn, false);

  // A different student signing in on this browser must not receive anyone else's queue.
  const other = createMemoryStorage({ [OWNER_KEY]: "student:u1" });
  const o1 = device({ storage: other, server: createFakeStudentServer() });
  await o1.store.init();
  o1.play(10, "belongs-to-u1");
  other.setItem(OWNER_KEY, "student:u2");
  assert.equal((await o1.store.flush()).sent, 0);
  assert.equal(JSON.parse(other.getItem(QUEUE_KEY)).items.length, 1);
});

test("a rejected token mid-flush shows the sign-in prompt state and keeps everything", async () => {
  const server = createFakeStudentServer();
  const d = device({ storage: createMemoryStorage({ [OWNER_KEY]: OWNER }), server });
  await d.store.init();
  d.play(40, "late-401-attempt");
  server.failures.push(401);
  await d.store.flush();
  assert.equal(d.store.getProfile().sync.needsSignIn, true);
  assert.equal(d.queue.status().pending, 1);
  await d.store.flush({ force: true });
  assert.equal(d.store.getProfile().sync.needsSignIn, false, "cleared once the queue drains");
});

function quotaStorage(limitBytes) {
  const inner = createMemoryStorage();
  const size = () => [...inner._map.values()].reduce((n, v) => n + v.length, 0);
  return {
    ...inner,
    getItem: inner.getItem, removeItem: inner.removeItem,
    setItem(k, v) {
      const next = size() - (inner._map.get(k)?.length || 0) + String(v).length;
      if (next > limitBytes) { const e = new Error("quota"); e.name = "QuotaExceededError"; throw e; }
      inner.setItem(k, v);
    },
    _map: inner._map,
  };
}

test("storage quota exceeded: the store and the queue keep working, the engine never throws, and the UI is told", async () => {
  const server = createFakeStudentServer();
  const storage = quotaStorage(2500);
  storage.setItem(OWNER_KEY, OWNER);
  const d = device({ storage, server });
  await d.store.init();
  for (let i = 0; i < 12; i += 1) d.queue.enqueue({ id: `quota-attempt-${i}`, examId: "e", title: "t".repeat(100), score: 5, total: 10, pointsEarned: 10, date: new Date(T0).toISOString(), timeElapsed: 1, mode: "exam" }, OWNER);
  assert.equal(d.queue.status().persistFailed, true, "the queue says it could not persist");
  assert.equal(d.queue.status().pending, 12, "but nothing was lost in memory");
  assert.doesNotReject(d.store.update({ bio: "x".repeat(200) }));
  await d.store.flush();
  assert.equal(server.state.attempts.size, 12, "all sent in this session");
  assert.equal(d.store.getProfile().sync.storageFull, true);

  // The real engine, with a full localStorage, must still finish processResult (and queue the attempt).
  const saved = globalThis.localStorage;
  globalThis.localStorage = quotaStorage(10);
  try {
    assert.doesNotThrow(() => gameEngine.saveUserData({ history: [], totalPoints: 0 }));
    assert.equal(gameEngine.saveUserData({ history: [] }), false);
    assert.doesNotThrow(() => gameEngine.processResult(quizResult(9)));
  } finally {
    globalThis.localStorage = saved;
  }
});

test("profile-media bucket missing: readable Arabic errors, the right status, and the UI shows them", async () => {
  assert.deepEqual(uploadFailure({ message: "Bucket not found", statusCode: "404" }), { status: 503, error: "خدمة رفع الصور غير مفعّلة حالياً. أبلغ المشرف وحاول لاحقاً." });
  assert.equal(uploadFailure({ message: "The object exceeded the maximum allowed size" }).status, 413);
  assert.equal(uploadFailure({ message: "new row violates row-level security policy" }).status, 503);
  assert.match(uploadFailure({ message: "socket hang up" }).error, /حاول مرة أخرى/);

  // End to end through storeImage with a storage service that reports the missing bucket.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const supabase = { storage: { from: () => ({ upload: async () => ({ error: { message: "Bucket not found", statusCode: "404" } }), getPublicUrl: () => ({ data: { publicUrl: "https://x" } }), remove: async () => ({}) }) } };
  const up = await storeImage(supabase, "student", "u1", "avatar", png);
  assert.equal(up.status, 503);
  assert.match(up.error, /غير مفعّلة/);

  // The store surfaces whatever the endpoint said, and reads well when offline or throttled.
  const server = createFakeStudentServer();
  const realHandle = server.handle;
  const d = device({ storage: createMemoryStorage({ [OWNER_KEY]: OWNER }), server });
  await d.store.init();
  const respond = (res) => { server.handle = (a, o) => (a === "student-upload" ? res : realHandle(a, o)); };
  respond({ ok: false, status: 503, data: { error: up.error } });
  assert.equal((await d.store.setPicture("avatar", { image: { width: 5, height: 5 } })).ok, false);
  assert.equal(d.store.getProfile().sync.message, up.error);
  respond({ ok: false, status: 0, data: null, networkError: true });
  await d.store.setPicture("avatar", { image: { width: 5, height: 5 } });
  assert.match(d.store.getProfile().sync.message, /الاتصال بالإنترنت/);
  respond({ ok: false, status: 429, data: { error: "x" } });
  await d.store.setPicture("avatar", { image: { width: 5, height: 5 } });
  assert.match(d.store.getProfile().sync.message, /محاولات كثيرة/);
  assert.equal(d.store.getProfile().avatarUrl, null, "no half-applied picture");
});

// ── 6. one number, for students and for admins ──────────────────────────────────────────────────
test("regression: tile, mirror, server and public view agree for admins and students (with and without pending)", async () => {
  // student
  const server = createFakeStudentServer();
  const s = device({ storage: createMemoryStorage({ [OWNER_KEY]: OWNER }), server });
  await s.store.init();
  s.play(120); s.play(30);
  assert.equal(s.store.getTotals().totalPoints, 150, "pending included");
  await s.store.flush();
  assert.equal(s.store.getTotals().totalPoints, server.state.profile.totalPoints);
  assert.equal(server.handle("student-public", { query: "&handle=sara" }).data.profile.totalPoints, s.store.getTotals().totalPoints);
  assert.equal(mirrored(s.storage), s.store.getTotals().totalPoints, "readers of the raw mirror (quiz page) agree");

  // admin
  const admins = createFakeAdminServer();
  const A = { email: "alice@x.com", token: "tok-alice@x.com" };
  const a = device({ storage: createMemoryStorage(), adminServer: admins, admin: A });
  await a.store.init();
  a.play(200);
  assert.equal(a.store.getTotals().totalPoints, 200);
  await a.store.flush();
  assert.equal(a.store.getTotals().totalPoints, admins.get("alice@x.com").totalPoints);
  assert.equal(mirrored(a.storage), 200);
  assert.equal(a.store.getTotals().currentLevel, Math.floor(Math.sqrt(200 / 100)));
});

test("regression: every place that prints the points tile formats it the same way (owner, admin visitor, student visitor)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../public/src/features/profile/profile.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /updateEl\("totalPoints", computedTotalPoints\.toLocaleString\(\)/);
  assert.match(src, /getElementById\("totalPoints"\)\.textContent = Number\(data\.totalPoints\)\.toLocaleString\(\)/);
  assert.match(src, /set\("totalPoints", p\.totalPoints\)/);
  assert.match(src, /el\.textContent = typeof v === "number" \? v\.toLocaleString\(\) : v/);
});

test("no stale writer: userProfile.saveProfile never undoes the name or bio the store wrote", async () => {
  const saved = globalThis.localStorage;
  const s = createMemoryStorage({ username: "OldName", quiz_user_profile: JSON.stringify({ bio: "old bio", subscribedCourseIds: [] }) });
  globalThis.localStorage = s;
  try {
    const { userProfile } = await import("../public/src/shared/userProfile.js?stale=" + Date.now());
    // The store (signed in) replaces the name and bio after the singleton was created...
    s.setItem("username", "Sara");
    const g = JSON.parse(s.getItem("quiz_user_profile")); g.bio = "server bio"; s.setItem("quiz_user_profile", JSON.stringify(g));
    // ...then a course is subscribed on the same page, which saves the profile.
    userProfile.subscribeToCourse("course-1");
    assert.equal(s.getItem("username"), "Sara");
    assert.equal(JSON.parse(s.getItem("quiz_user_profile")).bio, "server bio");
    // A change made through the profile object itself still wins.
    userProfile.setUsername("Chosen");
    assert.equal(s.getItem("username"), "Chosen");
  } finally {
    globalThis.localStorage = saved;
  }
});
