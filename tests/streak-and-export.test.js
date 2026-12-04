import test from "node:test";
import assert from "node:assert/strict";
import { computeStreak, weeklyProgress, weekStartKey, heatmapFromHistory, mergeHeatmap, isValidGoal, addDays } from "../public/src/shared/streak.js";
import { buildExport, parseProgressFile, exportFileName, maxPointsFor, EXPORT_FORMAT } from "../public/src/shared/progressExport.js";
import { streakGoalHtml } from "../public/src/features/profile/streakGoalCard.js";

const at = (iso) => new Date(`${iso}T10:00:00Z`);

// ── streak ───────────────────────────────────────────────────────────────────
test("streak: counts consecutive days ending today, or yesterday while today is still open", () => {
  const hm = { "2026-12-01": 1, "2026-12-02": 3, "2026-12-03": 1 };
  assert.deepEqual(computeStreak(hm, at("2026-12-03")), { current: 3, longest: 3, activeToday: true, atRisk: false });
  const open = computeStreak(hm, at("2026-12-04"));
  assert.equal(open.current, 3);
  assert.equal(open.atRisk, true, "alive but not extended today");
  assert.equal(computeStreak(hm, at("2026-12-05")).current, 0, "a whole day without a quiz breaks it");
});

test("streak: longest run is kept after a gap, empty and junk keys are ignored", () => {
  const hm = { "2026-11-01": 1, "2026-11-02": 1, "2026-11-03": 1, "2026-11-04": 1, "2026-11-10": 2, "2026-11-11": 1, bad: 5, "2026-11-12": 0 };
  const s = computeStreak(hm, at("2026-11-11"));
  assert.equal(s.current, 2);
  assert.equal(s.longest, 4);
  assert.deepEqual(computeStreak({}, at("2026-11-11")), { current: 0, longest: 0, activeToday: false, atRisk: false });
});

test("streak: month and year boundaries", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  const hm = { "2026-12-30": 1, "2026-12-31": 1, "2027-01-01": 1 };
  assert.equal(computeStreak(hm, at("2027-01-01")).current, 3);
});

// ── weekly goal ──────────────────────────────────────────────────────────────
test("week starts on Saturday and the goal counts quizzes of this week only", () => {
  assert.equal(weekStartKey(at("2026-12-04")), "2026-11-28"); // Friday 4 Dec 2026 -> Saturday 28 Nov
  assert.equal(weekStartKey(at("2026-11-28")), "2026-11-28");
  const hm = { "2026-11-27": 4, "2026-11-28": 1, "2026-12-01": 2, "2026-12-04": 1 };
  const w = weeklyProgress(hm, 5, at("2026-12-04"));
  assert.equal(w.done, 4);
  assert.equal(w.remaining, 1);
  assert.equal(w.reached, false);
  assert.equal(w.pct, 80);
  assert.equal(w.daysLeft, 0);
  assert.equal(weeklyProgress({ "2026-12-04": 9 }, 5, at("2026-12-04")).reached, true);
  assert.equal(weeklyProgress({ "2026-12-04": 9 }, 5, at("2026-12-04")).pct, 100);
});

test("goal validation and default", () => {
  assert.ok(isValidGoal(1) && isValidGoal(50) && !isValidGoal(0) && !isValidGoal(51) && !isValidGoal(2.5) && !isValidGoal("5"));
  assert.equal(weeklyProgress({}, 999, at("2026-12-04")).goal, 5, "a bad goal falls back to the default of 5");
});

test("history and pending attempts feed the same day map as the server (UTC days)", () => {
  const history = [{ date: "2026-12-03T23:30:00Z" }, { date: "2026-12-03T01:00:00Z" }, { date: "nope" }];
  assert.deepEqual(heatmapFromHistory(history), { "2026-12-03": 2 });
  assert.deepEqual(mergeHeatmap({ "2026-12-03": 1 }, [{ date: "2026-12-04T05:00:00Z" }]), { "2026-12-03": 1, "2026-12-04": 1 });
});

test("the card renders numbers only (no user text), with an edit button only for the owner", () => {
  const summary = { streak: { current: 3, longest: 9, activeToday: false, atRisk: true }, week: { done: 2, goal: 5, pct: 40, remaining: 3, reached: false, daysLeft: 2 } };
  const owner = streakGoalHtml(summary, { editable: true });
  assert.ok(owner.includes("editWeeklyGoalBtn") && owner.includes("2 / 5") && owner.includes("حل امتحاناً اليوم"));
  assert.ok(!streakGoalHtml(summary).includes("editWeeklyGoalBtn"));
});

