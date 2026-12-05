import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import jwt from "jsonwebtoken";

import {
  openSession,
  isSessionRevoked,
  assertSessionActive,
  touchSession,
  listSessions,
  revokeSession,
  revokeOtherSessions,
  deviceLabelFromUserAgent,
  sanitizeDeviceId,
  REVOKED_CACHE_TTL_MS,
  TOUCH_INTERVAL_MS,
  _resetSessionCaches,
} from "../api/_sessions.js";
import { makeFakeSessionsDb } from "./helpers/fake-sessions-db.js";

process.env.JWT_SECRET = "test-secret";
const { requireAdminLive, handleAuthError } = await import("../api/_middleware.js");
const { authenticatedRecently } = await import("../api/auth.js");

const EMAIL = "boss@example.com";
const T0 = Date.parse("2026-11-28T10:00:00Z");
const UA_CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const UA_SAFARI_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

beforeEach(() => _resetSessionCaches());

function tokenFor(jti, extra = {}) {
  return jwt.sign({ role: "admin", email: EMAIL, ...extra }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "7d", jwtid: jti });
}
const reqWith = (token) => ({ headers: { authorization: `Bearer ${token}` } });

// ── multi-device ─────────────────────────────────────────────────────────────

test("two devices of the same admin get independent sessions", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 });
  const b = await openSession(db, { email: EMAIL, deviceId: "device-bbbbbbbb", userAgent: UA_SAFARI_IOS, now: T0 + 1000 });
  assert.equal(a.status, "ok");
  assert.equal(b.status, "ok");
  assert.notEqual(a.jti, b.jti);
  assert.equal(db.state.rows.length, 2);
  // Signing in on B did not revoke A.
  assert.equal(await isSessionRevoked(db, a.jti, T0 + 2000), false);
  assert.equal(db.state.rows.find((r) => r.jti === a.jti).revoked_at, null);
});

test("renewing on the same device keeps the same jti (tabs do not create new devices)", async () => {
  const db = makeFakeSessionsDb();
  const first = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 });
  const again = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 + 60_000 });
  assert.equal(again.jti, first.jti);
  assert.equal(db.state.rows.length, 1);
});

test("the same device id under two different accounts is two sessions", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
  const b = await openSession(db, { email: "second@example.com", deviceId: "device-aaaaaaaa", now: T0 });
  assert.notEqual(a.jti, b.jti);
  assert.equal(db.state.rows.length, 2);
});

test("device label comes from the user agent", () => {
  assert.equal(deviceLabelFromUserAgent(UA_CHROME_WIN), "Chrome على Windows");
  assert.equal(deviceLabelFromUserAgent(UA_SAFARI_IOS), "Safari على iOS");
  assert.equal(deviceLabelFromUserAgent(""), "جهاز غير معروف");
});

test("device ids are validated", () => {
  assert.equal(sanitizeDeviceId("abcdefgh"), "abcdefgh");
  assert.equal(sanitizeDeviceId("short"), null);
  assert.equal(sanitizeDeviceId("has space in it!"), null);
  assert.equal(sanitizeDeviceId(42), null);
});

// ── revocation ───────────────────────────────────────────────────────────────

test("a revoked jti is rejected by requireAdminLive; other devices are unaffected", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
  const b = await openSession(db, { email: EMAIL, deviceId: "device-bbbbbbbb", now: T0 });

  assert.equal(await revokeSession(db, EMAIL, a.jti, T0 + 10), true);

  await assert.rejects(() => requireAdminLive(reqWith(tokenFor(a.jti)), db), { message: "SESSION_REVOKED" });
  const ok = await requireAdminLive(reqWith(tokenFor(b.jti)), db);
  assert.equal(ok.jti, b.jti);
});

test("SESSION_REVOKED maps to a 401 with a machine-readable code", () => {
  let status = 0;
  let body = null;
  const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
  assert.equal(handleAuthError(new Error("SESSION_REVOKED"), res), true);
  assert.equal(status, 401);
  assert.equal(body.code, "SESSION_REVOKED");
});

