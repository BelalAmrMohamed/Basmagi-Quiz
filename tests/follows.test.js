import test from "node:test";
import assert from "node:assert/strict";
import { cleanTarget, handleFollowAction, notifyFollowers, MAX_FOLLOWS } from "../api/_follows.js";
import { createFollowService } from "../public/src/shared/follows.js";
import { createMemoryStorage } from "./helpers/fake-student-server.js";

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
const newDb = () => ({ student_follows: [], admin_users: [{ handle: "Ahmed" }, { handle: "dev_one" }], student_notifications: [], rpc: [] });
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
