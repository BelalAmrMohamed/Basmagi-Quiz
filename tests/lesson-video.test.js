import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyLessonVideoBlocks, LESSON_VIDEO_ALT } from "../api/_lessonVideo.js";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const content = () => ({ sections: [
  { id: "a", blocks: [{ type: "markdown", body: "x" }] },
  { id: "b", blocks: [{ type: "markdown", body: "y" }] },
  { id: "h", defaultHidden: true, blocks: [] },
] });
const ours = (c) => c.sections.flatMap((s) => s.blocks).filter((b) => b.alt === LESSON_VIDEO_ALT);

test("adds top and bottom blocks to visible sections, idempotently", () => {
  const once = applyLessonVideoBlocks(content(), { url, top: true, bottom: true });
  assert.equal(once.sections[0].blocks[0].url, url);
  assert.equal(once.sections[1].blocks.at(-1).url, url);
  assert.equal(once.sections[2].blocks.length, 0);
  assert.deepEqual(applyLessonVideoBlocks(once, { url, top: true, bottom: true }), once);
});

test("changing replaces our block; unticking or removing restores the content", () => {
  const added = applyLessonVideoBlocks(content(), { url, top: true });
  const changed = applyLessonVideoBlocks(added, { url: url.replace("dQw", "abc"), top: true });
  assert.equal(ours(changed).length, 1);
  assert.match(ours(changed)[0].url, /abc/);
  assert.deepEqual(applyLessonVideoBlocks(changed), content());
});

test("a hand-written block with the same video is neither duplicated nor removed", () => {
  const base = content();
  base.sections[0].blocks.unshift({ type: "media", kind: "video", url: "https://youtu.be/dQw4w9WgXcQ" });
  assert.deepEqual(applyLessonVideoBlocks(base, { url, top: true }), base);
  assert.deepEqual(applyLessonVideoBlocks(base), base);
});


test("the migration hides the video of protected lessons", () => {
  const sql = read("supabase/migrations/20261215100000_lesson_youtube_url.sql");
  assert.match(sql, /THEN youtube_url\s+ELSE NULL\s+END AS youtube_url/);
});




import { suggestVideoForLesson } from "../public/src/shared/lesson-video-match.js";
test("suggestVideoForLesson picks the clear title match, nothing when unclear", () => {
  const vids = [{ title: "Lec 5: Logistic Regression - شرح" }, { title: "Lec 4: Regression 2" }, { title: "Intro" }];
  assert.equal(suggestVideoForLesson("Lec 5: Logistic Regression", vids), vids[0]);
  assert.equal(suggestVideoForLesson("Operations Research", vids), null);
  assert.equal(suggestVideoForLesson("Lec 5", [{ title: "Lec 5 part A" }, { title: "Lec 5 part B" }]), null);
  assert.equal(suggestVideoForLesson("الانحدار اللوجستي", [{ title: "شرح الانحدار اللوجستى" }]).title, "شرح الانحدار اللوجستى");
});

