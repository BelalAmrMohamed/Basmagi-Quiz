import test from "node:test";
import assert from "node:assert/strict";
import {
  parseProgress, recordProgress, capProgress, resumeStart, isWatched, progressPercent, cardProgressView,
  recordListPosition, lastPlayedIndex, parsePlayerMessage, createTracker, PROGRESS_MAX,
} from "../public/src/features/home/youtube-progress.js";
import { readProgress, saveVideoProgress, saveListPosition, readAutoplay, writeAutoplay } from "../public/src/features/home/youtube-progress-store.js";
import { buildPlayerSrc } from "../public/src/features/home/youtube-embed.js";

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test("cap keeps the newest 500 entries", () => {
  let s = {};
  for (let i = 0; i < PROGRESS_MAX + 20; i++) s = recordProgress(s, `v${i}`, { t: 10, d: 100 }, i);
  assert.equal(Object.keys(s).length, PROGRESS_MAX);
  assert.ok(!s.v0 && s.v519);
  assert.equal(Object.keys(capProgress({ a: { t: 1, d: 2, at: 1 }, b: { t: 1, d: 2, at: 2 } }, 1)).join(), "b");
});

test("resume rules: 5 s .. 95 %", () => {
  assert.equal(resumeStart({ t: 4.9, d: 100 }), 0);
  assert.equal(resumeStart({ t: 5, d: 100 }), 5);
  assert.equal(resumeStart({ t: 42.8, d: 100 }), 42);
  assert.equal(resumeStart({ t: 95, d: 100 }), 95);
  assert.equal(resumeStart({ t: 96, d: 100 }), 0);
  assert.equal(resumeStart(undefined), 0);
});

test("watched at >= 90 %, percent and card view", () => {
  assert.equal(isWatched({ t: 89, d: 100 }), false);
  assert.equal(isWatched({ t: 90, d: 100 }), true);
  assert.equal(isWatched({ t: 5, d: 0 }), false);
  assert.equal(progressPercent({ t: 25, d: 100 }), 25);
  const s = recordListPosition(recordProgress({}, "abc", { t: 50, d: 100 }), "PL1", { videoId: "abc", index: 2, count: 8 });
  assert.deepEqual(cardProgressView(s, { id: "abc" }), { percent: 50, watched: false, resume: false });
  assert.deepEqual(cardProgressView(s, { playlist: true, id: "PL1" }), { percent: 25, watched: false, resume: true });
  assert.equal(cardProgressView(s, { playlist: true, id: "PL2" }).resume, false);
});

test("corrupt storage never throws and yields an empty store", () => {
  for (const raw of ["{bad", "[]", "null", '{"a":{"t":"x"}}', '{"__proto__":{"t":1,"d":1,"at":1}}']) assert.deepEqual(parseProgress(raw), {});
  const bad = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); } };
  assert.deepEqual(readProgress(bad), {});
  assert.equal(saveVideoProgress("abc", 1, 2, bad), false);
  assert.equal(readAutoplay(bad), true);
  assert.doesNotThrow(() => writeAutoplay(false, bad));
});

test("store round trip, list position and autoplay default", () => {
  const st = mem();
  assert.equal(readAutoplay(st), true);
  writeAutoplay(false, st);
  assert.equal(readAutoplay(st), false);
  saveVideoProgress("abc", 30, 100, st);
  saveListPosition("PL1", { videoId: "abc", index: 1, count: 3 }, st);
  const s = readProgress(st);
  assert.equal(s.abc.t, 30);
  assert.equal(lastPlayedIndex(s, "PL1", [{ videoId: "x" }, { videoId: "abc" }]), 1);
  assert.equal(lastPlayedIndex(s, "PL1", [{ videoId: "x" }]), -1);
  assert.equal(lastPlayedIndex(s, "none", []), -1);
});

test("player message parsing", () => {
  assert.deepEqual(parsePlayerMessage('{"event":"infoDelivery","info":{"currentTime":12.5,"duration":100,"playerState":1}}'), { t: 12.5, d: 100, state: 1 });
  assert.deepEqual(parsePlayerMessage({ event: "onStateChange", info: 0 }), { state: 0 });
  assert.equal(parsePlayerMessage("nope"), null);
  assert.equal(parsePlayerMessage({ event: "infoDelivery", info: {} }), null);
});

test("tracker saves every 5 s while playing, on pause, end and video change", () => {
  let clock = 0;
  const saves = [], ends = [];
  const tr = createTracker({ now: () => clock, onSave: (...a) => saves.push(a), onEnd: (id) => ends.push(id) });
  tr.setVideo("abc");
  tr.feed({ t: 1, d: 100, state: 1 }); // first playing event: last=0, now=0 -> waits
  clock = 4000; tr.feed({ t: 5 });
  assert.equal(saves.length, 0);
  clock = 5000; tr.feed({ t: 6 });
  assert.deepEqual(saves.at(-1), ["abc", 6, 100]);
  clock = 6000; tr.feed({ t: 7 });
  assert.equal(saves.length, 1);
  tr.feed({ t: 8, state: 2 });
  assert.deepEqual(saves.at(-1), ["abc", 8, 100]);
  tr.feed({ state: 1 }); tr.feed({ state: 0 });
  assert.deepEqual(saves.at(-1), ["abc", 100, 100]);
  assert.deepEqual(ends, ["abc"]);
  tr.feed({ state: 0 });
  assert.equal(ends.length, 1);
  tr.setVideo("def");
  tr.feed({ t: 9, videoId: "abc" }); // stale message from the previous video
  tr.flush();
  assert.ok(!saves.some((s) => s[0] === "def"));
});

test("player src: jsapi on, start only when > 0", () => {
  assert.equal(buildPlayerSrc("abc", { origin: "https://x.y" }), "https://www.youtube-nocookie.com/embed/abc?enablejsapi=1&origin=https%3A%2F%2Fx.y");
  assert.ok(buildPlayerSrc("abc", { start: 42.9, autoplay: true }).endsWith("enablejsapi=1&start=42&autoplay=1"));
});
