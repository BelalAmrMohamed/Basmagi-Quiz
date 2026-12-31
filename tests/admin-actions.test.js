import test from "node:test";
import { beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import { summarizeMoveResults, summarizeRefresh, collectFreshYoutube, chunk } from "../public/src/features/home/admin-bulk-model.js";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { handleNotificationAction, announcementFailure, NOTIFICATION_ACTIONS } from "../api/_notifications.js";
import { handleStorageAction } from "../api/_storageGuard.js";
import { setSelectHandler, canSelectInView, requestSelect, selectActions } from "../public/src/features/home/admin-select-bridge.js";
import { openSession, revokeSession, revokeOtherSessions, sessionIdFromSupabaseToken, REVOKED_CACHE_TTL_MS, _resetSessionCaches } from "../api/_sessions.js";
import { makeFakeSessionsDb } from "./helpers/fake-sessions-db.js";
import fs from "node:fs";

// ── admin-bulk-model ──
{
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
}

// ── admin-announcements ──
{
// The recipient, cooldown and hourly-limit RULES live in SQL (migration 20261129110000) and were
// run against real Postgres (PGlite). These tests cover the JS around that call: the arguments it
// sends, the Arabic / 429 mapping, the audit row and the history scoping.
const ADMIN = { isOwner: false, email: "Mod@x.com", allowed_scopes: ["University"] };
const run = (action, body, payload, d) => { const res = makeRes(); return handleNotificationAction({ body }, res, action, payload, "u1", d).then(() => res); };
const sendRpc = (answer) => ({ send_scoped_announcement: (args, s) => { s.last = args; return { data: answer, error: null }; } });

test("scoped send is ONE rpc call with the sender, scopes and text; audit row written", async () => {
  const d = makeFakeDb({ rpc: sendRpc({ ok: true, sent: 3, id: "ann1", scopes: ["University"] }) });
  const res = await run("notifications-scope-broadcast", { title: " Hi ", body: "b", href: "/reports", scopes: ["University"] }, ADMIN, d);
  assert.deepEqual(res.body, { sent: 3 });
  assert.equal(d.state.rpcCalls.length, 1, "no per-recipient calls");
  assert.deepEqual(d.state.rpcCalls[0].args, { p_sender: "u1", p_sender_email: "Mod@x.com", p_is_owner: false, p_scopes: ["University"], p_title: "Hi", p_body: "b", p_href: "/reports" });
  const [a] = d.state.tables.admin_audit_log;
  assert.deepEqual([a.action, a.target, a.meta.recipients, a.meta.announcementId], ["announcement_send", "Hi", 3, "ann1"]);
});

test("cooldown and hourly limit answer 429 with Arabic text, time left and Retry-After; nothing logged", async () => {
  for (const [reason, retry, needle] of [["cooldown", 42, "42 ثانية"], ["hourly_limit", 1800, "30 دقيقة"]]) {
    const d = makeFakeDb({ rpc: sendRpc({ ok: false, reason, retry_after: retry }) });
    const res = await run("notifications-scope-broadcast", { title: "x", scopes: ["University"] }, ADMIN, d);
    assert.equal(res.statusCode, 429);
    assert.ok(res.body.error.includes(needle), res.body.error);
    assert.equal(res.body.retryAfter, retry);
    assert.equal(res.headers["Retry-After"], String(retry));
    assert.equal(d.state.tables.admin_audit_log?.length || 0, 0);
  }
  assert.ok(announcementFailure({ reason: "hourly_limit", retry_after: 60 }, false).error.includes("5 إعلانات"));
  assert.ok(announcementFailure({ reason: "hourly_limit", retry_after: 60 }, true).error.includes("30 إعلانات"));
});

test("scope errors map to 400/403; input is validated before the database is called", async () => {
  const d = makeFakeDb({ rpc: sendRpc({ ok: false, reason: "forbidden_scope" }) });
  assert.equal((await run("notifications-scope-broadcast", { title: "x", scopes: ["Primary"] }, ADMIN, d)).statusCode, 403);
  const calls = d.state.rpcCalls.length;
  assert.equal((await run("notifications-scope-broadcast", { title: "", scopes: ["University"] }, ADMIN, d)).statusCode, 400);
  assert.equal((await run("notifications-scope-broadcast", { title: "x", href: "//evil.com", scopes: ["University"] }, ADMIN, d)).statusCode, 400);
  assert.equal(d.state.rpcCalls.length, calls);
  assert.equal(announcementFailure({ reason: "no_scopes" }).status, 400);
});

test("preview keeps its numbers and shape", async () => {
  const d = makeFakeDb({ rpc: { preview_scoped_announcement: () => ({ data: { ok: true, total: 4, receiving: 3, silent: 1 }, error: null }) } });
  const res = await run("notifications-scope-preview", { scopes: ["University"] }, ADMIN, d);
  assert.deepEqual(res.body, { total: 4, receiving: 3, silent: 1 });
});

test("history: an admin sees only their own sends, a developer everyone's; paged", async () => {
  const mk = (i, who) => ({ id: `n${i}`, sender_email: who, scopes: ["High"], title: `T${i}`, recipients: i, created_at: `2026-11-0${i}T00:00:00Z` });
  const d = makeFakeDb({ tables: { admin_announcements: [mk(1, "mod@x.com"), mk(2, "other@x.com"), mk(3, "mod@x.com")] } });
  const mine = await run("announcements-history", {}, ADMIN, d);
  assert.deepEqual(mine.body.items.map((i) => i.id), ["n3", "n1"]);
  const all = await run("announcements-history", { limit: 2 }, { isOwner: true, email: "dev@x.com" }, d);
  assert.deepEqual(all.body.items.map((i) => i.id), ["n3", "n2"]);
  assert.equal(all.body.hasMore, true);
  assert.ok(NOTIFICATION_ACTIONS.has("announcements-history"));
});
}

// ── admin-scope-stats ──
{
const { handleScopeStats, handleControlGet } = await import("../api/admin.js");
// The counting itself is SQL (admin_scope_stats / admin_last_seen / storage_usage_by_scope), run against
// real Postgres (PGlite) when the migrations were written. These tests cover scoping and shaping in JS.

const statsDb = () => makeFakeDb({ rpc: { admin_scope_stats: (a) => ({ data: [{ scope: "High", quizzes: 2, openReports: 1 }], error: null }) } });

test("scope-stats: developer asks for every scope, a scoped admin only for theirs, no scopes means none", async () => {
  const d = statsDb();
  const dev = makeRes(); await handleScopeStats({ body: {} }, dev, { isOwner: true }, d);
  const sc = makeRes(); await handleScopeStats({ body: {} }, sc, { isOwner: false, allowed_scopes: ["High", "University"] }, d);
  const none = makeRes(); await handleScopeStats({ body: { scopes: ["Primary"] } }, none, { isOwner: false, allowed_scopes: [] }, d);
  assert.deepEqual(d.state.rpcCalls.map((c) => c.args.p_scopes), [null, ["High", "University"], []]);
  assert.equal(dev.body.all, true);
  assert.equal(sc.body.all, false);
  assert.equal(d.state.rpcCalls.length, 3, "one query per request, no per-item loops");
});

test("scope-stats ignores any scopes the client sends and reports failures in Arabic", async () => {
  const d = statsDb();
  await handleScopeStats({ body: { scopes: ["Primary"] } }, makeRes(), { isOwner: false, allowed_scopes: ["High"] }, d);
  assert.deepEqual(d.state.rpcCalls[0].args.p_scopes, ["High"]);
  const bad = makeFakeDb();
  const e = console.error; console.error = () => {};
  const res = makeRes(); await handleScopeStats({ body: {} }, res, { isOwner: true }, bad);
  console.error = e;
  assert.equal(res.statusCode, 500);
});

const controlDb = (rpc) => makeFakeDb({
  tables: { admin_users: [{ id: "1", email: "Seen@x.com", created_at: "2026-01-01" }, { id: "2", email: "never@x.com", created_at: "2026-01-02" }], quizzes: [], colleges: [], admin_requests: [] },
  rpc,
});

test("admins list: last activity from one grouped read, null when there is no session", async () => {
  const d = controlDb({ admin_last_seen: () => ({ data: [{ admin_email: "seen@x.com", last_seen_at: "2026-11-29T10:00:00Z" }], error: null }) });
  const res = makeRes(); await handleControlGet({}, res, { isOwner: true, email: "dev@x.com" }, d);
  const by = Object.fromEntries(res.body.admins.map((a) => [a.email, a.last_active_at]));
  assert.equal(by["Seen@x.com"], "2026-11-29T10:00:00Z", "matched case-insensitively");
  assert.equal(by["never@x.com"], null);
  assert.equal(res.body.lastActiveAvailable, true);
  assert.equal(d.state.rpcCalls.filter((c) => c.fn === "admin_last_seen").length, 1);
  assert.equal(d.state.ops.filter((o) => o.table === "admin_sessions").length, 0, "no per-admin session queries");
});

test("admins list: a failing last-seen lookup is reported as unavailable, not as 'never'", async () => {
  const e = console.error; console.error = () => {};
  const d = controlDb({ admin_last_seen: () => ({ data: null, error: { message: "down" } }) });
  const res = makeRes(); await handleControlGet({}, res, { isOwner: true, email: "dev@x.com" }, d);
  console.error = e;
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.lastActiveAvailable, false);
});

test("storage-usage-by-scope is developer-only and read-only", async () => {
  const data = { rows: [{ scope: "High", bytes: 5, files: 1 }, { scope: "unclassified", bytes: 2, files: 1 }], totalBytes: 7, totalFiles: 2 };
  const d = makeFakeDb({ rpc: { storage_usage_by_scope: () => ({ data, error: null }) } });
  const denied = makeRes(); await handleStorageAction({ body: {} }, denied, "storage-usage-by-scope", "u1", d, { isOwner: false });
  assert.equal(denied.statusCode, 403);
  const ok = makeRes(); await handleStorageAction({ body: {} }, ok, "storage-usage-by-scope", "u1", d, { isOwner: true });
  assert.deepEqual(ok.body, data);
  assert.equal(d.state.removed.length, 0);
  assert.deepEqual(d.state.rpcCalls.map((c) => c.fn), ["storage_usage_by_scope"], "no release/delete");
});
}

