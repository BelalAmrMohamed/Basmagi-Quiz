import test from "node:test";
import assert from "node:assert/strict";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";

process.env.JWT_SECRET = "test-secret";
const { handleMoveItem, handleMoveItems, handleRenameItem, handleUpdateItemMetadata, handleRefreshYoutubeMetadata } = await import("../api/admin.js");

const OWNER = { isOwner: true, email: "dev@x.com" };
const SCOPED = { isOwner: false, email: "a@x.com", allowed_scopes: ["High"] };
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const C1 = uid(901), C2 = uid(902), F2 = uid(911), FX = uid(912);
const ytRow = (n, extra = {}) => ({
  id: uid(n), kind: "video", youtube_id: `vid${String(n).padStart(8, "0")}`, playlist_id: null, title: `old ${n}`, description: `desc ${n}`,
  channel_title: "old ch", course_id: C1, folder_id: null, created_by: null, items: [], item_count: 0, courses: { education_type: "High" },
  title_edited: false, description_edited: false, unavailable_at: null, refreshed_at: null, ...extra,
});
const db = (youtube = []) => makeFakeDb({
  tables: {
    youtube_public: youtube,
    courses: [{ id: C1 }, { id: C2 }],
    folders: [{ id: F2, course_id: C2, parent_folder_id: null }, { id: FX, course_id: C1, parent_folder_id: null }],
  },
});
const run = async (fn, body, payload, d) => {
  const res = makeRes();
  await fn({ body }, res, payload, null, d);
  return res;
};
const audits = (d) => d.state.tables.admin_audit_log || [];
const row = (d, n) => d.state.tables.youtube_public.find((r) => r.id === uid(n));

test("move-item moves a published youtube item with the existing validation", async () => {
  const d = db([ytRow(1)]);
  const ok = await run(handleMoveItem, { itemType: "youtube", itemId: uid(1), targetCourseId: C2, targetFolderId: F2 }, OWNER, d);
  assert.equal(ok.statusCode, 200);
  assert.equal(row(d, 1).course_id, C2);
  assert.equal(row(d, 1).folder_id, F2);
  const wrong = await run(handleMoveItem, { itemType: "youtube", itemId: uid(1), targetCourseId: C1, targetFolderId: F2 }, OWNER, d);
  assert.equal(wrong.statusCode, 400);
  const denied = await run(handleMoveItem, { itemType: "youtube", itemId: uid(1), targetCourseId: C1 }, { ...SCOPED, allowed_scopes: ["Primary"] }, d);
  assert.equal(denied.statusCode, 403);
});

test("move-items returns per-item results, one audit row, and shares move-item's rules", async () => {
  const d = db([ytRow(1), ytRow(2), ytRow(3, { courses: { education_type: "Primary" } })]);
  const res = await run(handleMoveItems, {
    items: [
      { itemType: "youtube", itemId: uid(1) },
      { itemType: "youtube", itemId: uid(1) }, // duplicate ignored
      { itemType: "youtube", itemId: uid(2) },
      { itemType: "youtube", itemId: uid(3) }, // out of scope for SCOPED
      { itemType: "youtube", itemId: uid(404) },
      { itemType: "course", itemId: uid(5) }, // not movable
    ],
    targetCourseId: C2, targetFolderId: F2,
  }, SCOPED, d);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.moved, 2);
  assert.equal(res.body.failed, 3);
  assert.deepEqual(res.body.results.map((r) => [r.id, r.ok]), [[uid(1), true], [uid(2), true], [uid(3), false], [uid(404), false], [uid(5), false]]);
  assert.ok(res.body.results.filter((r) => !r.ok).every((r) => /[؀-ۿ]/.test(r.error)));
  assert.equal(row(d, 1).folder_id, F2);
  assert.equal(row(d, 3).course_id, C1, "forbidden item untouched");
  assert.equal(audits(d).length, 1);
  assert.equal(audits(d)[0].action, "item_move_bulk");
  assert.equal(audits(d)[0].meta.moved, 2);
});

test("move-items validates the request: empty, over 50, no destination", async () => {
  const d = db([]);
  assert.equal((await run(handleMoveItems, { items: [], targetCourseId: C1 }, OWNER, d)).statusCode, 400);
  assert.equal((await run(handleMoveItems, { items: [{ itemType: "youtube", itemId: uid(1) }] }, OWNER, d)).statusCode, 400);
  const many = Array.from({ length: 51 }, (_, i) => ({ itemType: "youtube", itemId: uid(i + 1) }));
  assert.equal((await run(handleMoveItems, { items: many, targetCourseId: C1 }, OWNER, d)).statusCode, 400);
  assert.equal(audits(d).length, 0);
});