test("tokens without a jti (issued before this feature) stay valid", async () => {
  const db = makeFakeSessionsDb();
  const legacy = jwt.sign({ role: "admin", email: EMAIL }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "7d" });
  const payload = await requireAdminLive(reqWith(legacy), db);
  assert.equal(payload.email, EMAIL);
  assert.equal(db.state.reads, 0);
});

test("a revoked device cannot silently renew, but an explicit fresh sign-in reopens it with a new jti", async () => {
  const db = makeFakeSessionsDb();
  const first = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
  await revokeSession(db, EMAIL, first.jti, T0 + 1);

  const renewal = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", fresh: false, now: T0 + 2 });
  assert.equal(renewal.status, "revoked");

  const signIn = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", fresh: true, now: T0 + 3 });
  assert.equal(signIn.status, "ok");
  assert.notEqual(signIn.jti, first.jti);
  assert.equal(await isSessionRevoked(db, first.jti, T0 + 4), true, "the old token stays dead");
  assert.equal(await isSessionRevoked(db, signIn.jti, T0 + 4), false);
});

test("revokeOtherSessions keeps the current device and revokes the rest", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
  const b = await openSession(db, { email: EMAIL, deviceId: "device-bbbbbbbb", now: T0 });
  const c = await openSession(db, { email: EMAIL, deviceId: "device-cccccccc", now: T0 });
  const other = await openSession(db, { email: "someone@else.com", deviceId: "device-dddddddd", now: T0 });

  assert.equal(await revokeOtherSessions(db, EMAIL, a.jti, T0 + 5), 2);
  assert.equal(await isSessionRevoked(db, a.jti, T0 + 6), false);
  assert.equal(await isSessionRevoked(db, b.jti, T0 + 6), true);
  assert.equal(await isSessionRevoked(db, c.jti, T0 + 6), true);
  assert.equal(await isSessionRevoked(db, other.jti, T0 + 6), false, "another admin's sessions are never touched");
});

test("an admin cannot revoke someone else's session", async () => {
  const db = makeFakeSessionsDb();
  const theirs = await openSession(db, { email: "someone@else.com", deviceId: "device-dddddddd", now: T0 });
  assert.equal(await revokeSession(db, EMAIL, theirs.jti, T0 + 1), false);
  assert.equal(await isSessionRevoked(db, theirs.jti, T0 + 2), false);
});

test("listSessions returns only open sessions of the caller and marks the current one", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 });
  const b = await openSession(db, { email: EMAIL, deviceId: "device-bbbbbbbb", userAgent: UA_SAFARI_IOS, now: T0 + 1000 });
  await openSession(db, { email: "someone@else.com", deviceId: "device-dddddddd", now: T0 });
  await revokeSession(db, EMAIL, b.jti, T0 + 2000);

  const list = await listSessions(db, EMAIL, a.jti);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, a.jti);
  assert.equal(list[0].current, true);
  assert.equal(list[0].label, "Chrome على Windows");
});

// ── cost and failure behaviour ───────────────────────────────────────────────

test("the revocation check is cached and last_seen is written at most every few minutes", async () => {
  const db = makeFakeSessionsDb();
  const s = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
  _resetSessionCaches(); // pretend a cold server instance
  const payload = { jti: s.jti };
  const readsBefore = db.state.reads;

  await assertSessionActive(db, payload, T0 + 1000);
  const readsAfterFirst = db.state.reads;
  const writesAfterFirst = db.state.writes;
  assert.equal(readsAfterFirst - readsBefore, 1, "one lookup on a cold instance");

  for (let i = 1; i <= 3; i += 1) await assertSessionActive(db, payload, T0 + 1000 + i * 1000); // 4 s later, still inside the 5 s window
  assert.equal(db.state.reads, readsAfterFirst, "no extra reads inside the cache window");
  assert.equal(db.state.writes, writesAfterFirst, "no extra last_seen writes inside the touch window");

  await assertSessionActive(db, payload, T0 + 1000 + REVOKED_CACHE_TTL_MS + 1);
  assert.equal(db.state.reads, readsAfterFirst + 1, "re-checked after the cache window");

  await assertSessionActive(db, payload, T0 + 1000 + TOUCH_INTERVAL_MS + 1);
  assert.ok(db.state.writes > writesAfterFirst, "last_seen refreshed after the touch interval");
});

