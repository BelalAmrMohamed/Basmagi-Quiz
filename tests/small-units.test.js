import test from "node:test";
import assert from "node:assert/strict";
import { isBotUserAgent, visitorHash, normalizeLiveStats, handleAnalyticsTrack, parseRange, normalizeRangeStats, MAX_RANGE_DAYS } from "../api/_analytics.js";
import { toVisual, hasArabic } from "../api/_arabicShape.js";
import { cornerFromPoint, cornerRect, resolveOverlap, clampToViewport, readCorner, layoutMinimized, pillMetrics, effectiveViewportHeight, isMotionDisabled, createFloatingStack, dockAction, dockOrder, FLOAT_Z_BASE } from "../public/src/shared/floating-window.js";
import { connectorMonogram, connectorTone, connectorNameForTool } from "../public/src/components/ai-agent/core/connector-icon.js";
import { applyDraftPatch, replaceTextDeep } from "../public/src/components/ai-agent/core/item-patch-engine.js";
import { makeFakeDb, makeRes } from "./helpers/fake-db.js";
import { planTrashEmpty, trashWarnDays } from "../api/_trash.js";
import { cleanCountdown, countdownText, DEFAULT_COUNTDOWN } from "../public/src/shared/exam-countdown.js";
import { handleSiteSettingsAction } from "../api/_siteSettings.js";
import { migrateKey } from "../public/src/shared/library-key.js";
import { trimContext, estimateWireBytes, summarizeToolInput, TOOL_RESULT_LIMIT, MAX_WIRE_BYTES } from "../public/src/components/ai-agent/core/context-trim.js";

// ── analytics ──
{
const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  return res;
}
function fakeDb() {
  const calls = [];
  return { calls, rpc: async (fn, args) => { calls.push([fn, args]); return { error: null }; } };
}
const req = (over = {}) => ({
  body: { action: "track" },
  headers: { "user-agent": CHROME, host: "basmagi-quiz.vercel.app", "x-forwarded-for": "10.1.2.3" },
  ...over,
});

test("bot filter: real browsers pass, crawlers/tools/empty UA are dropped", () => {
  assert.equal(isBotUserAgent(CHROME), false);
  assert.equal(isBotUserAgent("Mozilla/5.0 (compatible; Googlebot/2.1)"), true);
  assert.equal(isBotUserAgent("curl/8.4.0"), true);
  assert.equal(isBotUserAgent(""), true);
});

test("visitorHash: stable per day+ip+ua, rotates daily, never contains the IP", () => {
  const d1 = new Date("2026-11-04T10:00:00Z");
  const d2 = new Date("2026-11-05T10:00:00Z");
  const a = visitorHash("10.1.2.3", CHROME, d1, "s");
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(a, visitorHash("10.1.2.3", CHROME, new Date("2026-11-04T23:59:00Z"), "s"));
  assert.notEqual(a, visitorHash("10.1.2.3", CHROME, d2, "s"));
  assert.notEqual(a, visitorHash("10.1.2.4", CHROME, d1, "s"));
  assert.notEqual(a, visitorHash("10.1.2.3", CHROME, d1, "other-secret"));
  assert.ok(!a.includes("10.1.2.3"));
});

test("normalizeLiveStats: defensive shape, 30 days max, bad values become 0", () => {
  const daily = Array.from({ length: 35 }, (_, i) => ({
    day: `2026-10-${String(i + 1).padStart(2, "0")}`,
    visitors: i,
    views: i * 2,
  }));
  const n = normalizeLiveStats({
    totalVisitors: "500",
    visitorsToday: 25,
    totalViews: "1234",
    viewsToday: -5,
    onlineNow: null,
    daily: [...daily, { day: "bad", visitors: 5, views: 9 }],
  });
  assert.equal(n.totalVisitors, 500);
  assert.equal(n.visitorsToday, 25);
  assert.equal(n.totalViews, 1234);
  assert.equal(n.viewsToday, 0);
  assert.equal(n.onlineNow, 0);
  assert.equal(n.daily.length, 30);
  assert.equal(typeof n.daily[0].visitors, "number");
  assert.equal(typeof n.daily[0].views, "number");
  assert.deepEqual(normalizeLiveStats(null), {
    totalVisitors: 0,
    visitorsToday: 0,
    totalViews: 0,
    viewsToday: 0,
    onlineNow: 0,
    daily: [],
  });
});