// ── export ───────────────────────────────────────────────────────────────────
const attempt = (n, extra = {}) => ({ id: `attempt-${String(n).padStart(4, "0")}`, examId: "ex1", title: "Exam", score: 8, total: 10, pointsEarned: 100, date: `2026-11-${String(10 + (n % 15)).padStart(2, "0")}T10:00:00.000Z`, timeElapsed: 60, mode: "exam", ...extra });

test("export has format + version, no pictures and no base64", () => {
  const out = buildExport({
    profile: { displayName: "Sara", bio: "hi", avatarUrl: "https://x/a.webp", socialLinks: { github: "x", evil: "y", linkedin: "data:text/html;base64,AAA" }, weeklyGoal: 7 },
    attempts: [attempt(1)], bookmarks: ["ex1_3", "bad key"], badges: ["first"], now: new Date("2026-12-04T00:00:00Z"),
  });
  assert.equal(out.format, EXPORT_FORMAT);
  assert.equal(out.version, 1);
  assert.deepEqual(out.profile.socialLinks, { github: "x" });
  assert.ok(!("avatarUrl" in out.profile));
  assert.ok(!JSON.stringify(out).includes("data:"));
  assert.deepEqual(out.bookmarks, ["ex1_3"]);
  assert.equal(exportFileName(new Date("2026-12-04T00:00:00Z")), "basmagi-progress-2026-12-04.json");
});

test("import: a round trip is accepted and de-duplicated by id", () => {
  const file = buildExport({ profile: { displayName: "Sara", weeklyGoal: 3 }, attempts: [attempt(1), attempt(1), attempt(2)], bookmarks: ["ex1_0"], now: new Date("2026-12-01T00:00:00Z") });
  const r = parseProgressFile(JSON.stringify(file), Date.parse("2026-12-04T00:00:00Z"));
  assert.equal(r.ok, true);
  assert.equal(r.data.attempts.length, 2);
  assert.equal(r.stats.skipped, 1);
  assert.equal(r.data.profile.weeklyGoal, 3);
});

test("import rejects: not JSON, wrong format, newer version, embedded images, too big, nothing usable", () => {
  const now = Date.parse("2026-12-04T00:00:00Z");
  const good = buildExport({ attempts: [attempt(1)], now: new Date(now) });
  assert.match(parseProgressFile("{nope", now).error, /JSON/);
  assert.match(parseProgressFile(JSON.stringify({ format: "other", version: 1 }), now).error, /ليس ملف تقدّم/);
  assert.match(parseProgressFile(JSON.stringify({ ...good, version: 99 }), now).error, /أحدث/);
  assert.match(parseProgressFile(JSON.stringify({ ...good, profile: { displayName: "x", avatar: "data:image/png;base64,AAAA" } }), now).error, /صور/);
  assert.match(parseProgressFile("x".repeat(1.6 * 1024 * 1024), now).error, /كبير/);
  assert.match(parseProgressFile(JSON.stringify({ ...good, attempts: [] , profile: {}, bookmarks: [] }), now).error, /لا توجد بيانات/);
  assert.equal(parseProgressFile("", now).ok, false);
});

test("import sanitises attempts: bad rows skipped, points clamped to the server ceiling, future dates refused, 200 newest kept", () => {
  const now = Date.parse("2026-12-04T00:00:00Z");
  const rows = [
    attempt(1, { score: 5, total: 10, pointsEarned: 99999 }),
    attempt(2, { score: 11, total: 10 }),
    attempt(3, { examId: "../../x" }),
    attempt(4, { date: "2027-06-01T00:00:00Z" }),
    attempt(5, { date: "1999-01-01T00:00:00Z" }),
    attempt(6, { id: "bad id!" }),
  ];
  const r = parseProgressFile(JSON.stringify({ format: EXPORT_FORMAT, version: 1, attempts: rows }), now);
  assert.equal(r.ok, true);
  assert.equal(r.data.attempts.length, 2, "attempt 1 and the one with a repaired id");
  assert.equal(r.data.attempts.find((a) => a.score === 5).pointsEarned, maxPointsFor(5));
  assert.equal(r.stats.adjusted, 1);
  assert.ok(r.data.attempts.every((a) => /^[A-Za-z0-9_-]{8,64}$/.test(a.id)));

  const many = Array.from({ length: 450 }, (_, i) => attempt(i + 10, { id: `bulk-${String(i).padStart(5, "0")}`, date: new Date(Date.parse("2026-01-01T00:00:00Z") + i * 3600000).toISOString() }));
  const big = parseProgressFile(JSON.stringify({ format: EXPORT_FORMAT, version: 1, attempts: many }), now);
  assert.equal(big.data.attempts.length, 200);
  assert.ok(Date.parse(big.data.attempts[0].date) > Date.parse(big.data.attempts[199].date), "newest first");
});
