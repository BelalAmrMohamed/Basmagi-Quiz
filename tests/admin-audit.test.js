import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { recordAudit, handleAuditList, AUDIT_ACTIONS } from "../api/_audit.js";
import { handleStorageAction } from "../api/_storageGuard.js";

process.env.JWT_SECRET = "test-secret";
const { handleControlPost, handleTrashRestore } = await import("../api/admin.js");
const { handleSessionAction } = await import("../api/auth.js");

const OWNER = { isOwner: true, email: "Dev@x.com" };
const rowsOf = (d) => d.state.tables.admin_audit_log;
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test("recordAudit stores a normalised row", async () => {
  const d = makeFakeDb();
  assert.equal(await recordAudit(d, { actorEmail: " Dev@X.com ", actorAdminId: "id1", action: "trash_purge", target: "t".repeat(900), meta: { n: 2 } }), true);
  const [r] = rowsOf(d);
  assert.equal(r.actor_email, "dev@x.com");
  assert.equal(r.actor_admin_id, "id1");
  assert.equal(r.target.length, 500);
  assert.deepEqual(r.meta, { n: 2 });
});

test("recordAudit never throws: failing insert, throwing client, hanging insert, bad input", async () => {
  await quiet(async () => {
    const failing = makeFakeDb({ failTables: ["admin_audit_log"] });
    assert.equal(await recordAudit(failing, { actorEmail: "a@x.com", action: "admin_add" }), false);
    const throwing = makeFakeDb();
    throwing.state.throwTables.add("admin_audit_log");
    assert.equal(await recordAudit(throwing, { actorEmail: "a@x.com", action: "admin_add" }), false);
    const hanging = makeFakeDb({ hangTables: ["admin_audit_log"] });
    const t0 = Date.now();
    assert.equal(await recordAudit(hanging, { actorEmail: "a@x.com", action: "admin_add" }, { timeoutMs: 30 }), false);
    assert.ok(Date.now() - t0 < 1000, "does not wait on a stuck database");
    const d = makeFakeDb();
    for (const bad of [{}, { actorEmail: "a@x.com", action: "Bad Action" }, { actorEmail: "", action: "admin_add" }, { actorEmail: "a@x.com", action: "x" }]) {
      assert.equal(await recordAudit(d, bad), false);
    }
    assert.equal(rowsOf(d)?.length || 0, 0);
    assert.equal(await recordAudit(null, { actorEmail: "a@x.com", action: "admin_add" }), false);
  });
});

test("recordAudit truncates oversized meta instead of failing", async () => {
  const d = makeFakeDb();
  await recordAudit(d, { actorEmail: "a@x.com", action: "admin_add", meta: { big: "x".repeat(5000) } });
  assert.deepEqual(rowsOf(d)[0].meta, { truncated: true });
});

test("add_admin, remove_admin and update_scopes each write exactly one row", async () => {
  const d = makeFakeDb({ tables: { admin_users: [{ id: "u1", email: "mod@x.com", allowed_scopes: ["High"] }], admin_sessions: [] } });
  const call = async (body) => { const res = makeRes(); await handleControlPost({ body }, res, OWNER, d); return res; };
  assert.equal((await call({ action: "add_admin", email: "New@x.com" })).statusCode, 200);
  assert.equal((await call({ action: "update_scopes", email: "mod@x.com", scopes: ["High", "University"] })).statusCode, 200);
  assert.equal((await call({ action: "remove_admin", email: "mod@x.com" })).statusCode, 200);
  const log = rowsOf(d);
  assert.deepEqual(log.map((r) => r.action), ["admin_add", "admin_scopes_change", "admin_remove"]);
  assert.equal(log[0].target, "new@x.com");
  assert.deepEqual(log[1].meta, { before: ["High"], after: ["High", "University"] });
  assert.equal(log[2].target, "mod@x.com");
  assert.ok(log.every((r) => r.actor_email === "dev@x.com"));
});

test("a failed add_admin or scope change writes nothing", async () => {
  const d = makeFakeDb({ tables: { admin_users: [] }, failTables: ["admin_users"] });
  await quiet(async () => {
    await handleControlPost({ body: { action: "add_admin", email: "a@x.com" } }, makeRes(), OWNER, d);
    await handleControlPost({ body: { action: "update_scopes", email: "a@x.com", scopes: [] } }, makeRes(), OWNER, d);
  });
  assert.equal(rowsOf(d)?.length || 0, 0);
});

