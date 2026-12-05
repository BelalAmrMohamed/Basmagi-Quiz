import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  openSession,
  revokeSession,
  revokeOtherSessions,
  sessionIdFromSupabaseToken,
  REVOKED_CACHE_TTL_MS,
  _resetSessionCaches,
} from "../api/_sessions.js";
import { makeFakeSessionsDb } from "./helpers/fake-sessions-db.js";

const EMAIL = "boss@example.com";
const T0 = Date.parse("2026-12-05T10:00:00Z");
const SID_A = "11111111-1111-4111-8111-111111111111";
const SID_B = "22222222-2222-4222-8222-222222222222";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const supaToken = (claims) => `${b64({ alg: "HS256" })}.${b64(claims)}.sig`;
const revokeCalls = (db) => db.state.rpcCalls.filter((c) => c.name === "revoke_supabase_session");

beforeEach(() => _resetSessionCaches());

test("the revoked-cache window is short (a revoke on another instance bites within 5 seconds)", () => {
  assert.equal(REVOKED_CACHE_TTL_MS, 5000);
});

test("sessionIdFromSupabaseToken reads only a well-formed session_id claim", () => {
  assert.equal(sessionIdFromSupabaseToken(supaToken({ session_id: SID_A })), SID_A);
  assert.equal(sessionIdFromSupabaseToken(supaToken({ session_id: SID_A.toUpperCase() })), SID_A, "normalised to lower case");
  assert.equal(sessionIdFromSupabaseToken(supaToken({ session_id: "not-a-uuid" })), null);
  assert.equal(sessionIdFromSupabaseToken(supaToken({})), null);
  assert.equal(sessionIdFromSupabaseToken("garbage"), null);
  assert.equal(sessionIdFromSupabaseToken(null), null);
});

test("openSession stores the Supabase session id and refreshes it on a new sign-in", async () => {
  const db = makeFakeSessionsDb();
  await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", supabaseSessionId: SID_A, now: T0 });
  assert.equal(db.state.rows[0].supabase_session_id, SID_A);
  await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", supabaseSessionId: SID_B, now: T0 + 1000 });
  assert.equal(db.state.rows.length, 1);
  assert.equal(db.state.rows[0].supabase_session_id, SID_B);
});

test("revoking one device ends ONLY that device's Supabase session", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", supabaseSessionId: SID_A, now: T0 });
  await openSession(db, { email: EMAIL, deviceId: "device-bbbbbbbb", supabaseSessionId: SID_B, now: T0 });
  assert.equal(await revokeSession(db, EMAIL, a.jti, T0 + 10), true);
  assert.deepEqual(revokeCalls(db).map((c) => c.args), [{ p_email: EMAIL, p_session_id: SID_A }]);
});

test("a failing Supabase revoke never undoes or blocks the jti revoke", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", supabaseSessionId: SID_A, now: T0 });
  db.state.rpcError = { message: "auth schema unavailable" };
  assert.equal(await revokeSession(db, EMAIL, a.jti, T0 + 10), true);
  assert.ok(db.state.rows[0].revoked_at, "jti is revoked regardless");
});

test("a device without a stored Supabase session id (older row) revokes the jti only", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", now: T0 });
  assert.equal(await revokeSession(db, EMAIL, a.jti, T0 + 10), true);
  assert.equal(revokeCalls(db).length, 0);
});

test("revokeOtherSessions ends the Supabase sessions of the others and keeps the current device", async () => {
  const db = makeFakeSessionsDb();
  const cur = await openSession(db, { email: EMAIL, deviceId: "device-aaaaaaaa", supabaseSessionId: SID_A, now: T0 });
  await openSession(db, { email: EMAIL, deviceId: "device-bbbbbbbb", supabaseSessionId: SID_B, now: T0 });
  assert.equal(await revokeOtherSessions(db, EMAIL, cur.jti, T0 + 10), 1);
  assert.deepEqual(revokeCalls(db).map((c) => c.args.p_session_id), [SID_B]);
});