test("track handler: records a view, always 204, ignores bots / foreign origins, maps ping to heartbeat", async () => {
  let db = fakeDb(), res = fakeRes();
  await handleAnalyticsTrack(req(), res, db);
  assert.equal(res.statusCode, 204);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0][0], "analytics_track_view");
  assert.match(db.calls[0][1].p_visitor, /^[0-9a-f]{32}$/);

  db = fakeDb(); res = fakeRes();
  await handleAnalyticsTrack(req({ body: { action: "ping" }, headers: { ...req().headers, "x-forwarded-for": "10.9.9.9" } }), res, db);
  assert.equal(db.calls[0][0], "analytics_heartbeat");

  db = fakeDb(); res = fakeRes();
  await handleAnalyticsTrack(req({ headers: { ...req().headers, "user-agent": "Googlebot/2.1" } }), res, db);
  assert.equal(res.statusCode, 204);
  assert.equal(db.calls.length, 0);

  db = fakeDb(); res = fakeRes();
  await handleAnalyticsTrack(req({ headers: { ...req().headers, origin: "https://evil.example" } }), res, db);
  assert.equal(res.statusCode, 204);
  assert.equal(db.calls.length, 0);

  res = fakeRes();
  await handleAnalyticsTrack(req({ body: { action: "nope" } }), res, fakeDb());
  assert.equal(res.statusCode, 400);
});


test("parseRange: default 30 days returns null, days/from-to are clamped", () => {
  const now = new Date("2026-11-11T10:00:00Z");
  assert.equal(parseRange({}, now), null);
  assert.equal(parseRange({ days: "30" }, now), null);
  assert.equal(parseRange({ days: "abc" }, now), null);
  assert.deepEqual(parseRange({ days: "7" }, now), { from: "2026-11-05", to: "2026-11-11" });
  const year = parseRange({ days: "365" }, now);
  assert.equal(year.to, "2026-11-11");
  assert.equal(year.from, "2025-11-12");
  const huge = parseRange({ days: "99999" }, now);
  assert.equal((Date.parse(huge.to) - Date.parse(huge.from)) / 86400000, MAX_RANGE_DAYS - 1);
  assert.deepEqual(parseRange({ from: "2026-11-01", to: "2026-11-05" }, now), { from: "2026-11-01", to: "2026-11-05" });
  assert.deepEqual(parseRange({ from: "2026-11-09", to: "2030-01-01" }, now), { from: "2026-11-09", to: "2026-11-11" });
  assert.deepEqual(parseRange({ from: "2026-11-09", to: "2026-11-02" }, now), { from: "2026-11-02", to: "2026-11-02" });
  assert.equal(parseRange({ from: "nope" }, now), null);
});

test("normalizeRangeStats: keeps long ranges, drops bad rows", () => {
  const daily = Array.from({ length: 400 }, (_, i) => ({ day: new Date(Date.UTC(2025, 9, 1 + i)).toISOString().slice(0, 10), visitors: i, views: i }));
  const n = normalizeRangeStats({ from: "2025-10-01", to: "2026-11-04", rangeVisitors: "10", daily: [...daily, { day: "x" }] });
  assert.equal(n.daily.length, 400);
  assert.equal(n.rangeVisitors, 10);
  assert.equal(n.firstDay, null);
});
}

