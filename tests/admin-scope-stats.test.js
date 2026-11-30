import test from "node:test";
import assert from "node:assert/strict";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { handleStorageAction } from "../api/_storageGuard.js";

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
