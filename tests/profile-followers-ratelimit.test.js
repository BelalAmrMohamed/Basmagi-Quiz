import test from "node:test";
import assert from "node:assert/strict";
import { followCountsFor } from "../api/_follows.js";
import { handleStudentAction, PUBLIC_LIMITS } from "../api/_studentActions.js";
import { canShowFollowers } from "../public/src/shared/follows.js";
import { checkCounters } from "../scripts/recount-check.mjs";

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