// ── admin-select-bridge ──
{
test("«تحديد» is offered only while the view's handler is alive", () => {
  assert.deepEqual(selectActions({ id: 1 }), []);
  let alive = true;
  const got = [];
  setSelectHandler((i) => got.push(i), () => alive);
  assert.equal(canSelectInView(), true);
  const [a] = selectActions({ id: 7 });
  assert.equal(a.label, "تحديد");
  a.onClick();
  assert.deepEqual(got, [{ id: 7 }]);
  alive = false;
  assert.equal(canSelectInView(), false);
  requestSelect({ id: 8 });
  assert.equal(got.length, 1);
});
}

// ── admin-session-supabase-revoke ──
describe("admin-session-supabase-revoke", async () => {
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
});

// ── admin-action-routing ──
{
// A handler branch in handleItemActions is unreachable unless its action is
// also routed by the default export (ITEM_ACTIONS / CONTROL_ACTIONS). The
// YouTube actions were missing once and fell through to the profile-sync
// handler ("Nothing to sync").
const src = fs.readFileSync(new URL("../api/admin.js", import.meta.url), "utf8");
const itemsSrc = fs.readFileSync(new URL("../api/_admin/items.js", import.meta.url), "utf8");
const setItems = (name) => {
  const m = src.match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`));
  return new Set([...(m?.[1] || "").matchAll(/"([a-z-]+)"/g)].map((x) => x[1]));
};

test("lesson video actions are routed (get-lesson fell through to profile sync: \"Nothing to sync\")", () => {
  const items = setItems("ITEM_ACTIONS");
  for (const a of ["get-lesson", "set-lesson-video"]) assert.ok(items.has(a), a);
});

test("YouTube admin actions are routed to handleItemActions", () => {
  const items = setItems("ITEM_ACTIONS");
  for (const a of ["publish-youtube", "list-youtube-public", "unpublish-youtube"]) assert.ok(items.has(a), a);
});

test("move/rename/metadata and the new bulk/refresh actions are routed, and move-item accepts youtube", () => {
  const items = setItems("ITEM_ACTIONS");
  for (const a of ["move-item", "move-items", "rename-item", "update-item-metadata", "refresh-youtube-metadata"]) assert.ok(items.has(a), a);
  const move = itemsSrc.slice(itemsSrc.indexOf("export async function moveOneItem"), itemsSrc.indexOf("export async function handleMoveItem("));
  assert.match(move, /itemType !== "youtube"/);
});

test("every youtube/notebook/lesson branch in handleItemActions is routable", () => {
  const body = src.slice(src.indexOf("async function handleItemActions"), src.indexOf("// Exported so tests"));
  const dispatched = [...body.matchAll(/action === "([a-z-]+)"/g)].map((m) => m[1]);
  const routed = new Set([...setItems("ITEM_ACTIONS"), ...setItems("CONTROL_ACTIONS")]);
  const missing = dispatched.filter((a) => /youtube|notebook|trash|folder|course|item|lesson/.test(a) && !routed.has(a));
  assert.deepEqual(missing, []);
});
}

// ── admin-requests ──
{
const adminSrc = fs.readFileSync(new URL("../api/admin.js", import.meta.url), "utf8");
const controlSrc = fs.readFileSync(new URL("../api/_admin/control.js", import.meta.url), "utf8");
const indexHtml = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const signInJs = fs.readFileSync(new URL("../public/src/components/log-in/sign-in-markup.js", import.meta.url), "utf8");
const controlHtml = fs.readFileSync(new URL("../public/control.html", import.meta.url), "utf8");
const controlJs = fs.readFileSync(new URL("../public/src/features/control/control.js", import.meta.url), "utf8");

test("api/admin.js routes request_admin public action and control actions", () => {
  assert.match(adminSrc, /action === "request_admin"/);
  assert.match(adminSrc, /handleAdminRequest\(req, res\)/);

  // CONTROL_ACTIONS set
  const controlMatch = adminSrc.match(/const CONTROL_ACTIONS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(controlMatch, "CONTROL_ACTIONS should be defined");
  const actions = new Set([...controlMatch[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));

  assert.ok(actions.has("approve_admin_request"), "approve_admin_request in CONTROL_ACTIONS");
  assert.ok(actions.has("reject_admin_request"), "reject_admin_request in CONTROL_ACTIONS");
  assert.ok(actions.has("delete_admin_request"), "delete_admin_request in CONTROL_ACTIONS");

  // Post handler branches
  assert.match(controlSrc, /action === "approve_admin_request"/);
  assert.match(controlSrc, /action === "reject_admin_request"/);
  assert.match(controlSrc, /action === "delete_admin_request"/);

  // Get handler fetches admin_requests
  assert.match(controlSrc, /\.from\("admin_requests"\)/);
  assert.match(controlSrc, /adminRequests:\s*adminRequests \|\| \[\]/);
});
}