// ── arabic-shape ──
{
const cps = (s) => Array.from(s).map((c) => c.codePointAt(0).toString(16));

test("joins a dual-joining word and reverses it into visual order", () => {
  // بصمجي → initial ب, medial ص, medial م, medial ج, final ي — then reversed for LTR paint
  assert.deepEqual(cps(toVisual("بصمجي")), ["fef2", "fea0", "fee4", "febc", "fe91"]);
});

test("right-joining letters break the join", () => {
  // دار → د, ا, ر all isolated → plain base letters (the font has no isolated presentation forms)
  assert.deepEqual(cps(toVisual("دار")), ["631", "627", "62f"]);
  // بار → ب initial, ا final (connects back), ر isolated (ا doesn't connect forward)
  assert.deepEqual(cps(toVisual("بار")), ["631", "fe8e", "fe91"]);
});

test("lam-alef ligature, isolated and final", () => {
  assert.deepEqual(cps(toVisual("لا")), ["fefb"]);
  assert.deepEqual(cps(toVisual("بلا")), ["fefc", "fe91"]);
});

test("word order is mirrored; digits and Latin stay left-to-right", () => {
  const out = toVisual("المستوى 12");
  assert.ok(out.startsWith("12 "), out);
  assert.equal(toVisual("a b"), "a b");
  assert.equal(toVisual("Node.js"), "Node.js");
});

test("Latin run inside Arabic keeps internal order and sits in logical position", () => {
  const out = toVisual("مع React و Vue");
  // visual left→right: "Vue" word comes before "و"? — runs are reversed: Vue, و, React, مع
  assert.ok(out.indexOf("Vue") < out.indexOf("React"), out);
});

test("diacritics are stripped", () => {
  assert.equal(toVisual("مُطَوِّر"), toVisual("مطور"));
});

test("brackets are mirrored inside RTL runs", () => {
  const out = toVisual("(مشرف)");
  assert.equal(out[0], "(");
  assert.equal(out[out.length - 1], ")");
});

test("pure LTR text (with trailing ellipsis) is returned unchanged", () => {
  assert.equal(toVisual("Sharing everything with the Basmag…"), "Sharing everything with the Basmag…");
});

test("hasArabic", () => {
  assert.equal(hasArabic("abc"), false);
  assert.equal(hasArabic("a ب"), true);
});
}

