import test from "node:test";
import assert from "node:assert/strict";
import { normalizeText, filterPlaylistItems, shouldShowSearch } from "../public/src/features/home/youtube-playlist-helpers.js";
import { aeroZone, aeroRect } from "../public/src/features/home/youtube-player-window.js";
import { topmostVisibleId } from "../public/src/shared/floating-window.js";

test("Arabic normalisation unifies diacritics, alef, ya and ta marbuta", () => {
  assert.equal(normalizeText("إِدارَةُ المَدرسة"), normalizeText("اداره المدرسه"));
  assert.equal(normalizeText("على"), normalizeText("علي"));
  assert.equal(normalizeText("  Hello   WORLD "), "hello world");
});

test("filterPlaylistItems matches every word; empty query keeps all", () => {
  const items = [{ title: "أساسيات البرمجة" }, { title: "Intro to Java" }, { title: "البرمجه المتقدمة" }];
  assert.deepEqual(filterPlaylistItems(items, ""), [0, 1, 2]);
  assert.deepEqual(filterPlaylistItems(items, "برمجة"), [0, 2]);
  assert.deepEqual(filterPlaylistItems(items, "intro java"), [1]);
  assert.deepEqual(filterPlaylistItems(items, "zzz"), []);
});

test("search shows only above 12 items", () => {
  assert.equal(shouldShowSearch(12), false);
  assert.equal(shouldShowSearch(13), true);
});

test("aeroZone / aeroRect snap math", () => {
  assert.equal(aeroZone(500, 0, 1000, 800), "max");
  assert.equal(aeroZone(0, 400, 1000, 800), "left");
  assert.equal(aeroZone(999, 400, 1000, 800), "right");
  assert.equal(aeroZone(0, 10, 1000, 800), "top-left");
  assert.equal(aeroZone(1000, 790, 1000, 800), "bottom-right");
  assert.equal(aeroZone(500, 400, 1000, 800), null);
  assert.deepEqual(aeroRect("max", 1000, 800), { l: 0, t: 0, w: 1000, h: 800 });
  assert.deepEqual(aeroRect("right", 1001, 800), { l: 501, t: 0, w: 500, h: 800 });
  assert.deepEqual(aeroRect("bottom-left", 1000, 801), { l: 0, t: 401, w: 500, h: 400 });
});

test("topmostVisibleId skips minimized windows", () => {
  assert.equal(topmostVisibleId(["a", "b", "c"], (x) => x === "c"), "b");
  assert.equal(topmostVisibleId(["a"], () => true), null);
  assert.equal(topmostVisibleId([], () => false), null);
});