test("a revocation made on another server instance is noticed after the cache window", async () => {
  const db = makeFakeSessionsDb();
  const s = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
  assert.equal(await isSessionRevoked(db, s.jti, T0 + 1), false);
  db.state.rows[0].revoked_at = new Date(T0 + 2).toISOString(); // done elsewhere, bypassing this instance's cache
  assert.equal(await isSessionRevoked(db, s.jti, T0 + 3), false, "still cached");
  assert.equal(await isSessionRevoked(db, s.jti, T0 + REVOKED_CACHE_TTL_MS + 10), true);
});

test("fails open when the database errors", async () => {
  const db = makeFakeSessionsDb({ failWith: { message: "connection refused" } });
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal(await isSessionRevoked(db, "11111111-1111-1111-1111-111111111111", T0), false);
    await assert.doesNotReject(() => assertSessionActive(db, { jti: "11111111-1111-1111-1111-111111111111" }, T0));
    const opened = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
    assert.equal(opened.status, "unavailable");
    assert.ok(opened.jti, "a token can still be issued");
    await assert.doesNotReject(() => touchSession(db, opened.jti, T0));
  } finally {
    console.error = quiet;
  }
});

// ── role re-verification on sign-in (api/auth.js) ────────────────────────────

test("a fresh sign-in needs a recent original login in the Supabase token", () => {
  const now = Date.parse("2026-11-28T10:00:00Z");
  const mk = (ts) => jwt.sign({ amr: ts == null ? [] : [{ method: "otp", timestamp: ts }] }, "x");
  assert.equal(authenticatedRecently(mk(now / 1000 - 30), now), true);
  assert.equal(authenticatedRecently(mk(now / 1000 - 3600), now), false, "an hour-old login is not fresh even if the token was just refreshed");
  assert.equal(authenticatedRecently(mk(null), now), false);
});

test("api/auth.js re-verifies the role on every exchange and puts the jti in the token", () => {
  const src = fs.readFileSync(new URL("../api/auth.js", import.meta.url), "utf8");
  // Not an admin -> 403 before any session row or token exists.
  assert.ok(src.indexOf("هذا الحساب ليس لديه صلاحيات المشرف") < src.indexOf("await openSession("));
  assert.match(src, /jwtid:\s*session\.jti/);
  assert.match(src, /supabase\.auth\.getUser\(supabaseToken\)/);
});

test("every admin endpoint goes through the revocation check", () => {
  for (const f of ["admin.js", "college-quiz.js", "upload-quiz.js", "ai-agent/chat.js"]) {
    const src = fs.readFileSync(new URL(`../api/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /[^.\w]requireAdmin\(req\)/, `${f} still calls the sync requireAdmin() directly`);
    assert.match(src, /requireAdminLive\(req\)/, `${f} should call requireAdminLive`);
  }
});

test("the migration creates the table, one row per admin and device, and no public access", () => {
  const sql = fs.readFileSync(new URL("../supabase/migrations/20261128120000_admin_sessions.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.admin_sessions/);
  assert.match(sql, /UNIQUE INDEX[^;]*\(admin_email, device_id\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON public\.admin_sessions FROM anon, authenticated/);
});

test("the accounts action returns only display fields and is behind the revocation check", () => {
  const src = fs.readFileSync(new URL("../api/auth.js", import.meta.url), "utf8");
  const block = src.slice(src.indexOf('action === "accounts"'), src.indexOf('action === "revoke"'));
  assert.match(block, /select\("display_name, avatar_url"\)/);
  assert.match(block, /\.slice\(0, 20\)/);
  assert.ok(src.indexOf("requireAdminLive(req, supabase)") < src.indexOf('action === "accounts"'));
});