// ── floating-window ──
{
test("cornerFromPoint picks the nearest corner", () => {
  assert.equal(cornerFromPoint(10, 10, 1000, 800), "top-left");
  assert.equal(cornerFromPoint(900, 700, 1000, 800), "bottom-right");
  assert.equal(cornerFromPoint(900, 10, 1000, 800), "top-right");
});

test("cornerRect places a pill with margins and bottom inset", () => {
  assert.deepEqual(cornerRect("bottom-right", 300, 48, 1000, 800), { left: 684, top: 736 });
  assert.deepEqual(cornerRect("top-left", 300, 48, 1000, 800), { left: 16, top: 16 });
  assert.equal(cornerRect("bottom-left", 300, 48, 400, 800, { margin: 8, bottomInset: 66 }).top, 678);
});

test("resolveOverlap stacks bottom pills upward and top pills downward", () => {
  const pill = { left: 684, top: 736, width: 300, height: 48 };
  const other = { left: 684, top: 736, width: 300, height: 48 };
  assert.equal(resolveOverlap(pill, [other], "bottom-right", 800).top, 680);
  const topPill = { left: 16, top: 16, width: 300, height: 48 };
  assert.equal(resolveOverlap(topPill, [{ ...topPill }], "top-left", 800).top, 72);
  assert.equal(resolveOverlap(pill, [{ left: 0, top: 0, width: 10, height: 10 }], "bottom-right", 800).top, 736);
});

test("clampToViewport keeps the window reachable", () => {
  assert.deepEqual(clampToViewport(2000, 2000, 300, 48, 1000, 800), { left: 692, top: 744 });
  assert.deepEqual(clampToViewport(-50, -50, 300, 48, 1000, 800), { left: 8, top: 8 });
});

test("readCorner falls back for bad values", () => {
  assert.equal(readCorner("k", "bottom-right", { getItem: () => "nope" }), "bottom-right");
  assert.equal(readCorner("k", "bottom-right", { getItem: () => "top-left" }), "top-left");
});

// ── Minimized-pill layout (all pills laid out together) ─────────────────────
const VW = 1000, VH = 800;
const pill = (id, corner, order) => ({ id, corner, order, width: 300, height: 48 });
const D = pillMetrics(VW);

test("layoutMinimized: a lone pill sits in its corner", () => {
  const out = layoutMinimized([pill("ai", "bottom-left", 1)], VW, VH, D);
  assert.deepEqual(out.ai, { left: 16, top: 736 });
});

test("layoutMinimized: pills in one bottom corner stack upward in arrival order", () => {
  const out = layoutMinimized([pill("yt", "bottom-left", 2), pill("ai", "bottom-left", 1)], VW, VH, D);
  assert.equal(out.ai.top, 736);
  assert.equal(out.yt.top, 680);
});

test("layoutMinimized: top corners stack downward", () => {
  const out = layoutMinimized([pill("a", "top-right", 1), pill("b", "top-right", 2)], VW, VH, D);
  assert.equal(out.a.top, 16);
  assert.equal(out.b.top, 72);
});

test("A2 regression: when the AI pill leaves the corner the YouTube pill drops back", () => {
  const stacked = layoutMinimized([pill("ai", "bottom-left", 1), pill("yt", "bottom-left", 2)], VW, VH, D);
  assert.equal(stacked.yt.top, 680);
  // AI pill moves to another corner (it arrives last there): YouTube's slot is recomputed.
  const moved = layoutMinimized([pill("ai", "bottom-right", 3), pill("yt", "bottom-left", 2)], VW, VH, D);
  assert.equal(moved.yt.top, 736);
  assert.equal(moved.ai.top, 736);
  // And the other direction: YouTube leaves, AI stays put.
  const ytAway = layoutMinimized([pill("ai", "bottom-left", 1), pill("yt", "top-left", 4)], VW, VH, D);
  assert.equal(ytAway.ai.top, 736);
  assert.equal(ytAway.yt.top, 16);
});

test("layoutMinimized: AI plus two YouTube pills in one corner never overlap and keep arrival order", () => {
  const items = [pill("yt-2", "bottom-right", 3), pill("ai", "bottom-right", 1), pill("yt-1", "bottom-right", 2)];
  const out = layoutMinimized(items, VW, VH, D);
  assert.deepEqual([out.ai.top, out["yt-1"].top, out["yt-2"].top], [736, 680, 624]);
  assert.deepEqual(layoutMinimized(items.slice().reverse(), VW, VH, D), out); // deterministic
});

test("layoutMinimized: removing a middle pill closes the gap", () => {
  const out = layoutMinimized([pill("ai", "bottom-right", 1), pill("yt-2", "bottom-right", 3)], VW, VH, D);
  assert.equal(out["yt-2"].top, 680);
});

test("layoutMinimized: on a phone bottom pills clear the bottom nav and opposite corners do not overlap", () => {
  const m = pillMetrics(390, { navHeight: 54 });
  assert.equal(m.width, 300);
  assert.equal(m.bottomOffset, 66);
  const out = layoutMinimized([pill("a", "bottom-left", 1), pill("b", "bottom-right", 2)], 390, 800, m);
  assert.equal(out.a.top, 800 - 48 - 66);
  // 300px pills cannot sit side by side in 390px: the later one stacks instead of overlapping.
  assert.equal(out.b.top, out.a.top - 56);
});

test("pillMetrics honours safe-area insets", () => {
  const m = pillMetrics(390, { safe: { bottom: 20, left: 12 } });
  assert.equal(m.bottomOffset, 54 + 12 + 20);
  assert.equal(m.marginLeft, 12);
  assert.equal(pillMetrics(1200).bottomOffset, 16);
});

test("effectiveViewportHeight lifts pills above the on-screen keyboard", () => {
  assert.equal(effectiveViewportHeight(800, 500, 0), 500);
  assert.equal(effectiveViewportHeight(800, undefined), 800);
  assert.equal(effectiveViewportHeight(800, 900, 0), 800);
  const kb = layoutMinimized([pill("a", "bottom-left", 1)], 390, effectiveViewportHeight(800, 500), pillMetrics(390));
  assert.equal(kb.a.top, 500 - 48 - 66);
});

test("isMotionDisabled follows only html[data-motion] (the user's High-Performance switch)", () => {
  assert.equal(isMotionDisabled({ dataMotion: "reduced" }), true);
  assert.equal(isMotionDisabled({ dataMotion: "normal", osReduced: true }), false);
  assert.equal(isMotionDisabled(), false);
});

// ── Shared z-order: the window you click goes on top, AI or YouTube ─────────
test("floating stack: the clicked window becomes the front, whatever its kind", () => {
  const s = createFloatingStack();
  s.raise("ai-agent"); s.raise("youtube-1"); s.raise("youtube-2");
  assert.deepEqual(s.ids(), ["ai-agent", "youtube-1", "youtube-2"]);
  s.raise("ai-agent"); // click the AI window
  assert.equal(s.zOf("ai-agent"), FLOAT_Z_BASE + 2);
  assert.ok(s.zOf("ai-agent") > s.zOf("youtube-1") && s.zOf("youtube-1") < s.zOf("youtube-2"));
  s.raise("youtube-1"); // then a YouTube window
  assert.deepEqual(s.ids(), ["youtube-2", "ai-agent", "youtube-1"]);
  assert.equal(s.topZ(), s.zOf("youtube-1"));
});

test("floating stack: closing a window closes the gap and z stays inside the band", () => {
  const s = createFloatingStack(6000, 6003);
  ["a", "b", "c"].forEach((id) => s.raise(id));
  s.remove("b");
  assert.equal(s.zOf("c"), 6001);
  for (let i = 0; i < 10; i++) s.raise(`w${i}`);
  assert.ok(s.topZ() <= 6003);
});

test("dockAction: dock when any window is open, restore when all are docked", () => {
  assert.equal(dockAction([]), "none");
  assert.equal(dockAction([true, false]), "minimize");
  assert.equal(dockAction([true, true]), "restore");
});

test("dockOrder: oldest-opened first, so pills read in opening order", () => {
  const items = [
    { id: "ai-agent", openedSeq: 3 },
    { id: "yt-1", openedSeq: 1 },
    { id: "yt-2", openedSeq: 2 },
  ];
  assert.deepEqual(dockOrder(items).map((i) => i.id), ["yt-1", "yt-2", "ai-agent"]);
  assert.equal(items[0].id, "ai-agent"); // input untouched
});

test("dockOrder: ties fall back to id for a stable result", () => {
  assert.deepEqual(dockOrder([{ id: "b", openedSeq: 1 }, { id: "a", openedSeq: 1 }]).map((i) => i.id), ["a", "b"]);
});
}

