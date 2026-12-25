import test from "node:test";
import assert from "node:assert/strict";
import { creatorStats, topReportedQuestions, TOP_LIMIT, ALL_LIMIT } from "../api/_creatorStats.js";
import { statsHtml, reportsHtml, itemRowHtml } from "../public/src/features/profile/creatorStats.js";

// Minimal chainable stand-in for the Supabase query builder: every filter is ignored except
// .in("quiz_id", ids), which is what the reports query needs.
function fakeDb(tables) {
  return {
    from(name) {
      const state = { name, ids: null };
      const b = {
        select: () => b, eq: () => b, limit: () => b, order: () => b,
        in: (_col, ids) => { state.ids = ids; return b; },
        then: (ok, bad) => {
          const t = tables[name] || { data: [] };
          const data = state.ids ? (t.data || []).filter((r) => state.ids.includes(r.quiz_id)) : t.data;
          return Promise.resolve({ data, error: t.error || null }).then(ok, bad);
        },
      };
      return b;
    },
  };
}

test("creatorStats totals cover every item, lists are capped at the top 10", async () => {
  const lessons = Array.from({ length: 12 }, (_, i) => ({ id: `l${i}`, slug: null, title: `L${i}`, view_count: i + 1 }));
  const db = fakeDb({
    quiz_public: { data: [{ id: "q1", title: "Q", attempt_count: 7, meta_id: "abc" }, { id: "q2", title: "No id", attempt_count: 3, meta_id: null }] },
    lessons: { data: lessons },
    notebooks: { data: [{ id: "n1", slug: "nb", title: "NB", view_count: 4 }] },
  });
  const s = await creatorStats(db, "admin1");
  assert.equal(s.totals.lessonViews, 78); // 1..12
  assert.equal(s.totals.notebookViews, 4);
  assert.equal(s.totals.quizAttempts, 10);
  assert.equal(s.lessons.items.length, TOP_LIMIT);
  assert.equal(s.lessons.items[0].count, 12, "sorted by count desc");
  assert.equal(s.lessons.hasMore, true);
  assert.equal(s.quizzes.items[0].href, "/quiz/abc");
  assert.equal(s.quizzes.items[1].href, null, "no short id, no link");
  assert.equal(s.notebooks.items[0].href, "/notebook/nb");
  const all = await creatorStats(db, "admin1", { all: true });
  assert.equal(all.lessons.items.length, 12);
  assert.equal(all.lessons.hasMore, false);
  assert.ok(ALL_LIMIT >= 12);
});

test("creatorStats exposes no completion or abandonment data", async () => {
  const s = await creatorStats(fakeDb({ quiz_public: { data: [] }, lessons: { data: [] }, notebooks: { data: [] } }), "a");
  assert.ok(!/complet|abandon/i.test(JSON.stringify(s)));
});

test("creatorStats throws on a failed query so the endpoint answers 500, not wrong zeros", async () => {
  const db = fakeDb({ quiz_public: { data: null, error: { message: "boom" } }, lessons: { data: [] }, notebooks: { data: [] } });
  await assert.rejects(() => creatorStats(db, "a"), /boom/);
});

test("topReportedQuestions groups per question, most reported first, counts pending", async () => {
  const db = fakeDb({
    quizzes: { data: [{ id: "q1", title: "One", meta_id: "m1" }, { id: "q2", title: "Two", meta_id: null }] },
    reports: { data: [
      { quiz_id: "q1", question_index: 2, status: "pending" },
      { quiz_id: "q1", question_index: 2, status: "resolved" },
      { quiz_id: "q1", question_index: 0, status: "pending" },
      { quiz_id: "q2", question_index: 4, status: "pending" },
      { quiz_id: "q2", question_index: 4, status: "pending" },
      { quiz_id: "q2", question_index: 4, status: "pending" },
      { quiz_id: "other", question_index: 1, status: "pending" },
    ] },
  });
  const top = await topReportedQuestions(db, "admin1");
  assert.deepEqual(top.map((r) => [r.quizTitle, r.questionNumber, r.total, r.pending]), [["Two", 5, 3, 3], ["One", 3, 2, 1], ["One", 1, 1, 1]]);
  assert.equal(top[1].href, "/quiz/m1");
  assert.equal(top[0].href, null);
});

test("topReportedQuestions with no quizzes returns []", async () => {
  assert.deepEqual(await topReportedQuestions(fakeDb({ quizzes: { data: [] } }), "a"), []);
});

test("UI escapes titles and drops unsafe hrefs", () => {
  const row = itemRowHtml({ title: "<img src=x onerror=1>", href: "javascript:alert(1)", count: 5 }, "مشاهدة", 5);
  assert.ok(!row.includes("<img"));
  assert.ok(!row.includes("javascript:"));
  const ok = itemRowHtml({ title: "T", href: "/lesson/abc", count: 1 }, "مشاهدة", 1);
  assert.match(ok, /href="\/lesson\/abc"/);
});

test("statsHtml shows the totals and a show-all button only when there is more", () => {
  const base = { totals: { lessonViews: 1500, notebookViews: 2, quizAttempts: 3 }, lessons: { count: 1, items: [{ id: "a", title: "A", href: null, count: 1500 }], hasMore: false }, notebooks: { count: 0, items: [], hasMore: false }, quizzes: { count: 0, items: [], hasMore: false } };
  const html = statsHtml(base);
  assert.match(html, /1,500/);
  assert.ok(!html.includes("data-more"));
  assert.match(statsHtml({ ...base, lessons: { ...base.lessons, hasMore: true } }), /data-more/);
});

test("reportsHtml is empty without reports and escapes titles", () => {
  assert.equal(reportsHtml([]), "");
  assert.ok(!reportsHtml([{ quizTitle: "<b>x</b>", href: null, questionNumber: 1, total: 2, pending: 1 }]).includes("<b>"));
});

test("report data is only requested with the creator's own token (source check)", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../public/src/features/profile/creatorStats.js", import.meta.url), "utf8");
  assert.match(src, /if \(!own \|\| !token\) return;/);
  const api = fs.readFileSync(new URL("../api/_admin/stats.js", import.meta.url), "utf8");
  assert.match(api, /opAction === "creator-reports"/);
});
