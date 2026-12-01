import test from "node:test";
import assert from "node:assert/strict";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { planTrashEmpty, trashWarnDays } from "../api/_trash.js";

const { handleTrashEmpty, handleTrashList } = await import("../api/admin.js");

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // scoped admin under test
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // another admin
const url = (k) => `https://x.supabase.co/storage/v1/object/public/quiz-media/${k}`;
const quizSnap = (title, key) => ({ title, data: { questions: [{ image: url(key) }] } });

function rows() {
  const deletedAt = new Date(Date.now() - 86400e3).toISOString();
  const expiresAt = new Date(Date.now() + 29 * 86400e3).toISOString();
  const t = (id, type, by, scope, snapshot = { name: id }) => ({ id, item_type: type, original_id: `o-${id}`, batch_id: `b-${id}`, deleted_by: by, education_type: scope, snapshot, deleted_at: deletedAt, expires_at: expiresAt });
  return [
    t("own-uni-quiz", "quiz", A, "University", quizSnap("Q-own", "images/own.png")),
    t("own-high-folder", "folder", A, "High"),
    t("other-uni-quiz", "quiz", B, "University", quizSnap("Q-other", "images/other.png")),
    t("removed-uni", "folder", null, "University"),
    t("other-primary", "folder", B, "Primary"),
  ];
}
const db = (extra = {}) => makeFakeDb({ tables: { trash_items: rows(), admin_users: [{ id: A, email: "a@x.com", display_name: "Ali" }, { id: B, email: "b@x.com", display_name: null }], admin_audit_log: [] }, ...extra });
const ids = (list) => list.map((r) => r.id).sort();

test("plan: a scoped admin purges only what they deleted; the rest of their scopes is skipped", async () => {
  const plan = await planTrashEmpty(db(), { isOwner: false, allowed_scopes: ["University", "High"] }, A);
  assert.deepEqual(ids(plan.purge), ["own-high-folder", "own-uni-quiz"]);
  assert.equal(plan.skipped, 2, "B's University item + the item whose deleter was removed");
  assert.deepEqual(plan.byType, { quiz: 1, folder: 1 });
});

test("plan: a developer purges everything, nothing is skipped", async () => {
  const plan = await planTrashEmpty(db(), { isOwner: true, allowed_scopes: [] }, null);
  assert.equal(plan.purge.length, 5);
  assert.equal(plan.skipped, 0);
});

test("plan: an admin with no scopes can only purge their own rows and skips nothing", async () => {
  const plan = await planTrashEmpty(db(), { isOwner: false, allowed_scopes: [] }, A);
  assert.deepEqual(ids(plan.purge), ["own-high-folder", "own-uni-quiz"]);
  assert.equal(plan.skipped, 0);
  const none = await planTrashEmpty(db(), { isOwner: false, allowed_scopes: [] }, "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  assert.equal(none.purge.length, 0);
});

test("plan: rows with a null or removed deleted_by are never purged by a non-developer", async () => {
  const plan = await planTrashEmpty(db(), { isOwner: false, allowed_scopes: ["University"] }, A);
  assert.ok(!plan.purge.some((r) => r.id === "removed-uni"));
  // and a caller without an admin id (should not happen for non-developers) purges nothing
  const noId = await planTrashEmpty(db(), { isOwner: false, allowed_scopes: ["University"] }, null);
  assert.equal(noId.purge.length, 0);
});

test("handler: dryRun reports exactly what would go and deletes nothing", async () => {
  const d = db();
  const res = makeRes();
  await handleTrashEmpty({ body: { all: true, dryRun: true } }, res, { isOwner: false, email: "a@x.com", allowed_scopes: ["University", "High"] }, A, d);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { dryRun: true, willPurge: 2, byType: { quiz: 1, folder: 1 }, skipped: 2, isOwner: false });
  assert.equal(d.state.tables.trash_items.length, 5);
  assert.equal(d.state.removed.length, 0);
});

test("handler: scoped purge deletes only own rows and media, reports skipped, writes one audit row", async () => {
  const d = db();
  const res = makeRes();
  await handleTrashEmpty({ body: { all: true } }, res, { isOwner: false, email: "A@x.com", allowed_scopes: ["University", "High"] }, A, d);
  assert.equal(res.statusCode, 200);
  assert.deepEqual({ purged: res.body.purged, skipped: res.body.skipped }, { purged: 2, skipped: 2 });
  assert.deepEqual(ids(d.state.tables.trash_items), ["other-primary", "other-uni-quiz", "removed-uni"]);
  assert.deepEqual(d.state.removed, ["images/own.png"], "only the purged quiz's media is removed");
  const audit = d.state.tables.admin_audit_log;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "trash_purge");
  assert.equal(audit[0].actor_email, "a@x.com");
  assert.equal(audit[0].meta.count, 2);
  assert.equal(audit[0].meta.skipped, 2);
  assert.equal(audit[0].meta.mode, "all");
});

