import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import jwt from "jsonwebtoken";

import {
  openSession,
  isSessionRevoked,
  revokeOtherSessions,
  removeAdminAndSessions,
  notifyNewDevice,
  _resetSessionCaches,
} from "../api/_sessions.js";
import { IMPORTANT_TYPES, MUTABLE_TYPES, safeHref } from "../api/_notifications.js";
import { installSessionRevokedWatcher } from "../public/src/shared/sessionWatcher.js";
import { makeFakeSessionsDb } from "./helpers/fake-sessions-db.js";

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = mem();
globalThis.sessionStorage = mem();

process.env.JWT_SECRET = "test-secret";
const { requireAdminLive } = await import("../api/_middleware.js");
const { switcherAvatarUrl } = await import("../api/auth.js");
const Accounts = await import("../public/src/shared/adminAccounts.js");

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const UA_CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const UA_SAFARI_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const EMAIL = "mod@example.com";
const T0 = Date.parse("2026-11-28T10:00:00Z");
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

beforeEach(() => _resetSessionCaches());

// ── 1. profile pictures in the account switcher ──────────────────────────────

test("switcherAvatarUrl keeps https, base64 images and picker presets, drops everything else", () => {
  assert.equal(switcherAvatarUrl("https://cdn.example.com/a.png"), "https://cdn.example.com/a.png");
  assert.equal(switcherAvatarUrl("data:image/jpeg;base64,AAAA"), "data:image/jpeg;base64,AAAA");
  assert.equal(switcherAvatarUrl("data:image/svg+xml;base64,AAAA"), "data:image/svg+xml;base64,AAAA", "generated default avatar");
  // The Featured Pictures picker stores a relative path: this is what used to fall back to the initial.
  assert.equal(switcherAvatarUrl("/assets/profile-featured/pictures/3.jpg"), "/assets/profile-featured/pictures/3.jpg");
  for (const bad of [null, undefined, "", 42, "http://x.com/a.png", "javascript:alert(1)", "//evil.com/a.png",
    "/assets/../secret.png", "/other/a.png", "data:text/html;base64,AAAA", "data:image/png;utf8,AAAA"]) {
    assert.equal(switcherAvatarUrl(bad), null, String(bad));
  }
  assert.equal(switcherAvatarUrl("data:image/jpeg;base64," + "A".repeat(150000)), null, "oversized data URL degrades to the initial");
  assert.ok(switcherAvatarUrl("data:image/jpeg;base64," + "A".repeat(149000)));
});

test("the client cache accepts the same shapes the server sends", () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const token = `${b64({ alg: "HS256" })}.${b64({ role: "admin", email: "p@x.com" })}.sig`;
  assert.equal(Accounts.upsertAccount({ access_token: "a", refresh_token: "r", user: { email: "p@x.com" } }, token), true);
  const shown = (url) => { Accounts.setAccountProfile("p@x.com", { displayName: "P", avatarUrl: url }); return Accounts.listAccounts().find((a) => a.email === "p@x.com").avatarUrl; };
  assert.equal(shown("/assets/profile-featured/pictures/3.jpg"), "/assets/profile-featured/pictures/3.jpg");
  assert.equal(shown("https://cdn.example.com/a.png"), "https://cdn.example.com/a.png");
  // Phase 3 hardening: pictures live in Storage, so the registry never caches a base64 copy.
  assert.equal(shown("data:image/png;base64,AAAA"), null);
  assert.equal(shown("/assets/../x.png"), null);
  assert.equal(shown("//evil.com/x.png"), null);
  assert.equal(shown("javascript:alert(1)"), null);
  assert.equal(shown("data:image/png;base64," + "A".repeat(150001)), null);
});

// ── 2. removing an admin ends their sessions ─────────────────────────────────

async function signInTwice(db) {
  const a = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 });
  const b = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-bbbbbbbb", userAgent: UA_SAFARI_IOS, now: T0 });
  return [a.jti, b.jti];
}
const tokenFor = (jti, email = EMAIL) => jwt.sign({ role: "admin", email }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "7d", jwtid: jti });

