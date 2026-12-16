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

test("the dialog and server share the block marker", () => {
  assert.ok(read("public/src/features/home/lesson-video-modal.js").includes(`const ALT = "${LESSON_VIDEO_ALT}"`));
});

test("the migration hides the video of protected lessons", () => {
  const sql = read("supabase/migrations/20261215100000_lesson_youtube_url.sql");
  assert.match(sql, /THEN youtube_url\s+ELSE NULL\s+END AS youtube_url/);
});

test("about page has the channel section and one channel constant", () => {
  const html = read("public/about.html");
  assert.match(html, /id="ch-youtube"[\s\S]*data-yt-channel target="_blank" rel="noopener"[\s\S]*data-yt-avatar/);
  assert.equal(html.includes("@basmagi-quiz"), false);
  assert.match(read("public/src/shared/youtube-channel.js"), /@basmagi-quiz/);
});

test("the card info dialog gets the video: details select, info model and shared renderer", () => {
  assert.match(read("public/src/features/home/info-details.js"), /created_by, youtube_url"\);\s*export const fetchNotebookDetails/);
  const info = read("public/src/features/home/lesson-info-modal.js");
  assert.match(info, /youtubeUrl: row\?\.youtube_url/);
  assert.match(info, /renderLessonVideoSection\(info\.youtubeUrl\)/);
  assert.equal(read("public/src/features/lesson/lesson-info-modal.js").includes("renderLessonVideoSection"), false);
});

test("the lesson video dialog is a centred overlay that lists channel uploads and accepts pasted links", () => {
  const modal = read("public/src/features/home/lesson-video-modal.js");
  assert.match(modal, /yt-modal-overlay/);
  assert.match(modal, /action: "channel"/);
  assert.match(modal, /mousedown/);
  assert.equal(/<dialog|showModal/.test(modal), false);
  assert.match(read("scripts/page-bundles.json"), /features\/home\/youtube-video-modal\.css/);
});

import { suggestVideoForLesson } from "../public/src/shared/lesson-video-match.js";
test("suggestVideoForLesson picks the clear title match, nothing when unclear", () => {
  const vids = [{ title: "Lec 5: Logistic Regression - شرح" }, { title: "Lec 4: Regression 2" }, { title: "Intro" }];
  assert.equal(suggestVideoForLesson("Lec 5: Logistic Regression", vids), vids[0]);
  assert.equal(suggestVideoForLesson("Operations Research", vids), null);
  assert.equal(suggestVideoForLesson("Lec 5", [{ title: "Lec 5 part A" }, { title: "Lec 5 part B" }]), null);
  assert.equal(suggestVideoForLesson("الانحدار اللوجستي", [{ title: "شرح الانحدار اللوجستى" }]).title, "شرح الانحدار اللوجستى");
});

test("badge, lesson-page player and manifest fallback are wired", () => {
  assert.match(read("public/src/shared/quizManifest.js"), /question_count, youtube_url[\s\S]*youtubeUrl: row\.youtube_url/);
  assert.match(read("public/src/features/home/item-card.js"), /lesson\.youtubeUrl \? "▶ فيديو" : "", tag: true/);
  assert.match(read("public/src/features/lesson/lesson-view.js"), /renderLessonVideoCard\(lesson\)/);
  assert.match(read("api/admin.js"), /"list-lessons",\s*"update-lesson"/);
});