// ── connector-icon ──
{
test("a connector keeps one letter and colour everywhere, including its tool calls", () => {
  assert.equal(connectorMonogram("belal Amr MCP"), "B");
  const name = connectorNameForTool("mcp__belal_amr_mcp__find", [{ name: "Belal Amr MCP", slug: "belal_amr_mcp" }]);
  assert.equal(name, "Belal Amr MCP");
  assert.equal(connectorTone(name), connectorTone("Belal Amr MCP"));
  assert.equal(connectorNameForTool("create_quiz", []), "");
});
}

// ── item-patch-engine ──
{
test("item-patch-engine: replaceTextDeep modifies strings recursively and detects absence", () => {
  const obj = {
    title: "Old Title",
    nested: {
      description: "This has Old text in it",
      count: 42,
      list: ["Old one", "Keep this"],
    },
  };
  const c1 = { n: 0 };
  const updated = replaceTextDeep(obj, "Old", "New", c1);
  assert.equal(c1.n, 3);
  assert.equal(updated.title, "New Title");
  assert.equal(updated.nested.description, "This has New text in it");
  assert.equal(updated.nested.list[0], "New one");
  assert.equal(updated.nested.list[1], "Keep this");

  const c2 = { n: 0 };
  replaceTextDeep(obj, "NonExistent", "Something", c2);
  assert.equal(c2.n, 0);
});

test("item-patch-engine: quiz patching applies metadata updates and question ops", () => {
  const quiz = {
    title: "Original Quiz",
    description: "Initial description",
    questions: [
      { q: "Q1", options: ["A", "B"], correct: 0 },
      { q: "Q2", options: ["C", "D"], correct: 1 },
    ],
  };

  const patch = {
    meta: { title: "Updated Quiz", description: "Updated description" },
    ops: [
      { op: "set_question", at: 1, question: { q: "Q1 Modified", options: ["A1", "B1"], correct: 1 } },
      { op: "append_questions", questions: [{ q: "Q3", options: ["E", "F"], correct: 0 }] },
      { op: "delete_question", at: 2 },
    ],
  };

  const res = applyDraftPatch("quiz", quiz, patch);
  assert.ok(!res.error, res.error);
  assert.equal(res.data.title, "Updated Quiz");
  assert.equal(res.data.description, "Updated description");
  assert.equal(res.data.questions.length, 2);
  assert.equal(res.data.questions[0].q, "Q1 Modified");
  assert.equal(res.data.questions[1].q, "Q3");
});

test("item-patch-engine: notebook patching supports cell insertion, modification, and deletion", () => {
  const notebook = {
    title: "Lab Notebook",
    cells: [
      { type: "markdown", source: "# Introduction" },
      { type: "code", source: "print('hello')", language: "python" },
    ],
  };

  const patch = {
    ops: [
      { op: "insert_cell", at: 2, cell: { type: "code", source: "x = 10", language: "python" } },
      { op: "set_cell", at: 1, cell: { type: "markdown", source: "# Updated Intro" } },
      { op: "append_cells", cells: [{ type: "markdown", source: "## Summary" }] },
    ],
  };

  const res = applyDraftPatch("notebook", notebook, patch);
  assert.ok(!res.error, res.error);
  assert.equal(res.data.cells.length, 4);
  assert.equal(res.data.cells[0].source, "# Updated Intro");
  assert.equal(res.data.cells[1].source, "x = 10");
  assert.equal(res.data.cells[2].source, "print('hello')");
  assert.equal(res.data.cells[3].source, "## Summary");
});

test("item-patch-engine: lesson patching supports section and block operations", () => {
  const lesson = {
    title: "Physics Lesson",
    sections: [
      {
        title: "Section 1",
        blocks: [
          { type: "markdown", body: "Newton's Laws" },
        ],
      },
    ],
  };

  const patch = {
    ops: [
      { op: "append_blocks", section: 1, blocks: [{ type: "markdown", body: "First law details" }] },
      { op: "append_sections", sections: [{ title: "Section 2", blocks: [] }] },
    ],
  };

  const res = applyDraftPatch("lesson", lesson, patch);
  assert.ok(!res.error, res.error);
  assert.equal(res.data.sections.length, 2);
  assert.equal(res.data.sections[0].blocks.length, 2);
  assert.equal(res.data.sections[0].blocks[1].body, "First law details");
  assert.equal(res.data.sections[1].title, "Section 2");
});

test("item-patch-engine: invalid operation returns clear error object", () => {
  const quiz = { title: "Quiz", questions: [] };
  const res = applyDraftPatch("quiz", quiz, {
    ops: [{ op: "unknown_operation_xyz" }],
  });
  assert.ok(res.error);
  assert.match(res.error, /عملية غير معروفة/);
});

test("item-patch-engine: replace_text op succeeds when text exists and fails when text missing", () => {
  const quiz = {
    title: "Arabic Quiz",
    questions: [{ q: "سؤال تجريبي", options: ["أ", "ب"], correct: 0 }],
  };

  const success = applyDraftPatch("quiz", quiz, {
    ops: [{ op: "replace_text", find: "تجريبي", replace: "نهائي" }],
  });
  assert.ok(!success.error, success.error);
  assert.equal(success.data.questions[0].q, "سؤال نهائي");

  const fail = applyDraftPatch("quiz", quiz, {
    ops: [{ op: "replace_text", find: "كلمة غير موجودة", replace: "شيء" }],
  });
  assert.ok(fail.error);
  assert.match(fail.error, /غير موجود/);
});
}