test("removing an admin revokes every session and the revoke survives the row delete", async () => {
  const db = makeFakeSessionsDb({ admins: [{ id: ADMIN_ID, email: EMAIL }, { id: "other", email: "other@example.com" }] });
  const [j1, j2] = await signInTwice(db);
  const other = await openSession(db, { email: "other@example.com", adminId: "other", deviceId: "device-cccccccc", userAgent: UA_CHROME_WIN, now: T0 });

  const out = await removeAdminAndSessions(db, "  MOD@Example.com ");
  assert.deepEqual(out, { ok: true });
  assert.equal(db.state.admins.some((a) => a.email === EMAIL), false, "admin row deleted");
  assert.equal(db.state.admins.length, 1);

  _resetSessionCaches(); // force the next answers to come from the database, not memory
  for (const jti of [j1, j2]) {
    assert.equal(await isSessionRevoked(db, jti), true, "rows survived (admin_id SET NULL) and stay revoked");
    await assert.rejects(requireAdminLive({ headers: { authorization: `Bearer ${tokenFor(jti)}` } }, db), /SESSION_REVOKED/);
  }
  assert.ok(db.state.rows.filter((r) => r.admin_email === EMAIL).every((r) => r.admin_id === null && r.revoked_at));
  assert.equal(await isSessionRevoked(db, other.jti), false, "other admins are untouched");
});

test("why the FK must be SET NULL: with CASCADE the revoked rows vanish and the old token would be active", async () => {
  const db = makeFakeSessionsDb({ admins: [{ id: ADMIN_ID, email: EMAIL }], fk: "cascade" });
  const [j1] = await signInTwice(db);
  await removeAdminAndSessions(db, EMAIL);
  _resetSessionCaches();
  assert.equal(await isSessionRevoked(db, j1), false, "fail-open: no row means active");
  const sql = read("../supabase/migrations/20261128140000_admin_sessions_keep_on_admin_delete.sql");
  assert.match(sql, /ON DELETE SET NULL/);
  assert.match(sql, /DROP CONSTRAINT/);
  assert.ok(sql.includes("\r\n") && !/[^\r]\n/.test(sql), "CRLF");
});

test("nothing is deleted when the revoke fails, and the revoke survives a failed delete", async () => {
  let db = makeFakeSessionsDb({ admins: [{ id: ADMIN_ID, email: EMAIL }] });
  await signInTwice(db);
  db.state.failWith = { message: "db down" };
  const failed = await removeAdminAndSessions(db, EMAIL);
  assert.equal(failed.ok, false);
  assert.equal(failed.stage, "revoke");
  assert.equal(db.state.admins.length, 1, "admin kept, so the removal can be retried");

  db = makeFakeSessionsDb({ admins: [{ id: ADMIN_ID, email: EMAIL }] });
  const [j1] = await signInTwice(db);
  db.state.deleteError = { message: "constraint" };
  const half = await removeAdminAndSessions(db, EMAIL);
  assert.equal(half.stage, "delete");
  _resetSessionCaches();
  assert.equal(await isSessionRevoked(db, j1), true, "sessions are already ended");
});

test("real database errors still fail open", async () => {
  const db = makeFakeSessionsDb({ failWith: { message: "boom" } });
  assert.equal(await isSessionRevoked(db, "5d1f1e0e-0000-4000-8000-000000000000"), false);
});

test("remove_admin goes through removeAdminAndSessions", () => {
  const src = read("../api/_admin/control.js");
  const at = src.indexOf('action === "remove_admin"');
  assert.ok(at > 0);
  assert.ok(src.slice(at, at + 1500).includes("removeAdminAndSessions(supabase, email)"));
});

test("a removed admin can no longer sign in again: /api/auth answers 403 and opens no session", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/auth/v1/user")) return res.end(JSON.stringify({ id: "u1", email: EMAIL, aud: "authenticated", role: "authenticated" }));
    return res.end("[]"); // admin_users: no row any more
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const saved = { ...process.env };
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.SUPABASE_SERVICE_KEY = "service-key";
  process.env.DEVELOPERS_EMAILS = "";
  try {
    const { default: handler } = await import("../api/auth.js");
    const out = {};
    const res = { setHeader() { }, status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; }, end() { return this; } };
    await handler({ method: "POST", headers: {}, body: { supabaseToken: "t.t.t", deviceId: "device-aaaaaaaa", fresh: true } }, res);
    assert.equal(out.status, 403);
    assert.ok(!seen.some((u) => u.includes("admin_sessions")), "no session row is opened");
  } finally {
    for (const k of ["SUPABASE_URL", "SUPABASE_SERVICE_KEY", "DEVELOPERS_EMAILS"]) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    server.close();
  }
});

// ── 3. instant sign-out of a revoked device ──────────────────────────────────

function makeHost(responder) {
  const calls = [];
  const host = {
    location: { origin: "https://quiz.test", href: "https://quiz.test/admin" },
    fetch: async (input, init) => { calls.push({ input, init }); return responder(input, init); },
  };
  return { host, calls };
}
const revokedResponse = () => new Response(JSON.stringify({ error: "x", code: "SESSION_REVOKED" }), { status: 401, headers: { "content-type": "application/json" } });
const auth = (t) => ({ headers: { Authorization: `Bearer ${t}` } });