test("rename-item and update-item-metadata edit only title/description of a youtube item", async () => {
  const d = db([ytRow(1, { items: [{ videoId: "x" }] })]);
  const before = { ...row(d, 1) };
  const r1 = await run(handleRenameItem, { itemType: "youtube", itemId: uid(1), newName: "  عنوان جديد " }, SCOPED, d);
  assert.equal(r1.statusCode, 200);
  const r2 = await run(handleUpdateItemMetadata, { itemType: "youtube", itemId: uid(1), description: "وصف جديد", source: "ignored" }, SCOPED, d);
  assert.equal(r2.statusCode, 200);
  const after = row(d, 1);
  assert.equal(after.title, "عنوان جديد");
  assert.equal(after.title_edited, true);
  assert.equal(after.description, "وصف جديد");
  assert.equal(after.description_edited, true);
  for (const k of ["youtube_id", "playlist_id", "items", "channel_title", "course_id", "folder_id"]) assert.deepEqual(after[k], before[k], k);
  assert.deepEqual(audits(d).map((a) => a.action), ["youtube_rename", "youtube_rename"]);
  const denied = await run(handleRenameItem, { itemType: "youtube", itemId: uid(1), newName: "x" }, { ...SCOPED, allowed_scopes: ["Primary"] }, d);
  assert.equal(denied.statusCode, 403);
  assert.equal((await run(handleRenameItem, { itemType: "youtube", itemId: uid(1), newName: "  " }, OWNER, d)).statusCode, 400);
  assert.equal((await run(handleUpdateItemMetadata, { itemType: "youtube", itemId: uid(1), description: "x".repeat(5001) }, OWNER, d)).statusCode, 400);
});

const fresh = (extra = {}) => ({ title: "new title", description: "new desc", channelTitle: "new ch", channelId: `UC${"a".repeat(22)}`, channelThumbnailUrl: "https://yt3.ggpht.com/a=s88", thumbnailUrl: "https://i.ytimg.com/vi/x/hq.jpg", durationSeconds: 61, ...extra });

test("refresh-youtube-metadata updates, skips edited fields, flags and restores unavailable", async () => {
  const d = db([
    ytRow(1),
    ytRow(2, { title_edited: true, description_edited: true }),
    ytRow(3),
    ytRow(4, { unavailable_at: "2026-01-01T00:00:00Z" }),
    ytRow(5, { unavailable_at: "2026-01-01T00:00:00Z" }),
    ytRow(6, { kind: "playlist", youtube_id: null, playlist_id: "PLabcdefghijkl", title_edited: true }),
  ]);
  const res = await run(handleRefreshYoutubeMetadata, {
    items: [
      { id: uid(1), state: "ok", meta: fresh() },
      { id: uid(2), state: "ok", meta: fresh() },
      { id: uid(3), state: "missing" },
      { id: uid(4), state: "ok", meta: fresh() },
      { id: uid(5), state: "missing" },
      { id: uid(6), state: "ok", meta: { title: "pl new", channelTitle: "pl ch" } },
      { id: uid(7), state: "ok", meta: fresh() }, // not found
      { id: uid(1), state: "ok", meta: fresh({ title: "dup ignored" }) },
      { id: "nope", state: "missing" },
    ],
  }, OWNER, d);
  assert.equal(res.statusCode, 200);
  assert.deepEqual({ u: res.body.updated, n: res.body.unavailable, r: res.body.restored, s: res.body.stillUnavailable, f: res.body.failed }, { u: 3, n: 1, r: 1, s: 1, f: 2 });
  assert.equal(row(d, 1).title, "new title");
  assert.equal(row(d, 1).description, "new desc");
  assert.ok(row(d, 1).refreshed_at);
  assert.equal(row(d, 2).title, "old 2", "edited title kept");
  assert.equal(row(d, 2).description, "desc 2", "edited description kept");
  assert.equal(row(d, 2).channel_title, "new ch", "other fields still refresh");
  assert.ok(row(d, 3).unavailable_at, "flagged");
  assert.equal(row(d, 3).title, "old 3", "flagged rows keep their data");
  assert.equal(row(d, 4).unavailable_at, null, "restored");
  assert.equal(row(d, 5).unavailable_at, "2026-01-01T00:00:00Z");
  assert.equal(row(d, 6).title, "old 6");
  assert.equal(row(d, 6).channel_title, "pl ch");
  assert.equal(row(d, 6).playlist_id, "PLabcdefghijkl");
  assert.equal(d.state.tables.youtube_public.length, 6, "nothing is deleted");
  assert.equal(audits(d).length, 1);
  assert.equal(audits(d)[0].action, "youtube_refresh");
});

test("refresh-youtube-metadata caps at 200, checks scope per item, rejects invalid fresh data", async () => {
  const d = db([ytRow(1), ytRow(2, { courses: { education_type: "Primary" } })]);
  const over = Array.from({ length: 201 }, (_, i) => ({ id: uid(i + 1), state: "missing" }));
  assert.equal((await run(handleRefreshYoutubeMetadata, { items: over }, OWNER, d)).statusCode, 400);
  const exactly = Array.from({ length: 200 }, (_, i) => ({ id: uid(i + 1), state: "missing" }));
  assert.equal((await run(handleRefreshYoutubeMetadata, { items: exactly }, OWNER, d)).statusCode, 200);
  const d2 = db([ytRow(1), ytRow(2, { courses: { education_type: "Primary" } })]);
  const res = await run(handleRefreshYoutubeMetadata, { items: [
    { id: uid(1), state: "ok", meta: fresh({ title: "" }) },
    { id: uid(2), state: "ok", meta: fresh() },
  ] }, SCOPED, d2);
  assert.equal(res.body.failed, 2);
  assert.equal(row(d2, 1).title, "old 1");
  assert.equal(row(d2, 2).title, "old 2");
  assert.equal((await run(handleRefreshYoutubeMetadata, { items: [] }, OWNER, d2)).statusCode, 400);
});
