import test from "node:test";
import assert from "node:assert/strict";
import { imageInfo, decodeImage, objectPath } from "../api/_media.js";
import { validateAttempt, validateBatch, maxPointsFor } from "../api/_attempts.js";
import { applyStudentUpdate, RESERVED_HANDLES } from "../api/_student.js";
import handler from "../api/user-profile.js";

const png = (w, h) => { const b = Buffer.alloc(33); Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(b); b.writeUInt32BE(13,8); b.write("IHDR",12); b.writeUInt32BE(w,16); b.writeUInt32BE(h,20); return b; };
const webpL = (w, h) => { const b = Buffer.alloc(30); b.write("RIFF",0); b.write("WEBP",8); b.write("VP8L",12); b.writeUInt32LE(((h-1)<<14)|(w-1),21); return b; };

test("imageInfo reads png and webp dimensions", () => {
  assert.deepEqual(imageInfo(png(300, 200)), { mime: "image/png", width: 300, height: 200 });
  assert.deepEqual(imageInfo(webpL(256, 128)), { mime: "image/webp", width: 256, height: 128 });
  assert.equal(imageInfo(Buffer.from("not an image at all, just text....")), null);
});

test("decodeImage rejects oversize dimensions and non-images", () => {
  assert.ok(decodeImage(png(400, 400).toString("base64"), "avatar").buf);
  assert.match(decodeImage(png(2000, 2000).toString("base64"), "avatar").error, /أبعاد/);
  assert.ok(decodeImage(Buffer.from("hello world hello world hello").toString("base64"), "avatar").error);
  assert.ok(decodeImage("data:image/png;base64," + png(10, 10).toString("base64"), "avatar").buf);
});

test("objectPath is content-hashed", () => {
  const a = objectPath("student", "u1", "avatar", png(1, 1), "image/png");
  assert.match(a, /^student\/u1\/avatar-[0-9a-f]{10}\.png$/);
  assert.notEqual(a, objectPath("student", "u1", "avatar", png(2, 2), "image/png"));
});

const ok = (o = {}) => ({ id: "abcdefgh12", examId: "e1", score: 8, total: 10, pointsEarned: 100, date: new Date().toISOString(), ...o });

test("validateAttempt bounds points and score", () => {
  assert.ok(validateAttempt(ok()));
  assert.equal(validateAttempt(ok({ pointsEarned: maxPointsFor(8) + 1 })), null);
  assert.equal(validateAttempt(ok({ score: 11 })), null);
  assert.equal(validateAttempt(ok({ id: "x" })), null);
  assert.equal(validateAttempt(ok({ date: new Date(Date.now() + 864e5).toISOString() })), null);
});

test("validateBatch dedupes and caps per exam per day", () => {
  const list = Array.from({ length: 8 }, (_, i) => ok({ id: "attempt-" + i + "xx" }));
  list.push(ok({ id: "attempt-0xx" }));
  const r = validateBatch(list);
  assert.equal(r.accepted.length, 5);
  assert.equal(r.rejected, 4);
});

test("student update: 409 on stale expectedUpdatedAt, reserved handles", async () => {
  const row = { id: "u", handle: "bob", profile_updated_at: "2026-01-01T00:00:00.000Z" };
  const r = await applyStudentUpdate({}, row, { expectedUpdatedAt: "2026-01-02T00:00:00.000Z", displayName: "x" });
  assert.equal(r.status, 409);
  assert.ok(RESERVED_HANDLES.has("profile") && RESERVED_HANDLES.has("api"));
  const bad = await applyStudentUpdate({}, row, { displayName: "x".repeat(61) });
  assert.equal(bad.status, 400);
});

test("student routes require a bearer token", async () => {
  process.env.SUPABASE_URL = "http://localhost"; process.env.SUPABASE_SERVICE_KEY = "k";
  const res = { code: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
  await handler({ method: "GET", headers: {}, query: { action: "student-me" } }, res);
  assert.equal(res.code, 401);
  const r2 = { ...res }; 
  await handler({ method: "GET", headers: {}, query: { action: "student-update" } }, res);
  assert.equal(res.code, 405);
});