test("watcher: a revoked admin token signs this device out once, and the caller still reads the body", async () => {
  let current = "tok-1";
  const fired = [];
  const { host } = makeHost(revokedResponse);
  assert.equal(installSessionRevokedWatcher({ host, getToken: () => current, onRevoked: (t) => { fired.push(t); } }), true);
  const [r1, r2] = await Promise.all([host.fetch("/api/admin", auth("tok-1")), host.fetch("/api/college-quiz?x=1", auth("tok-1"))]);
  assert.equal(r1.status, 401);
  assert.equal((await r1.json()).code, "SESSION_REVOKED", "original body untouched");
  assert.equal(r2.bodyUsed, false, "only the clone is read");
  assert.equal((await r2.json()).code, "SESSION_REVOKED");
  await tick();
  assert.deepEqual(fired, ["tok-1"], "no double firing");
  await host.fetch("/api/admin", auth("tok-1"));
  await tick();
  assert.equal(fired.length, 1, "no loop");
});

test("watcher: ignores requests without the current admin token, other origins, other codes", async () => {
  const fired = [];
  let responder = revokedResponse;
  const { host } = makeHost((...a) => responder(...a));
  installSessionRevokedWatcher({ host, getToken: () => "tok-now", onRevoked: (t) => { fired.push(t); } });

  const anon = await host.fetch("/api/admin", { method: "POST" });
  assert.equal(anon.bodyUsed, false);
  await host.fetch("https://other.example/api/admin", auth("tok-now"));
  await host.fetch("/not-api/thing", auth("tok-now"));
  await host.fetch("/api/admin", auth("tok-from-another-account"));
  await tick();
  assert.deepEqual(fired, []);

  responder = () => new Response(JSON.stringify({ error: "expired" }), { status: 401 });
  await host.fetch("/api/admin", auth("tok-now"));
  responder = () => new Response("not json", { status: 401 });
  await host.fetch("/api/admin", auth("tok-now"));
  responder = () => new Response(JSON.stringify({ code: "SESSION_REVOKED" }), { status: 403 });
  await host.fetch("/api/admin", auth("tok-now"));
  await tick();
  assert.deepEqual(fired, []);

  responder = revokedResponse;
  await host.fetch(new Request("https://quiz.test/api/admin", auth("tok-now")));
  await tick();
  assert.deepEqual(fired, ["tok-now"], "a Request object carrying the token counts");
});

test("watcher: a token that is no longer current (account switched meanwhile) is ignored; installing twice wraps once", async () => {
  let current = "tok-old";
  const fired = [];
  const { host } = makeHost(revokedResponse);
  installSessionRevokedWatcher({ host, getToken: () => current, onRevoked: (t) => { fired.push(t); } });
  const wrapped = host.fetch;
  assert.equal(installSessionRevokedWatcher({ host, getToken: () => current, onRevoked: () => { } }), false);
  assert.equal(host.fetch, wrapped);
  const pending = host.fetch("/api/admin", auth("tok-old"));
  current = "tok-new";
  await pending;
  await tick();
  assert.deepEqual(fired, []);
});

test("every requireAdminLive call site maps SESSION_REVOKED through handleAuthError", () => {
  for (const file of ["admin.js", "auth.js", "college-quiz.js", "upload-quiz.js", "ai-agent/chat.js"]) {
    const src = read(`../api/${file}`);
    for (const m of src.matchAll(/requireAdminLive\(req/g)) {
      const after = src.slice(m.index, m.index + 700);
      const optional = /expected|regular signed-in|anonymous student/.test(after); // optional-admin reads: a revoked token is just a visitor
      assert.ok(optional || after.includes("handleAuthError"), `${file}@${m.index} does not go through handleAuthError`);
    }
  }
  assert.match(read("../api/ai-agent/chat.js"), /err\.message === "SESSION_REVOKED"\) \{\r?\n\s*handleAuthError/);
  assert.match(read("../api/_middleware.js"), /code: "SESSION_REVOKED"/);
  assert.match(read("../public/src/shared/adminAuth.js"), /installSessionRevokedWatcher\(\{ getToken, onRevoked: endRevokedSession \}\)/);
});

// ── 4. "new device signed in" notification ───────────────────────────────────

const pushes = (db) => db.state.rpcCalls.filter((c) => c.name === "push_admin_notification");

test("a second device notifies the admin; the first session ever does not", async () => {
  const db = makeFakeSessionsDb();
  const first = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 });
  assert.equal(first.status, "ok");
  assert.equal(pushes(db).length, 0, "welcome already covers the first sign-in");

  const second = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-bbbbbbbb", userAgent: UA_CHROME_WIN, now: T0 + 1000 });
  const [call] = pushes(db);
  assert.equal(pushes(db).length, 1);
  assert.equal(call.args.p_recipient, ADMIN_ID);
  assert.equal(call.args.p_type, "new_device");
  assert.equal(call.args.p_title, "تسجيل دخول من جهاز جديد");
  assert.equal(call.args.p_body, "Chrome على Windows");
  assert.equal(call.args.p_href, "/settings#devices");
  assert.equal(call.args.p_dedupe_key, `new_device:${second.jti}`);
  assert.match(call.args.p_type, /^[a-z][a-z_]{1,39}$/);
  assert.match(call.args.p_href, /^\/([^/\\]|$)/, "the table CHECK");
});

