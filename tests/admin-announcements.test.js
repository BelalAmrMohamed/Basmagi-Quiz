import test from "node:test";
import assert from "node:assert/strict";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { handleNotificationAction, announcementFailure, NOTIFICATION_ACTIONS } from "../api/_notifications.js";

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