test("handler: a developer purges everything", async () => {
  const d = db();
  const res = makeRes();
  await handleTrashEmpty({ body: { all: true } }, res, { isOwner: true, email: "dev@x.com" }, null, d);
  assert.equal(res.body.purged, 5);
  assert.equal(d.state.tables.trash_items.length, 0);
  assert.equal(d.state.tables.admin_audit_log[0].meta.owner, true);
});

test("handler: nothing to purge answers purged 0 with the skipped count, no audit row", async () => {
  const d = db();
  const res = makeRes();
  await handleTrashEmpty({ body: { all: true } }, res, { isOwner: false, email: "c@x.com", allowed_scopes: ["Primary"] }, "cccccccc-cccc-4ccc-8ccc-cccccccccccc", d);
  assert.deepEqual(res.body, { success: true, purged: 0, skipped: 1 });
  assert.equal(d.state.tables.trash_items.length, 5);
  assert.equal(d.state.tables.admin_audit_log.length, 0);
});

test("handler: a failing audit table does not fail the purge", async () => {
  const d = db({ failTables: ["admin_audit_log"] });
  const res = makeRes();
  await handleTrashEmpty({ body: { all: true } }, res, { isOwner: false, email: "a@x.com", allowed_scopes: ["University"] }, A, d);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.purged, 2);
});

test("single-item purge keeps its existing rules: in-scope yes, out-of-scope 403", async () => {
  const d = db();
  const ok = makeRes();
  await handleTrashEmpty({ body: { trashItemId: "other-uni-quiz" } }, ok, { isOwner: false, email: "a@x.com", allowed_scopes: ["University"] }, A, d);
  assert.equal(ok.statusCode, 200, "deliberate per-item purge inside the scope is unchanged");
  const denied = makeRes();
  await handleTrashEmpty({ body: { trashItemId: "other-primary" } }, denied, { isOwner: false, email: "a@x.com", allowed_scopes: ["University"] }, A, d);
  assert.equal(denied.statusCode, 403);
});

test("trash-list: deleter names (no e-mail leak), deletedByMe, retention and warn window", async () => {
  const d = db({ rpc: {} });
  d.state.tables.admin_settings = [{ id: true, trash_retention_days: 30 }];
  const res = makeRes();
  await handleTrashList({ body: {} }, res, { isOwner: false, email: "a@x.com", allowed_scopes: ["University"] }, A, d);
  assert.equal(res.statusCode, 200);
  const byId = Object.fromEntries(res.body.items.map((i) => [i.id, i]));
  assert.equal(byId["own-uni-quiz"].deletedByName, "Ali");
  assert.equal(byId["own-uni-quiz"].deletedByMe, true);
  assert.equal(byId["other-uni-quiz"].deletedByName, "b", "falls back to the local part of the e-mail");
  assert.equal(byId["other-uni-quiz"].deletedByMe, false);
  assert.equal(byId["removed-uni"].deletedByName, null);
  assert.equal(res.body.retentionDays, 30);
  assert.equal(res.body.warnDays, 6);
  assert.equal(res.body.canEmptyAll, false);
});

test("trashWarnDays is a fifth of the retention, between 1 and 7 days", () => {
  assert.equal(trashWarnDays(30), 6);
  assert.equal(trashWarnDays(7), 2);
  assert.equal(trashWarnDays(1), 1);
  assert.equal(trashWarnDays(365), 7);
  assert.equal(trashWarnDays(undefined), 1);
});

test("handler: the confirmed count must still match, otherwise 409 and nothing is deleted", async () => {
  const d = db();
  const res = makeRes();
  await handleTrashEmpty({ body: { all: true, expected: 3 } }, res, { isOwner: false, email: "a@x.com", allowed_scopes: ["University", "High"] }, A, d);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.willPurge, 2);
  assert.equal(d.state.tables.trash_items.length, 5);
  const ok = makeRes();
  await handleTrashEmpty({ body: { all: true, expected: 2 } }, ok, { isOwner: false, email: "a@x.com", allowed_scopes: ["University", "High"] }, A, d);
  assert.equal(ok.body.purged, 2);
});