test("no notification for renewals, developer-only owners, or a failed first-session lookup", async () => {
  const db = makeFakeSessionsDb();
  await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 });
  await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-bbbbbbbb", userAgent: UA_CHROME_WIN, now: T0 });
  db.state.rpcCalls.length = 0;
  await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-bbbbbbbb", userAgent: UA_CHROME_WIN, now: T0 + 5000 });
  assert.equal(pushes(db).length, 0, "renewal on a known device");

  const owner = makeFakeSessionsDb();
  await openSession(owner, { email: "dev@example.com", adminId: null, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN });
  await openSession(owner, { email: "dev@example.com", adminId: null, deviceId: "device-bbbbbbbb", userAgent: UA_CHROME_WIN });
  assert.equal(owner.state.rpcCalls.length, 0, "no admin_users.id, no inbox");
  assert.equal(await notifyNewDevice(owner, { adminId: null, jti: "x", label: "y" }), null);
});

test("signing in again on a remotely revoked device notifies only for an explicit fresh sign-in", async () => {
  const db = makeFakeSessionsDb();
  const a = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 });
  await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-bbbbbbbb", userAgent: UA_CHROME_WIN, now: T0 });
  await revokeOtherSessions(db, EMAIL, null, T0 + 1);
  db.state.rpcCalls.length = 0;

  const silent = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, now: T0 + 2 });
  assert.equal(silent.status, "revoked");
  assert.equal(pushes(db).length, 0);

  const fresh = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN, fresh: true, now: T0 + 3 });
  assert.equal(fresh.status, "ok");
  assert.notEqual(fresh.jti, a.jti);
  assert.equal(pushes(db).length, 1);
  assert.equal(pushes(db)[0].args.p_dedupe_key, `new_device:${fresh.jti}`);
});

test("a failing or throwing notification never blocks sign-in", async () => {
  const db = makeFakeSessionsDb();
  await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-aaaaaaaa", userAgent: UA_CHROME_WIN });
  db.state.rpcError = { message: "rpc down" };
  const viaError = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-bbbbbbbb", userAgent: UA_CHROME_WIN });
  assert.equal(viaError.status, "ok");
  db.state.rpcError = null;
  db.rpc = async () => { throw new Error("network"); };
  const viaThrow = await openSession(db, { email: EMAIL, adminId: ADMIN_ID, deviceId: "device-cccccccc", userAgent: UA_CHROME_WIN });
  assert.equal(viaThrow.status, "ok");
  assert.equal(db.state.rows.length, 3);
});

test("new_device is important, not mutable, and the client lists match the server", () => {
  assert.ok(IMPORTANT_TYPES.includes("new_device"));
  assert.ok(!MUTABLE_TYPES.includes("new_device"));
  assert.equal(safeHref("/settings#devices"), "/settings#devices");
  const client = read("../public/src/components/notification-center/notification-center.js");
  const important = [...client.match(/const IMPORTANT = new Set\(\[([^\]]*)\]\)/)[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...important].sort(), [...IMPORTANT_TYPES].sort());
  const mutable = [...client.slice(client.indexOf("export const MUTABLE_TYPES")).split("];")[0].matchAll(/type: "([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...mutable].sort(), [...MUTABLE_TYPES].sort());
  assert.match(client, /new_device: '/, "icon");
});

test("the settings page scrolls to the dynamically built devices card for #devices", () => {
  const src = read("../public/src/features/settings/devices.js");
  assert.match(src, /location\.hash !== "#devices"/);
  assert.match(src, /addEventListener\("hashchange"/);
  assert.match(src, /parent\.append\(card\);\r?\n\s*scrollToDevicesIfRequested\(\);/);
  assert.ok(!src.includes("prefers-reduced-motion"));
});