test("trash restore writes one row per request, even for several items", async () => {
  const t = (id, title) => ({ id, item_type: "quiz", original_id: `o-${id}`, batch_id: `b-${id}`, deleted_by: "u1", education_type: "High", deleted_at: "2026-11-01", expires_at: "2026-12-01", snapshot: { id: `o-${id}`, title, password: "x", data: {} } });
  const d = makeFakeDb({ tables: { trash_items: [t("t1", "Q1"), t("t2", "Q2")], quizzes: [] } });
  const res = makeRes();
  await handleTrashRestore({ body: { trashItemIds: ["t1", "t2"] } }, res, { isOwner: false, email: "m@x.com", allowed_scopes: ["High"] }, "u1", d);
  assert.equal(res.body.restored, 2);
  assert.equal(d.state.tables.quizzes.length, 2);
  assert.equal(rowsOf(d).length, 1);
  assert.equal(rowsOf(d)[0].action, "trash_restore");
  assert.equal(rowsOf(d)[0].meta.restored, 2);
  // not allowed -> nothing restored, nothing logged
  const denied = makeRes();
  await handleTrashRestore({ body: { trashItemIds: ["zzz"] } }, denied, { isOwner: false, email: "m@x.com", allowed_scopes: ["High"] }, "u1", d);
  assert.equal(rowsOf(d).length, 1);
});

test("storage cleanup writes one row with the removed count", async () => {
  const d = makeFakeDb({ rpc: {
    storage_orphans: () => ({ data: [{ bucket: "quiz-media", path: "a.png", size: 10 }, { bucket: "quiz-media", path: "b.png", size: 5 }], error: null }),
    storage_release: () => ({ data: 2, error: null }),
  } });
  const res = makeRes();
  await handleStorageAction({ body: {} }, res, "storage-orphans-delete", "u1", d, { isOwner: true, email: "dev@x.com" });
  assert.equal(res.body.removed, 2);
  assert.equal(rowsOf(d).length, 1);
  assert.deepEqual([rowsOf(d)[0].action, rowsOf(d)[0].meta], ["storage_cleanup", { removed: 2, bytes: 15 }]);
});

test("revoking other devices writes one row", async () => {
  const d = makeFakeDb({ tables: { admin_sessions: [
    { jti: "j1", admin_email: "m@x.com", revoked_at: null }, { jti: "j2", admin_email: "m@x.com", revoked_at: null } ] } });
  const token = jwt.sign({ role: "admin", email: "m@x.com", id: "u1" }, "test-secret");
  const res = makeRes();
  await handleSessionAction({ headers: { authorization: `Bearer ${token}` }, body: {} }, res, "revokeOthers", d);
  assert.equal(res.statusCode, 200);
  assert.equal(rowsOf(d).length, 1);
  assert.deepEqual([rowsOf(d)[0].action, rowsOf(d)[0].meta], ["sessions_revoke_others", { revoked: 2 }]);
});

test("every audit action has an Arabic label in the UI and passes the slug rule", async () => {
  const { AUDIT_LABELS } = await import("../public/src/features/control/audit-log.js");
  for (const a of AUDIT_ACTIONS) {
    assert.match(a, /^[a-z][a-z_]{1,59}$/);
    assert.ok(AUDIT_LABELS[a], a);
  }
});

test("audit-log-list is developer-only, pages, and filters by actor and action", async () => {
  const mk = (i, actor, action) => ({ id: `r${i}`, actor_email: actor, action, target: "t", meta: {}, created_at: `2026-11-0${i}T00:00:00Z` });
  const d = makeFakeDb({ tables: { admin_audit_log: [mk(1, "a@x.com", "admin_add"), mk(2, "b@x.com", "trash_purge"), mk(3, "a@x.com", "trash_purge"), mk(4, "a@x.com", "admin_add")] } });
  const forbidden = makeRes();
  await handleAuditList({ body: {} }, forbidden, { isOwner: false }, d);
  assert.equal(forbidden.statusCode, 403);
  const p1 = makeRes();
  await handleAuditList({ body: { limit: 2 } }, p1, OWNER, d);
  assert.deepEqual(p1.body.items.map((i) => i.id), ["r4", "r3"]);
  assert.equal(p1.body.hasMore, true);
  assert.deepEqual(p1.body.actors, ["a@x.com", "b@x.com"]);
  const p2 = makeRes();
  await handleAuditList({ body: { limit: 2, before: p1.body.items[1].createdAt } }, p2, OWNER, d);
  assert.deepEqual(p2.body.items.map((i) => i.id), ["r2", "r1"]);
  assert.equal(p2.body.hasMore, false);
  assert.equal(p2.body.actors, undefined);
  const f = makeRes();
  await handleAuditList({ body: { actor: "A@x.com", kind: "trash_purge" } }, f, OWNER, d);
  assert.deepEqual(f.body.items.map((i) => i.id), ["r3"]);
  const bad = makeRes();
  await handleAuditList({ body: { kind: "DROP TABLE" } }, bad, OWNER, d);
  assert.equal(bad.statusCode, 400);
});
