import "./helpers/unref-long-timers.js";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<body></body>", { url: "https://x.test/" });
for (const k of ["window", "document", "localStorage", "sessionStorage", "HTMLElement", "MutationObserver"]) globalThis[k] = dom.window[k];
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
// adminAuth.js (imported by the UI modules) starts a keep-alive interval on import.
const { setInterval } = globalThis;
globalThis.setInterval = (...args) => setInterval(...args).unref();

const videoId = "dQw4w9WgXcQ";
const youtube_url = `https://www.youtube.com/watch?v=${videoId}`;
const upload = { videoId: "abcdefghijk", title: "الانحدار اللوجستي", publishedAt: "2026-01-01" };
const videoDetails = {
  videoId,
  title: "شرح حقيقي للفيديو",
  description: "وصف مختصر للفيديو يوضح محتوى الدرس بشكل واضح.",
  channelTitle: "قناة بصمجي",
  channelThumbnailUrl: "https://yt3.ggpht.com/avatar.jpg",
  durationSeconds: 754,
};
globalThis.fetch = async (url) => {
  const action = new URL(url, "https://x.test").searchParams.get("action");
  const data = action === "channel" ? { channel: { uploadsPlaylistId: "UU1" } }
    : action === "playlist" ? { items: [upload] }
      : action === "video" ? { items: [videoDetails] }
        : { items: [] };
  return { ok: true, status: 200, json: async () => data };
};
const tick = () => new Promise((r) => setTimeout(r, 20));

const { openLessonVideoModal } = await import("../public/src/features/home/lesson-video-modal.js");
const info = await import("../public/src/features/home/lesson-info-modal.js");
const { setSharedSupabaseClient } = await import("../public/src/shared/supabaseClientRegistry.js");

async function open(postAdminAction) {
  openLessonVideoModal({ lessonId: "l1", title: upload.title, postAdminAction });
  await tick();
  const q = (s) => document.querySelector(s);
  return {
    q,
    save: q(".lesson-video-modal .yt-btn--primary"),
    close: () => q(".yt-modal__close").click(),
  };
}

test("video dialog: a lesson that already has a video keeps it selected so placements can be saved directly", async () => {
  const calls = [];
  // The lesson answers after the channel list, the order that previously preselected a replacement.
  const m = await open(async (action, payload) => {
    calls.push({ action, payload });
    if (action === "get-lesson") { await new Promise((r) => setTimeout(r, 5)); return { lesson: { youtube_url } }; }
    return { ok: true };
  });
  assert.equal(m.q(".lesson-video-current").hidden, false);
  assert.ok(m.q(".lesson-video-current .yt-row"));
  assert.equal(m.q(".yt-modal__status").textContent, "");
  assert.equal(m.save.textContent, "حفظ");
  assert.equal(m.save.disabled, false, "existing video should stay selected so placements can be saved without re-picking");
  assert.equal(m.q(".yt-modal__body .yt-row.is-selected"), null, "the suggestion must not replace the current video");
  m.save.click();
  await tick();
  const saved = calls.find((c) => c.action === "set-lesson-video");
  assert.ok(saved, "saving placements immediately should call set-lesson-video");
  assert.equal(saved.payload.url, youtube_url);
});

test("video dialog: a lesson without a video preselects the matching upload", async () => {
  const m = await open(async () => ({ lesson: {} }));
  assert.equal(m.save.disabled, false);
  m.close();
});

test("video dialog: load failures are specific, stay visible and keep Save off", async () => {
  for (const [action, expected] of [[async () => null, /رفض الخادم/], [async () => { throw new Error("boom"); }, /boom/]]) {
    const m = await open(action);
    m.q(".yt-modal__body .yt-row").click();
    assert.match(m.q(".yt-modal__status").textContent, expected);
    assert.equal(m.save.textContent, "حفظ");
    assert.equal(m.save.disabled, true);
    m.close();
  }
});

const row = { id: "11111111-1111-1111-1111-111111111111", created_by: "u1", meta: { title: "درس" } };

test("lesson info builder renders the video row", () => {
  const html = info.buildLessonCoreHtml(info.collectLessonInfo({ ...row, youtube_url }));
  assert.match(html, /class="lesson-video-row"/);
  assert.ok(html.includes(videoId));
});

test("lesson info dialog leaves the skeleton and hydrates YouTube card metadata", async () => {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { youtube_url }, error: null }) };
  setSharedSupabaseClient({ from: () => query, rpc: async () => ({ data: 3, error: null }) });
  const root = document.body.appendChild(document.createElement("div"));
  const data = info.collectLessonInfo(row);
  root.innerHTML = info.buildLessonInfoBodyHtml(data);
  assert.ok(root.querySelector(".info-skel"));
  info.hydrateLessonCreator(root, data);
  await tick();
  await tick();
  assert.equal(root.querySelector(".info-skel"), null);
  assert.ok(root.querySelector(".lesson-video-row"));
  assert.equal(root.querySelector("[data-yt-title]").textContent, videoDetails.title);
  assert.equal(root.querySelector("[data-yt-desc]"), null, "description should not be rendered in the info card");
  assert.equal(root.querySelector("[data-yt-duration]").textContent, "12:34");
  assert.equal(root.querySelector("[data-yt-duration]").hidden, false);
  assert.equal(root.querySelector("[data-yt-channel]").hidden, false);
  assert.equal(root.querySelector("[data-yt-channel]").getAttribute("dir"), "ltr");
  assert.equal(root.querySelector("[data-yt-channel-name]").textContent, videoDetails.channelTitle);
  assert.equal(root.querySelector("[data-yt-avatar]").getAttribute("src"), videoDetails.channelThumbnailUrl);
  root.remove();
});

test("lesson info dialog drops the skeleton even if the re-render throws", async (t) => {
  t.mock.method(console, "error", () => {});
  const root = document.body.appendChild(document.createElement("div"));
  const data = info.collectLessonInfo(row);
  root.innerHTML = info.buildLessonInfoBodyHtml(data);
  Object.defineProperty(data, "viewCount", { get() { throw new Error("boom"); }, set() {} });
  info.hydrateLessonCreator(root, data);
  await tick();
  assert.equal(root.querySelector(".info-skel"), null);
  assert.ok(root.textContent.includes("درس"));
  root.remove();
});
