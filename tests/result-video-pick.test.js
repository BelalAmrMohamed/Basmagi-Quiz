import test from "node:test";
import assert from "node:assert/strict";
import {
  RESULT_VIDEO_THEMES, defaultPrefs, normalizePrefs, readPrefs, writePrefs, hashSeed, attemptSeed,
  pickResultVideo, bandCoverage, PREFS_KEY,
} from "../public/src/shared/result-video-pick.js";
import { fitSize, videoBitrateFor, COMPRESS_LIMITS, MB } from "../public/src/features/control/result-video-compress.js";

const vid = (id, theme, min, max) => ({ id, theme, min_pct: min, max_pct: max, enabled: true });
const memStorage = (init = {}) => {
  const m = { ...init };
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m };
};

test("defaults: everything on; malformed input falls back to on", () => {
  const d = defaultPrefs();
  assert.equal(d.enabled, true);
  assert.deepEqual(Object.keys(d.themes).sort(), RESULT_VIDEO_THEMES.map((t) => t.id).sort());
  assert.ok(Object.values(d.themes).every((v) => v === true));
  for (const bad of [null, undefined, 5, "x", [], { themes: 3 }, { enabled: "no" }]) assert.deepEqual(normalizePrefs(bad), d);
});

test("normalizePrefs keeps only explicit false and ignores unknown themes", () => {
  const p = normalizePrefs({ enabled: false, themes: { quran: false, ghost: false, dawah: "x" } });
  assert.equal(p.enabled, false);
  assert.equal(p.themes.quran, false);
  assert.equal(p.themes.dawah, true);
  assert.equal("ghost" in p.themes, false);
});

test("prefs round-trip through storage; broken storage never throws", () => {
  const s = memStorage();
  assert.deepEqual(readPrefs(s), defaultPrefs());
  assert.equal(writePrefs({ enabled: true, themes: { meme_negative: false } }, s), true);
  assert.equal(readPrefs(s).themes.meme_negative, false);
  assert.equal(readPrefs(memStorage({ [PREFS_KEY]: "{not json" })).enabled, true);
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.deepEqual(readPrefs(broken), defaultPrefs());
  assert.equal(writePrefs(defaultPrefs(), broken), false);
});

test("hashSeed is stable and spreads", () => {
  assert.equal(hashSeed("a|b"), hashSeed("a|b"));
  assert.notEqual(hashSeed("a|b"), hashSeed("a|c"));
  assert.ok(Number.isInteger(hashSeed("")) && hashSeed("") >= 0);
});

test("attemptSeed: same attempt same seed, different attempt different seed", () => {
  const r = { examId: "e1", timeElapsed: 90, score: 7, total: 10, userAnswers: [1, 2, 3] };
  assert.equal(attemptSeed(r), attemptSeed({ ...r }));
  assert.notEqual(attemptSeed(r), attemptSeed({ ...r, userAnswers: [1, 2, 4] }));
  assert.doesNotThrow(() => attemptSeed(null));
});

test("pick: only videos whose range contains the score, boundaries inclusive", () => {
  const vs = [vid("a", "meme_negative", 0, 49), vid("b", "dawah", 50, 69), vid("c", "meme_positive", 70, 100)];
  const at = (pct) => pickResultVideo(vs, pct, defaultPrefs(), "s")?.id;
  assert.equal(at(0), "a");
  assert.equal(at(49), "a");
  assert.equal(at(50), "b");
  assert.equal(at(69), "b");
  assert.equal(at(70), "c");
  assert.equal(at(100), "c");
  assert.equal(at(49.6), "b", "rounds like the hero percentage");
});

test("pick: clamps out-of-range and rejects non-numbers", () => {
  const vs = [vid("a", "meme_negative", 0, 100)];
  assert.equal(pickResultVideo(vs, -5, defaultPrefs(), "s")?.id, "a");
  assert.equal(pickResultVideo(vs, 250, defaultPrefs(), "s")?.id, "a");
  assert.equal(pickResultVideo(vs, NaN, defaultPrefs(), "s"), null);
  assert.equal(pickResultVideo(vs, undefined, defaultPrefs(), "s"), null);
});

test("pick: master switch and theme switches are respected", () => {
  const vs = [vid("q", "quran", 0, 100), vid("m", "meme_positive", 0, 100)];
  assert.equal(pickResultVideo(vs, 80, { enabled: false }, "s"), null);
  const noQuran = { enabled: true, themes: { quran: false } };
  for (let i = 0; i < 20; i++) assert.equal(pickResultVideo(vs, 80, noQuran, `seed${i}`).id, "m");
  const none = { enabled: true, themes: { quran: false, meme_positive: false } };
  assert.equal(pickResultVideo(vs, 80, none, "s"), null);
});

test("pick: stable per seed regardless of input order, and varies across seeds", () => {
  const vs = ["a", "b", "c", "d"].map((id) => vid(id, "meme_positive", 0, 100));
  const first = pickResultVideo(vs, 90, defaultPrefs(), "attempt-1").id;
  assert.equal(pickResultVideo([...vs].reverse(), 90, defaultPrefs(), "attempt-1").id, first);
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(pickResultVideo(vs, 90, defaultPrefs(), `attempt-${i}`).id);
  assert.equal(seen.size, 4, "every matching video gets picked sometimes");
});

test("pick: empty / bad lists give null", () => {
  assert.equal(pickResultVideo([], 50, defaultPrefs(), "s"), null);
  assert.equal(pickResultVideo(null, 50, defaultPrefs(), "s"), null);
  assert.equal(pickResultVideo([null, undefined], 50, defaultPrefs(), "s"), null);
});

test("bandCoverage counts enabled videos overlapping each band", () => {
  const vs = [vid("a", "meme_positive", 70, 100), vid("b", "quran", 70, 89), { ...vid("c", "dawah", 50, 69), enabled: false }];
  const cov = Object.fromEntries(bandCoverage(vs).map((b) => [`${b.min}-${b.max}`, b.count]));
  assert.deepEqual(cov, { "0-49": 0, "50-69": 0, "70-89": 2, "90-100": 1 });
});

test("compress helpers: fitSize keeps aspect, even numbers, never upscales", () => {
  assert.deepEqual(fitSize(1920, 1080), { width: 854, height: 480 });
  assert.deepEqual(fitSize(1080, 1920), { width: 480, height: 854 });
  assert.deepEqual(fitSize(320, 240), { width: 320, height: 240 });
  for (const [w, h] of [[1279, 721], [1001, 1999], [333, 777]]) {
    const o = fitSize(w, h);
    assert.ok(o.width % 2 === 0 && o.height % 2 === 0);
    assert.ok(Math.min(o.width, o.height) <= COMPRESS_LIMITS.shortSide && Math.max(o.width, o.height) <= COMPRESS_LIMITS.longSide);
  }
});

test("compress helpers: bitrate budget lands near the target and has a floor", () => {
  const d = 20;
  const bits = (videoBitrateFor(d) + COMPRESS_LIMITS.audioBps) * d;
  assert.ok(bits / 8 <= COMPRESS_LIMITS.targetBytes, "audio + video stays under the target");
  assert.ok(bits / 8 > COMPRESS_LIMITS.targetBytes * 0.85);
  assert.equal(videoBitrateFor(30, 100), 60000);
  assert.ok(COMPRESS_LIMITS.maxBytes === 6 * MB && COMPRESS_LIMITS.targetBytes < COMPRESS_LIMITS.acceptBytes);
});