// ── trash-empty-scoped ──
{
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
}

// ── site-settings ──
{
const fakeRes = () => {
  const res = { statusCode: 0, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};

test("countdown: validation and wording", () => {
  assert.deepEqual(cleanCountdown(DEFAULT_COUNTDOWN), DEFAULT_COUNTDOWN);
  assert.equal(cleanCountdown({ show: true, date: "2027-02-30" }), null);
  assert.equal(cleanCountdown({ show: "yes", date: "2027-02-01" }), null);
  const now = new Date(2026, 11, 27, 12);
  assert.equal(countdownText(DEFAULT_COUNTDOWN, now), "فاضل 3 أيام على الفاينال");
  assert.equal(countdownText({ show: false, date: "2026-12-30" }, now), "");
  assert.equal(countdownText({ show: true, date: "2026-12-01" }, now), "");
});

test("site settings are developer-only and reject bad dates", async () => {
  const res = fakeRes();
  await handleSiteSettingsAction({ body: {} }, res, "site-settings-save", "a", {}, { isOwner: false });
  assert.equal(res.statusCode, 403);
  const bad = fakeRes();
  await handleSiteSettingsAction({ body: { countdown: { show: true, date: "soon" } } }, bad, "site-settings-save", "a", {}, { isOwner: true });
  assert.equal(bad.statusCode, 400);
});

test("events are summed across days", async () => {
  const rows = [{ name: "draft_open", count: 2 }, { name: "mcp_copy", count: 1 }, { name: "draft_open", count: 3 }];
  const db = { from: () => ({ select: () => ({ gte: () => ({ limit: async () => ({ data: rows, error: null }) }) }) }) };
  const res = fakeRes();
  await handleSiteSettingsAction({ body: {} }, res, "site-events-list", "a", db, { isOwner: true });
  assert.deepEqual(res.body.events, [{ name: "draft_open", count: 5 }, { name: "mcp_copy", count: 1 }]);
});
}

// ── storage-migration ──
{
const fake = (init) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};

test("moves the old key", () => {
  const s = fake({ old: "[1]" });
  migrateKey(s, "old", "new");
  assert.equal(s.getItem("new"), "[1]");
  assert.equal(s.getItem("old"), null);
});

test("adds rows an old tab saved after the move", () => {
  const s = fake({ old: '[{"id":"b"}]', new: '[{"id":"a"}]' });
  migrateKey(s, "old", "new");
  assert.deepEqual(JSON.parse(s.getItem("new")).map((r) => r.id), ["a", "b"]);
});

test("keeps the old value when the write fails", () => {
  const s = fake({ old: "[1]" });
  const set = s.setItem;
  s.setItem = (k, v) => { if (k === "new") throw new Error("full"); set(k, v); };
  migrateKey(s, "old", "new");
  assert.equal(s.getItem("old"), "[1]");
});
}

