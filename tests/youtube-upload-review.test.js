import test from "node:test";
import assert from "node:assert/strict";
import { youtubeItemKey, youtubeThumbFor, publishedYoutubeKeys, findYoutubeDuplicates, youtubeResults } from "../public/src/features/home/youtube-upload-review.js";

const vid = (id, name = id, thumb = "https://i.ytimg.com/vi/x/hq.jpg") => ({ type: "youtube_video", name, youtube: { youtubeId: id, meta: { thumbnailUrl: thumb } } });
const pl = (id, name = id) => ({ type: "youtube_playlist", name, youtube: { playlistId: id, items: [{ thumbnailUrl: "https://i.ytimg.com/vi/y/hq.jpg" }] } });

test("keys, thumbnails", () => {
  assert.equal(youtubeItemKey(vid("a")), "v:a");
  assert.equal(youtubeItemKey(pl("P")), "p:P");
  assert.equal(youtubeThumbFor(vid("a")), "https://i.ytimg.com/vi/x/hq.jpg");
  assert.equal(youtubeThumbFor(vid("a", "a", "http://evil/x.jpg")), "");
  assert.equal(youtubeThumbFor(pl("P")), "https://i.ytimg.com/vi/y/hq.jpg");
});

test("duplicates: published or repeated in the batch", () => {
  const keys = publishedYoutubeKeys({ c1: { youtube: [{ kind: "video", youtubeId: "a" }, { kind: "playlist", playlistId: "P" }] }, c2: {} });
  const dups = findYoutubeDuplicates([vid("a"), vid("b"), vid("b", "b2"), pl("P"), { type: "quiz" }], keys);
  assert.deepEqual(dups.map((d) => d.name), ["a", "b2", "P"]);
});

test("per-item results: success, duplicate, failed", () => {
  const items = [vid("a", "A"), vid("b", "B"), pl("P", "L"), { type: "quiz", name: "Q" }];
  const failed = [{ name: "B", reason: "هذا المحتوى منشور بالفعل" }, { name: "L", reason: "boom" }, { name: "Q", reason: "x" }];
  const { rows, consumed } = youtubeResults(items, failed);
  assert.deepEqual(rows.map((r) => r.status), ["ok", "duplicate", "failed"]);
  assert.equal(rows[2].reason, "boom");
  assert.deepEqual([...consumed], [0, 1]);
});