// ── context-trim ──
{
const big = (n, ch = "x") => ch.repeat(n);
const att = (name, n = 1000) => ({ mimeType: "application/pdf", name, base64: big(n, "A") });

function conversation() {
  return [
    { role: "user", content: "PAGE CONTEXT" },
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "create_quiz", input: { title: "T", questions: [1, 2, 3] }, thoughtSignature: "sig" }] },
    { role: "tool", toolCallId: "c1", toolName: "create_quiz", content: big(2000) },
    { role: "assistant", content: "done" },
    { role: "user", content: "second", attachments: [att("a.pdf")] },
    { role: "user", content: "third", attachments: [att("b.pdf")] },
    { role: "assistant", content: "", toolCalls: [{ id: "c2", name: "search_library", input: { query: "q" } }] },
    { role: "tool", toolCallId: "c2", toolName: "search_library", content: big(2000) },
    { role: "user", content: "current", attachments: [att("c.pdf")] },
    { role: "assistant", content: "", toolCalls: [{ id: "c3", name: "create_quiz", input: { title: "N", questions: [1] } }] },
    { role: "tool", toolCallId: "c3", toolName: "create_quiz", content: big(5000) },
  ];
}

test("the current turn is untouched", () => {
  const msgs = conversation();
  const out = trimContext(msgs);
  assert.deepEqual(out.slice(8), msgs.slice(8));
});

test("older long tool results are trimmed, pairing and order are intact", () => {
  const out = trimContext(conversation());
  assert.ok(out[2].content.length < TOOL_RESULT_LIMIT);
  assert.match(out[2].content, /…\[trimmed 1700 chars\]$/);
  assert.equal(out[2].toolCallId, "c1");
  assert.equal(out.length, conversation().length);
  const callIds = new Set(out.flatMap((m) => (m.toolCalls || []).map((t) => t.id)));
  for (const m of out.filter((x) => x.role === "tool")) assert.ok(callIds.has(m.toolCallId));
});

test("short old tool results are left alone", () => {
  const msgs = conversation();
  msgs[2].content = "short";
  assert.equal(trimContext(msgs)[2].content, "short");
});

test("attachments are kept for the last 2 user turns only", () => {
  const out = trimContext(conversation());
  assert.equal(out[4].attachments, undefined);
  assert.match(out[4].content, /\[attachment: a\.pdf\]/);
  assert.ok(out[5].attachments?.length);
  assert.ok(out[8].attachments?.length);
});

test("the input is never mutated", () => {
  const msgs = conversation();
  const snapshot = JSON.stringify(msgs);
  trimContext(msgs, { trimOldToolInputs: true });
  assert.equal(JSON.stringify(msgs), snapshot);
});

test("idempotent", () => {
  const once = trimContext(conversation(), { trimOldToolInputs: true });
  assert.deepEqual(trimContext(once, { trimOldToolInputs: true }), once);
});

test("history[0] page context is preserved", () => {
  assert.equal(trimContext(conversation())[0].content, "PAGE CONTEXT");
});

test("size guard strips oldest attachments, never the current turn", () => {
  const msgs = conversation();
  msgs[5].attachments = [att("b.pdf", 2000)];
  msgs[8].attachments = [att("c.pdf", 2000)];
  const out = trimContext(msgs, { maxBytes: 3000 });
  assert.equal(out[5].attachments, undefined);
  assert.ok(out[8].attachments?.length);
});

test("default limit is 3.5MB", () => {
  assert.equal(MAX_WIRE_BYTES, 3.5 * 1024 * 1024);
  assert.ok(estimateWireBytes(conversation()) > 0);
});

test("stage 2 is off by default; when on it keeps id/name/thoughtSignature", () => {
  const off = trimContext(conversation());
  assert.deepEqual(off[1].toolCalls[0].input, { title: "T", questions: [1, 2, 3] });
  const on = trimContext(conversation(), { trimOldToolInputs: true });
  const tc = on[1].toolCalls[0];
  assert.equal(tc.id, "c1");
  assert.equal(tc.name, "create_quiz");
  assert.equal(tc.thoughtSignature, "sig");
  assert.deepEqual(tc.input, { title: "T", questions_count: 3, _trimmed: true });
  // non-heavy tools and the current turn are unchanged
  assert.deepEqual(on[6].toolCalls[0].input, { query: "q" });
  assert.deepEqual(on[9], conversation()[9]);
});

test("summarizeToolInput handles non-objects", () => {
  assert.equal(summarizeToolInput(null), null);
});

test("acceptance: a 3-quiz conversation shrinks by at least 40%", () => {
  const msgs = [{ role: "user", content: "ctx" }];
  for (let i = 0; i < 3; i++) {
    msgs.push({ role: "user", content: `make quiz ${i}`, attachments: [att(`f${i}.pdf`, 200_000)] });
    msgs.push({ role: "assistant", content: "", toolCalls: [{ id: `q${i}`, name: "create_quiz", input: { title: `Q${i}`, questions: new Array(20).fill({ text: big(300) }) } }] });
    msgs.push({ role: "tool", toolCallId: `q${i}`, toolName: "create_quiz", content: big(4000) });
    msgs.push({ role: "assistant", content: "done" });
  }
  msgs.push({ role: "user", content: "one more" });
  const before = estimateWireBytes(msgs);
  const after = estimateWireBytes(trimContext(msgs));
  assert.ok(after <= before * 0.6, `before ${before} after ${after}`);
});
}
