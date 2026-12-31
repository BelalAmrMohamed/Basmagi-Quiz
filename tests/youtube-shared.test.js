import test from "node:test";
import assert from "node:assert/strict";
import handler from "../supabase/functions/youtube/handler.js";
import { buildYoutubeAttachment, formatDuration, isYoutubeAttachment } from "../public/src/components/ai-agent/core/youtube-attachment.js";
import { ATTACHMENT_KIND_LABEL_AR, ATTACHMENT_YOUTUBE_ICON_SVG, iconForAttachment, expandPlatformAttachment } from "../public/src/components/ai-agent/core/chat-attachments.js";
import { buildYoutubeEmbedCode, describeYoutubeItem, youtubeLinkFor, buildPlayerSrc } from "../public/src/features/home/youtube-embed.js";
import { isAllowedThumbnailUrl, normalizeVideoMeta, validateSearchQuery, YOUTUBE_LIMITS, parseYoutubeInput, parseIsoDuration, formatDurationSeconds, normalizeVideoRef, embedUrl } from "../public/src/shared/youtube-rules.js";
import { publishedVideoFields, publishedPlaylistFields, formatPublishedDetail, formatPublishedList, pickThumbnail, playlistImportPayload, videoImportPayload } from "../public/src/shared/youtube-mcp-model.js";
import { readListHidden, clampSplit, mapDetailsForInfo, readSplit, writeSplit, SPLIT_DEFAULT_LIST } from "../public/src/features/home/youtube-window-utils.js";
import { normalizeText, filterPlaylistItems, shouldShowSearch } from "../public/src/features/home/youtube-playlist-helpers.js";
import { aeroZone, aeroRect } from "../public/src/features/home/youtube-player-window.js";
import { topmostVisibleId } from "../public/src/shared/floating-window.js";
import { parseProgress, recordProgress, capProgress, resumeStart, isWatched, progressPercent, cardProgressView, recordListPosition, lastPlayedIndex, parsePlayerMessage, createTracker, PROGRESS_MAX } from "../public/src/features/home/youtube-progress.js";
import { readProgress, saveVideoProgress, saveListPosition, readAutoplay, writeAutoplay } from "../public/src/features/home/youtube-progress-store.js";
import { extractCaptionTracks, extractPlayerCaptionTracks, parseXmlTranscript, parseVtt, parseCaptionBody, pickTrack, parseJson3, mergeSegments, fetchTranscript } from "../supabase/functions/youtube/transcript.js";
import { buildSummarizeResult, splitTranscriptParts, formatTimestamp } from "../public/src/shared/youtube-transcript.js";
import { findSavedYoutubeItem } from "../public/src/features/home/youtube-saved-lookup.js";
import { youtubeItemKey, youtubeThumbFor, publishedYoutubeKeys, findYoutubeDuplicates, youtubeResults } from "../public/src/features/home/youtube-upload-review.js";
import { readFileSync } from "node:fs";
import { ADD_YOUTUBE_TOOL, LIST_YOUTUBE_TOOL, SEARCH_YOUTUBE_TOOL } from "../api/ai-agent/_tools.js";

// ── youtube-api ──
{
const ID = "dQw4w9WgXcQ";

function mockRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  return res;
}

async function call(query, { fetchImpl, key = "test-key-123" } = {}) {
  const prevKey = process.env.YOUTUBE_DATA_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.YOUTUBE_DATA_API_KEY = key;
  globalThis.fetch = fetchImpl;
  try {
    const res = mockRes();
    await handler({ method: "GET", query, headers: {}, socket: { remoteAddress: `10.0.0.${Math.floor(Math.random() * 250)}` } }, res);
    return res;
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.YOUTUBE_DATA_API_KEY;
    else process.env.YOUTUBE_DATA_API_KEY = prevKey;
  }
}

const ok = (body) => async () => new Response(JSON.stringify(body), { status: 200 });
const fail = (status, reason) => async () =>
  new Response(JSON.stringify({ error: { code: status, errors: [{ reason }] } }), { status });

test("rejects unknown actions and malformed IDs before calling Google", async () => {
  let calls = 0;
  const f = async () => { calls++; return new Response("{}"); };
  assert.equal((await call({ action: "nope" }, { fetchImpl: f })).statusCode, 400);
  assert.equal((await call({ action: "video", ids: "bad id" }, { fetchImpl: f })).statusCode, 400);
  assert.equal((await call({ action: "search", q: "a\u0000b" }, { fetchImpl: f })).statusCode, 400);
  assert.equal(calls, 0);
});

test("missing server key yields a stable error and never calls Google", async () => {
  const res = await call({ action: "search", q: "درس" }, { fetchImpl: async () => { throw new Error("should not run"); }, key: "" });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "not_configured");
});

test("search normalizes results and never echoes the API key", async () => {
  const seen = [];
  const res = await call({ action: "search", q: "شرح الشبكات" }, {
    fetchImpl: async (url) => {
      seen.push(String(url));
      return ok({
        items: [{ id: { videoId: ID }, snippet: { title: "شرح", channelTitle: "قناة", thumbnails: { high: { url: "https://i.ytimg.com/vi/x/hq.jpg" } } } }],
        nextPageToken: "CAUQAA",
      })();
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.items[0].videoId, ID);
  assert.equal(res.body.nextPageToken, "CAUQAA");
  assert.match(seen[0], /googleapis\.com\/youtube\/v3\/search/);
  assert.equal(JSON.stringify(res.body).includes("test-key-123"), false);
});

test("successful reads are CDN-cacheable, errors are never cached", async () => {
  const okRes = await call({ action: "video", ids: ID }, { fetchImpl: ok({ items: [] }) });
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.headers["Cache-Control"], "public, s-maxage=3600, stale-while-revalidate=86400");
  const bad = await call({ action: "video", ids: ID }, { fetchImpl: fail(403, "quotaExceeded") });
  assert.equal(bad.headers["Cache-Control"], "private, no-store");
});

test("channel avatars are fetched in batches of 50 and videos are cached", async () => {
  const ids = Array.from({ length: 50 }, (_, i) => `vid${String(i + 700).padStart(8, "0")}`);
  const channel = (i) => `UC${String(i).padStart(22, "x")}`;
  const urls = [];
  const f = async (url) => {
    const u = new URL(String(url));
    urls.push(u);
    if (u.pathname.endsWith("/videos")) {
      return ok({ items: u.searchParams.get("id").split(",").map((id, i) => ({ id, snippet: { title: "t", channelId: channel(i), channelTitle: "c" }, contentDetails: { duration: "PT1M" }, status: {} })) })();
    }
    return ok({ items: u.searchParams.get("id").split(",").map((id) => ({ id, snippet: { thumbnails: {} } })) })();
  };
  const first = await call({ action: "video", ids: ids.join(",") }, { fetchImpl: f });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.items.length, 50);
  assert.equal(urls.filter((u) => u.pathname.endsWith("/videos")).length, 1, "one videos.list call");
  assert.ok(urls.filter((u) => u.pathname.endsWith("/channels")).every((u) => u.searchParams.get("id").split(",").length <= 50));
  const n = urls.length;
  await call({ action: "video", ids: ids.join(",") }, { fetchImpl: f });
  assert.equal(urls.filter((u) => u.pathname.endsWith("/videos")).length, 1, "second read served from the cache");
  assert.ok(urls.length >= n);
});

test("quota exhaustion maps to a stable 429 with no Google message", async () => {
  const res = await call({ action: "video", ids: ID }, { fetchImpl: fail(403, "quotaExceeded") });
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.code, "quota");
});

test("a missing playlist is reported, not saved as an empty playlist", async () => {
  const res = await call({ action: "playlist", id: "PLabcdefghijklmnop" }, { fetchImpl: ok({ items: [] }) });
  assert.equal(res.statusCode, 404);
});

test("playlist pages mark deleted entries unavailable and keep the next token", async () => {
  let n = 0;
  const f = async () => {
    n++;
    if (n === 1) return ok({ items: [{ id: "PLabcdefghijklmnop", snippet: { title: "قائمة", channelTitle: "c" }, contentDetails: { itemCount: 3 } }] })();
    return ok({
      items: [
        { snippet: { title: "درس 1", thumbnails: {} }, contentDetails: { videoId: ID } },
        { snippet: { title: "Deleted video" }, contentDetails: { videoId: "abcdefghijk" } },
      ],
      nextPageToken: "NEXT1",
    })();
  };
  const res = await call({ action: "playlist", id: "PLabcdefghijklmnop" }, { fetchImpl: f });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.items[0].videoId, ID);
  assert.equal(res.body.items[1].unavailable, true);
  assert.equal(res.body.items[1].videoId, null);
  assert.equal(res.body.nextPageToken, "NEXT1");
});

test("action=channel resolves a handle to its uploads playlist and validates the handle", async () => {
  let url = "";
  const fetchImpl = async (u) => {
    url = String(u);
    return new Response(JSON.stringify({ items: [{ id: "UCaaaaaaaaaaaaaaaaaaaaaa", snippet: { title: "قناة", thumbnails: { default: { url: "https://yt3.ggpht.com/a" } } }, contentDetails: { relatedPlaylists: { uploads: "UUaaaaaaaaaaaaaaaaaaaaaa" } }, brandingSettings: { image: { bannerExternalUrl: "https://yt3.googleusercontent.com/b" } } }] }), { status: 200 });
  };
  const ok = await call({ action: "channel", handle: "@basmagi-quiz" }, { fetchImpl });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.channel.uploadsPlaylistId, "UUaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(ok.body.channel.avatarUrl, "https://yt3.ggpht.com/a");
  assert.match(ok.body.channel.bannerUrl, /=w1138$/);
  assert.match(url, /forHandle=%40basmagi-quiz/);
  const bad = await call({ action: "channel", handle: "basmagi" }, { fetchImpl });
  assert.equal(bad.statusCode, 400);
});
}

// ── youtube-attachment ──
{
const VID = "dQw4w9WgXcQ";
const PL = "PLabcdefghijklmnopqrstuvwxyz012345";

test("published video attaches as kind youtube, not lesson", () => {
  const att = buildYoutubeAttachment({
    itemType: "youtube_video", id: "row-1", youtubeId: VID, title: "Intro", channelTitle: "Chan",
    description: "desc", publishedAt: "2024-05-01T10:00:00Z", durationSeconds: 3725,
  });
  assert.equal(att.kind, "youtube");
  assert.equal(att.itemType, "youtube_video");
  assert.equal(att.source, "platform");
  assert.equal(att.payload.url, `https://www.youtube.com/watch?v=${VID}`);
  assert.equal(att.payload.duration, "1:02:05");
  assert.match(att.summary, /القناة: Chan/);
  assert.match(att.summary, /2024-05-01/);
});

test("local playlist row carries its video titles", () => {
  const att = buildYoutubeAttachment({
    id: "user_youtube_playlist_1",
    meta: { type: "youtube_playlist", title: "List", playlistId: PL, channelTitle: "Chan" },
    playlist: { itemCount: 2, items: [{ title: "One" }, { title: "Two" }] },
  }, "local");
  assert.equal(att.itemType, "youtube_playlist");
  assert.equal(att.source, "local");
  assert.equal(att.payload.videoCount, 2);
  assert.deepEqual(att.payload.videoTitles, ["One", "Two"]);
});

test("icon and labels: YouTube glyph, «فيديو» / «قائمة تشغيل»", () => {
  const att = buildYoutubeAttachment({ itemType: "youtube_playlist", id: "p", playlistId: PL, title: "x" });
  assert.equal(iconForAttachment(att), ATTACHMENT_YOUTUBE_ICON_SVG);
  assert.equal(ATTACHMENT_KIND_LABEL_AR[att.itemType], "قائمة تشغيل");
  assert.equal(ATTACHMENT_KIND_LABEL_AR.youtube_video, "فيديو");
});

test("chats saved with the old kind lesson + youtube itemType still get the YouTube icon", () => {
  const old = { kind: "lesson", itemType: "youtube_video", title: "x" };
  assert.ok(isYoutubeAttachment(old));
  assert.equal(iconForAttachment(old), ATTACHMENT_YOUTUBE_ICON_SVG);
});

test("formatDuration", () => {
  assert.equal(formatDuration(125), "2:05");
  assert.equal(formatDuration(null), null);
  assert.equal(formatDuration(-1), null);
});
}

// ── youtube-embed ──
{
const VID = "dQw4w9WgXcQ";
const PL = "PLabcdefghijklmnopqrstuvwxyz012345";

test("video embed uses the nocookie player and escapes the title", () => {
  const code = buildYoutubeEmbedCode({ playlist: false, id: VID, title: 'A "quoted" <b>' });
  assert.match(code, new RegExp(`src="https://www.youtube-nocookie.com/embed/${VID}"`));
  assert.match(code, /title="A &quot;quoted&quot; &lt;b&gt;"/);
  assert.match(code, /loading="lazy"/);
  assert.match(code, /referrerpolicy=/);
  assert.match(code, /allowfullscreen/);
});

test("playlist embed uses videoseries; invalid ids give nothing", () => {
  assert.match(buildYoutubeEmbedCode({ playlist: true, id: PL, title: "x" }), /embed\/videoseries\?list=PL/);
  assert.equal(buildYoutubeEmbedCode({ playlist: false, id: "bad", title: "x" }), "");
  assert.equal(youtubeLinkFor({ playlist: false, id: "bad" }), "");
});

test("describeYoutubeItem handles local rows and manifest items", () => {
  assert.deepEqual(describeYoutubeItem({ meta: { type: "youtube_playlist", playlistId: PL, title: " T " } }), { playlist: true, id: PL, title: "T" });
  assert.deepEqual(describeYoutubeItem({ kind: "video", youtubeId: VID, title: "V" }), { playlist: false, id: VID, title: "V" });
  assert.equal(youtubeLinkFor({ playlist: true, id: PL }), `https://www.youtube.com/playlist?list=${PL}`);
});

test("list-hidden preference: saved choice wins, narrow screens default to hidden", () => {
  const mk = (v) => ({ getItem: () => v });
  assert.equal(readListHidden(mk(null), true), true);
  assert.equal(readListHidden(mk(null), false), false);
  assert.equal(readListHidden(mk("0"), true), false);
  assert.equal(readListHidden(mk("1"), false), true);
});

test("channel avatars: allowlisted hosts only, kept through normalize + publish fields", () => {
  const ok = "https://yt3.ggpht.com/abc=s88-c-k";
  assert.ok(isAllowedThumbnailUrl(ok));
  assert.ok(isAllowedThumbnailUrl("https://yt3.googleusercontent.com/x"));
  assert.ok(!isAllowedThumbnailUrl("https://evil.example/yt3.ggpht.com"));
  assert.ok(!isAllowedThumbnailUrl("http://yt3.ggpht.com/x"));
  assert.equal(normalizeVideoMeta({ title: "t", channelThumbnailUrl: ok }).channelThumbnailUrl, ok);
  assert.equal(normalizeVideoMeta({ title: "t", channelThumbnailUrl: "https://evil.example/a" }).channelThumbnailUrl, "");
  const f = publishedVideoFields({ youtubeId: VID, meta: { title: "t", channelThumbnailUrl: ok } });
  assert.equal(f.channel_thumbnail_url, ok);
});
}

// ── youtube-mcp-model ──
{
const VID = "dQw4w9WgXcQ";
const PL = "PLabcdefghijklmnop";
const THUMB = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";

test("thumbnails are taken only from YouTube's image hosts", () => {
  assert.equal(pickThumbnail({ high: { url: THUMB } }), THUMB);
  assert.equal(pickThumbnail({ high: { url: "https://evil.example/x.jpg" }, default: { url: THUMB } }), THUMB);
  assert.equal(pickThumbnail({}), "");
});

test("a video item becomes an import payload with normalized metadata", () => {
  const p = videoImportPayload({
    id: VID,
    snippet: { title: "شرح الشبكات", description: "وصف", channelTitle: "قناة", channelId: "UC" + "a".repeat(22), publishedAt: "2024-01-02T03:04:05Z", thumbnails: { high: { url: THUMB } } },
    contentDetails: { duration: "PT1H2M3S" },
    status: { embeddable: true },
  });
  assert.equal(p.youtubeId, VID);
  assert.equal(p.meta.title, "شرح الشبكات");
  assert.equal(p.meta.durationSeconds, 3723);
  assert.equal(p.meta.thumbnailUrl, THUMB);
});

test("a non-embeddable or untitled video is refused with a reason", () => {
  assert.throws(() => videoImportPayload({ id: VID, snippet: { title: "x" }, status: { embeddable: false } }), /مغلق للتضمين/);
  assert.throws(() => videoImportPayload({ id: VID, snippet: { title: "" }, status: { embeddable: true } }), /عنوان الفيديو/);
  assert.throws(() => videoImportPayload({ id: "bad" }), /معرّف الفيديو/);
});

test("a playlist payload keeps order, flags unavailable entries, and maps durations", () => {
  const durations = new Map([["vid00000001", 60]]);
  const p = playlistImportPayload({
    playlist: { id: PL, snippet: { title: "قائمة", channelTitle: "قناة" }, contentDetails: { itemCount: 3 } },
    items: [
      { videoId: "vid00000001", title: "one", thumbnailUrl: THUMB, unavailable: false },
      { videoId: "", title: "", unavailable: true },
      { videoId: "vid00000002", title: "two", unavailable: false },
    ],
    durations,
  });
  assert.equal(p.playlist.itemCount, 3);
  assert.deepEqual(p.items.map((i) => [i.title, i.durationSeconds, i.unavailable]), [["one", 60, false], ["", null, true], ["two", null, false]]);
  assert.equal(p.items[1].videoId, null);
});

test("a playlist payload is capped at 200 entries", () => {
  const items = Array.from({ length: 230 }, (_, i) => ({ videoId: `vid${String(i).padStart(8, "0")}`, title: `t${i}`, unavailable: false }));
  const p = playlistImportPayload({ playlist: { id: PL, snippet: { title: "قائمة" }, contentDetails: { itemCount: 230 } }, items, durations: new Map() });
  assert.equal(p.items.length, 200);
  assert.equal(p.playlist.itemCount, 230);
});

test("list answers show one line per item with its link, and an empty message", () => {
  const rows = [
    { kind: "video", youtube_id: VID, playlist_id: null, title: "فيديو", channel_title: "قناة" },
    { kind: "playlist", youtube_id: null, playlist_id: PL, title: "قائمة", item_count: 200, total_count: 350, partial: true },
  ];
  const text = formatPublishedList(rows, "نتائج");
  assert.match(text, /فيديو \(فيديو · قناة\) — https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ/);
  assert.match(text, /أول 200 من أصل 350 فيديو/);
  assert.equal(formatPublishedList([], "نتائج"), "نتائج: لا توجد نتائج منشورة.");
});

test("a playlist detail lists its videos in order", () => {
  const text = formatPublishedDetail({
    kind: "playlist", playlist_id: PL, title: "قائمة", channel_title: "قناة", item_count: 2, total_count: 2, partial: false,
    items: [{ title: "أ", durationSeconds: 65 }, { title: "ب", durationSeconds: null }],
  });
  assert.match(text, /1\. أ \(1:05\)/);
  assert.match(text, /2\. ب/);
  assert.match(text, /https:\/\/www\.youtube\.com\/playlist\?list=PLabcdefghijklmnop/);
});


test("an admin's video body becomes published-row fields, and bad input is refused", () => {
  const f = publishedVideoFields({
    youtubeId: VID,
    meta: { title: "شرح", description: "وصف", channelTitle: "قناة", thumbnailUrl: THUMB, durationSeconds: 90, publishedAt: "2024-01-02T03:04:05Z" },
  });
  assert.equal(f.kind, "video");
  assert.equal(f.youtube_id, VID);
  assert.equal(f.duration_seconds, 90);
  assert.throws(() => publishedVideoFields({ youtubeId: "bad", meta: { title: "x" } }), /معرّف فيديو/);
  assert.throws(() => publishedVideoFields({ youtubeId: VID, meta: { title: "" } }), /عنوان الفيديو/);
});

test("an admin's playlist body keeps only available items and marks partial when YouTube has more", () => {
  const f = publishedPlaylistFields({
    playlistId: PL,
    playlist: { id: PL, title: "قائمة", channelTitle: "قناة", itemCount: 300 },
    items: [
      { videoId: "vid00000001", title: "a", durationSeconds: 30, thumbnailUrl: THUMB },
      { videoId: "bad", title: "x" },
      { videoId: "vid00000002", title: "b", durationSeconds: -4 },
    ],
  });
  assert.equal(f.kind, "playlist");
  assert.equal(f.item_count, 2);
  assert.equal(f.total_count, 300);
  assert.equal(f.partial, true);
  assert.equal(f.items[1].durationSeconds, null);
  assert.equal(f.thumbnail_url, THUMB);
});

test("a playlist body with a mismatched ID, no title, or no available videos is refused", () => {
  assert.throws(() => publishedPlaylistFields({ playlistId: PL, playlist: { id: "PLzyxwvutsrqpon", title: "x" }, items: [] }), /معرّف قائمة/);
  assert.throws(() => publishedPlaylistFields({ playlistId: PL, playlist: { id: PL, title: " " }, items: [] }), /عنوان قائمة/);
  assert.throws(() => publishedPlaylistFields({ playlistId: PL, playlist: { id: PL, title: "x" }, items: [{ videoId: "bad" }] }), /لا توجد فيديوهات/);
  const big = Array.from({ length: 201 }, (_, i) => ({ videoId: `vid${String(i).padStart(8, "0")}`, title: "t" }));
  assert.throws(() => publishedPlaylistFields({ playlistId: PL, playlist: { id: PL, title: "x" }, items: big }), /يجب ألا يتجاوز/);
});
}

// ── youtube-playlist-helpers ──
{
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
}

// ── youtube-progress ──
{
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
}

// ── youtube-search-query ──
{
function mockRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  return res;
}

async function search(q, fetchImpl) {
  const prevKey = process.env.YOUTUBE_DATA_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.YOUTUBE_DATA_API_KEY = "test-key-123";
  globalThis.fetch = fetchImpl;
  try {
    const res = mockRes();
    const remoteAddress = `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    await handler({ method: "GET", query: { action: "search", q }, headers: {}, socket: { remoteAddress } }, res);
    return res;
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.YOUTUBE_DATA_API_KEY;
    else process.env.YOUTUBE_DATA_API_KEY = prevKey;
  }
}

test("search accepts symbols, emoji, Arabic and mixed text", () => {
  for (const q of ["a|b", "C++ / Java?", "50% off #1", "a@b.com", "🎓 مقدمة في البرمجة", "ذكاء اصطناعي"]) {
    assert.equal(validateSearchQuery(q).ok, true, q);
  }
});

test("search rejects empty input and names the rule", () => {
  const r = validateSearchQuery("   ");
  assert.equal(r.ok, false);
  assert.equal(r.code, "empty");
  assert.ok(r.message.length > 0);
});

test("search allows up to 100 characters, counted by code point", () => {
  const max = YOUTUBE_LIMITS.searchQueryMax;
  assert.equal(validateSearchQuery("x".repeat(max)).ok, true);
  assert.equal(validateSearchQuery("😀".repeat(max)).ok, true);
  assert.equal(validateSearchQuery("x".repeat(max + 1)).code, "too-long");
});

test("search rejects control characters", () => {
  for (const q of ["a\nb", "a\tb", "a\u0000b", "a\u007fb"]) {
    assert.equal(validateSearchQuery(q).code, "control-chars", JSON.stringify(q));
  }
});

test("server lets a search containing | through to YouTube", async () => {
  let calledUrl = "";
  const res = await search("a|b", async (url) => {
    calledUrl = String(url);
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  });
  assert.equal(res.statusCode, 200);
  assert.match(calledUrl, /q=a(%7C|\|)b/);
});

test("server explains a rejected search instead of a generic error", async () => {
  const res = await search("a\nb", async () => { throw new Error("YouTube must not be called"); });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "bad_request");
  assert.equal(res.body.reason, "control-chars");
  assert.match(res.body.error, /محارف/);
});
}

// ── youtube-transcript ──
{
const tracks = [
  { baseUrl: "https://www.youtube.com/api/timedtext?v=x&lang=en", languageCode: "en", kind: "asr" },
  { baseUrl: "https://www.youtube.com/api/timedtext?v=x&lang=en2", languageCode: "en" },
  { baseUrl: "https://www.youtube.com/api/timedtext?v=x&lang=ar", languageCode: "ar", kind: "asr" },
];
const page = `<script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":${JSON.stringify(tracks)},"audioTracks":[]}}};</script>`;

test("extractCaptionTracks reads the tracks out of a watch page, even with ] inside strings", () => {
  assert.equal(extractCaptionTracks(page).length, 3);
  const tricky = '"captionTracks":[{"baseUrl":"https://www.youtube.com/t?a=]","languageCode":"en"}],"x":1';
  assert.equal(extractCaptionTracks(tricky)[0].languageCode, "en");
  assert.deepEqual(extractCaptionTracks("<html>no captions</html>"), []);
});

test("pickTrack: requested language first, human beats auto, then Arabic, then English", () => {
  assert.equal(pickTrack(tracks, ["en"]).baseUrl.endsWith("lang=en2"), true);
  assert.equal(pickTrack(tracks).languageCode, "ar");
  assert.equal(pickTrack([tracks[0]]).languageCode, "en");
  assert.equal(pickTrack([]), null);
});

test("parseJson3 + mergeSegments produce ~20s timestamped lines", () => {
  const segs = parseJson3({ events: [
    { tStartMs: 0, segs: [{ utf8: "hello" }, { utf8: " world" }] },
    { tStartMs: 5000, segs: [{ utf8: "\n" }] },
    { tStartMs: 8000, segs: [{ utf8: "again" }] },
    { tStartMs: 30000, segs: [{ utf8: "later" }] },
    { tStartMs: 31000 },
  ] });
  assert.deepEqual(segs.map((s) => s.s), [0, 8, 30]);
  assert.deepEqual(mergeSegments(segs), [{ s: 0, t: "hello world again" }, { s: 30, t: "later" }]);
});

const okFetch = (map) => async (url) => {
  const hit = Object.entries(map).find(([k]) => String(url).includes(k));
  if (!hit) return { ok: false, status: 404, text: async () => "" };
  return { ok: true, status: 200, text: async () => hit[1] };
};

test("fetchTranscript: success, no captions, blocked and foreign-host protection", async () => {
  const good = await fetchTranscript("abcdefghijk", {
    fetchImpl: okFetch({ "watch?v=": page, "lang=ar": JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: "مرحبا" }] }] }) }),
  });
  assert.equal(good.available, true);
  assert.equal(good.language, "ar");
  assert.equal(good.kind, "auto");
  assert.deepEqual(good.lines, [{ s: 0, t: "مرحبا" }]);

  assert.deepEqual(await fetchTranscript("abcdefghijk", { fetchImpl: okFetch({ "watch?v=": "<html></html>" }) }), { available: false, reason: "no_captions" });
  assert.equal((await fetchTranscript("abcdefghijk", { fetchImpl: okFetch({ "watch?v=": "consent.youtube.com" }) })).reason, "blocked");
  assert.equal((await fetchTranscript("abcdefghijk", { fetchImpl: okFetch({ "watch?v=": page, "lang=ar": "" }) })).reason, "blocked");
  const evil = `"captionTracks":[{"baseUrl":"https://evil.example/x","languageCode":"ar"}]`;
  assert.equal((await fetchTranscript("abcdefghijk", { fetchImpl: okFetch({ "watch?v=": evil }) })).reason, "upstream");
  assert.equal((await fetchTranscript("abcdefghijk", { fetchImpl: async () => { throw new Error("net"); } })).reason, "upstream");
});

test("parsers: classic XML (double-encoded), srv3, VTT and body sniffing", () => {
  const xml = '<?xml version="1.0"?><transcript><text start="1.2" dur="2">it&amp;#39;s &amp;quot;ok&amp;quot;</text><text start="9" dur="1">two</text></transcript>';
  assert.deepEqual(parseXmlTranscript(xml), [{ s: 1, t: "it's \"ok\"" }, { s: 9, t: "two" }]);
  const srv3 = '<timedtext><body><p t="1500" d="1000"><s>hello</s><s> world</s></p><p t="4000" d="500">مرحبا</p></body></timedtext>';
  assert.deepEqual(parseXmlTranscript(srv3), [{ s: 1, t: "hello world" }, { s: 4, t: "مرحبا" }]);
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nline one\n\n00:00:03.000 --> 00:00:05.000\nline one\nline two\n\n01:00:00.000 --> 01:00:02.000\n<c>late</c>";
  assert.deepEqual(parseVtt(vtt), [{ s: 1, t: "line one" }, { s: 3, t: "line two" }, { s: 3600, t: "late" }]);
  assert.equal(parseCaptionBody("").length, 0);
  assert.equal(parseCaptionBody("not captions").length, 0);
  assert.equal(parseCaptionBody(JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: "a" }] }] })).length, 1);
  assert.equal(extractPlayerCaptionTracks({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: "x" }, {}] } } }).length, 1);
  assert.deepEqual(extractPlayerCaptionTracks({}), []);
});

test("fetchTranscript: the web track is empty (pot) but the InnerTube ANDROID client succeeds", async () => {
  const calls = [];
  const androidTrack = { baseUrl: "https://www.youtube.com/api/timedtext?v=abcdefghijk&lang=ar&c=ANDROID", languageCode: "ar" };
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    const ok = (text) => ({ ok: true, status: 200, text: async () => text });
    if (String(url).includes("youtubei/v1/player")) {
      const client = JSON.parse(init.body).context.client.clientName;
      return client === "ANDROID" ? ok(JSON.stringify({ playabilityStatus: { status: "OK" }, captions: { playerCaptionsTracklistRenderer: { captionTracks: [androidTrack] } } })) : ok("{}");
    }
    if (String(url).includes("c=ANDROID")) return ok(String(url).includes("fmt=json3") ? "" : '<transcript><text start="0" dur="1">مرحبا</text></transcript>'); // json3 empty, XML works
    if (String(url).includes("watch?v=")) return ok(page + ' "INNERTUBE_API_KEY":"AIzaFAKE-key_1"');
    return ok(""); // the web track: empty body
  };
  const res = await fetchTranscript("abcdefghijk", { fetchImpl, debug: true });
  assert.equal(res.available, true);
  assert.deepEqual(res.lines, [{ s: 0, t: "مرحبا" }]);
  assert.equal(res.debug.via, "player:ANDROID");
  const player = calls.find((c) => c.url.includes("youtubei/v1/player"));
  assert.equal(player.method, "POST");
  assert.ok(player.url.includes("key=AIzaFAKE-key_1"));
  const steps = res.debug.steps;
  assert.equal(steps[0].step, "watch");
  assert.equal(steps[0].captionTracks, 3);
  assert.ok(steps.some((s) => s.step === "captions" && s.fmt === "json3" && s.bytes === 0));
  // diagnostics carry names/counts only, never URLs or signatures
  assert.doesNotMatch(JSON.stringify(steps), /https?:|AIzaFAKE|signature=/);
  // without debug the result keeps its plain shape
  assert.equal("debug" in (await fetchTranscript("abcdefghijk", { fetchImpl })), false);
});

test("fetchTranscript: every source empty or bot-checked -> blocked, with the failing step in debug", async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes("youtubei/v1/player")) return { ok: true, status: 200, text: async () => JSON.stringify({ playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you’re not a bot" } }) };
    return { ok: true, status: 200, text: async () => "<html></html>" };
  };
  const res = await fetchTranscript("abcdefghijk", { fetchImpl, debug: true });
  assert.deepEqual([res.available, res.reason], [false, "blocked"]);
  assert.deepEqual(res.debug.steps.filter((s) => s.step === "player").map((s) => s.playability), ["LOGIN_REQUIRED", "LOGIN_REQUIRED"]);
});

test("splitTranscriptParts never cuts a line and stamps times", () => {
  const lines = Array.from({ length: 10 }, (_, i) => ({ s: i * 20, t: "x".repeat(50) }));
  const parts = splitTranscriptParts(lines, 200);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 200 && p.split("\n").every((l) => /^\[\d+:\d\d\] x+$/.test(l))));
  assert.equal(formatTimestamp(3725), "1:02:05");
});

const details = { title: "Simplex", channelTitle: "Ch", durationSeconds: 125, publishedAt: "2024-01-02T00:00:00Z", description: "chapters: 0:00 intro" };

test("buildSummarizeResult: transcript parts tell the model to read the rest", () => {
  const lines = Array.from({ length: 6 }, (_, i) => ({ s: i * 20, t: "y".repeat(60) }));
  const first = buildSummarizeResult(details, { available: true, language: "ar", kind: "manual", lines }, { part: 1, maxChars: 200 });
  assert.match(first, /part 1 of 3/);
  assert.match(first, /part=2/);
  const last = buildSummarizeResult(details, { available: true, language: "ar", kind: "manual", lines }, { part: 99, maxChars: 200 });
  assert.match(last, /part 3 of 3/);
  assert.doesNotMatch(last, /part=4/);
});

test("buildSummarizeResult: without a transcript it says description-only and forbids guessing", () => {
  const out = buildSummarizeResult(details, { available: false, reason: "no_captions" });
  assert.match(out, /Source: description only/);
  assert.match(out, /do not guess/);
  assert.match(out, /chapters/);
  assert.match(buildSummarizeResult(details, { available: false, reason: "service" }), /unavailable/);
});

test("findSavedYoutubeItem matches by title, video id, URL and playlist id", () => {
  const rows = [
    { id: "1", meta: { type: "youtube_video", title: "Simplex Method", youtubeId: "dQw4w9WgXcQ" } },
    { id: "2", meta: { type: "youtube_playlist", title: "OR Course", playlistId: "PLabcdefghijklmnop" } },
    { id: "3", meta: { type: "quiz", title: "Simplex Method" } },
  ];
  assert.equal(findSavedYoutubeItem(rows, "  simplex   method ").id, "1");
  assert.equal(findSavedYoutubeItem(rows, "https://youtu.be/dQw4w9WgXcQ").id, "1");
  assert.equal(findSavedYoutubeItem(rows, "OR Course").id, "2");
  assert.equal(findSavedYoutubeItem(rows, "nothing"), null);
});

test("a video attachment tells the model how to read the real content", () => {
  const text = expandPlatformAttachment({ kind: "youtube", itemType: "youtube_video", title: "V", payload: { youtubeId: "dQw4w9WgXcQ" } });
  assert.match(text, /summarize_youtube/);
  assert.match(text, /dQw4w9WgXcQ/);
  assert.doesNotMatch(expandPlatformAttachment({ kind: "youtube", itemType: "youtube_playlist", title: "P", payload: {} }), /summarize_youtube/);
});
}

// ── youtube-upload-review ──
{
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
}

// ── youtube-window-utils ──
{
test("clampSplit keeps >=320px video and >=180px list", () => {
  assert.equal(clampSplit(100, 900), 180);
  assert.equal(clampSplit(300, 900), 300);
  assert.equal(clampSplit(800, 900), 900 - 8 - 320);
  assert.equal(clampSplit(NaN, 900), SPLIT_DEFAULT_LIST);
  assert.equal(clampSplit(500, 400), 180); // window too narrow: list minimum wins
});

test("split is remembered and survives broken storage", () => {
  const mem = new Map();
  const ok = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(readSplit(ok), SPLIT_DEFAULT_LIST);
  writeSplit(412.4, ok);
  assert.equal(readSplit(ok), 412);
  const bad = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); } };
  assert.equal(readSplit(bad), SPLIT_DEFAULT_LIST);
  assert.doesNotThrow(() => writeSplit(300, bad));
});

test("mapDetailsForInfo tolerates missing fields", () => {
  assert.deepEqual(mapDetailsForInfo(undefined), { publishedAt: "", description: "" });
  assert.deepEqual(mapDetailsForInfo({ publishedAt: "2024-01-02T00:00:00Z", description: "  hi " }), { publishedAt: "2024-01-02T00:00:00Z", description: "hi" });
});
}

// ── youtube-rules ──
{
const ID = "dQw4w9WgXcQ";

test("parses bare IDs and common URL shapes", () => {
  assert.deepEqual(parseYoutubeInput(ID), { kind: "video", videoId: ID });
  assert.deepEqual(parseYoutubeInput(`https://www.youtube.com/watch?v=${ID}`), { kind: "video", videoId: ID });
  assert.deepEqual(parseYoutubeInput(`https://youtu.be/${ID}?t=42`), { kind: "video", videoId: ID });
  assert.deepEqual(parseYoutubeInput(`https://www.youtube.com/shorts/${ID}`), { kind: "video", videoId: ID });
  assert.deepEqual(parseYoutubeInput(`https://www.youtube.com/embed/${ID}`), { kind: "video", videoId: ID });
  assert.deepEqual(parseYoutubeInput(`youtube.com/watch?v=${ID}`), { kind: "video", videoId: ID });
});

test("keeps the playlist ID as provenance on a watch URL", () => {
  const r = parseYoutubeInput(`https://www.youtube.com/watch?v=${ID}&list=PLabcdefghijklmnop`);
  assert.deepEqual(r, { kind: "video", videoId: ID, playlistId: "PLabcdefghijklmnop" });
});

test("parses playlist URLs", () => {
  assert.deepEqual(
    parseYoutubeInput("https://www.youtube.com/playlist?list=PLabcdefghijklmnop"),
    { kind: "playlist", playlistId: "PLabcdefghijklmnop" },
  );
});

test("rejects non-YouTube hosts, malformed IDs, and unsupported paths", () => {
  assert.equal(parseYoutubeInput("https://evil.example/watch?v=" + ID).reason, "host");
  assert.equal(parseYoutubeInput("https://www.youtube.com/watch?v=short").reason, "video-id");
  assert.equal(parseYoutubeInput("https://www.youtube.com/channel/UCabc").reason, "unsupported-path");
  assert.equal(parseYoutubeInput("javascript:alert(1)").kind, "invalid");
  assert.equal(parseYoutubeInput("").reason, "empty");
});

test("ISO 8601 durations convert to seconds; malformed values are null", () => {
  assert.equal(parseIsoDuration("PT1H2M3S"), 3723);
  assert.equal(parseIsoDuration("PT45S"), 45);
  assert.equal(parseIsoDuration("P0D"), 0);
  assert.equal(parseIsoDuration("PT"), null);
  assert.equal(parseIsoDuration("nonsense"), null);
});

test("formats durations as m:ss or h:mm:ss", () => {
  assert.equal(formatDurationSeconds(3723), "1:02:03");
  assert.equal(formatDurationSeconds(65), "1:05");
  assert.equal(formatDurationSeconds(null), "");
});

test("thumbnails are accepted only from https ytimg hosts", () => {
  assert.equal(isAllowedThumbnailUrl("https://i.ytimg.com/vi/x/hqdefault.jpg"), true);
  assert.equal(isAllowedThumbnailUrl("http://i.ytimg.com/vi/x/hqdefault.jpg"), false);
  assert.equal(isAllowedThumbnailUrl("https://tracker.example/a.jpg"), false);
});

test("metadata is validated; absent optional fields are tolerated", () => {
  const meta = normalizeVideoMeta({ title: "درس" });
  assert.equal(meta.description, "");
  assert.equal(meta.thumbnailUrl, "");
  assert.equal(meta.durationSeconds, null);
  assert.throws(() => normalizeVideoMeta({ title: "   " }), /مطلوب/);
  assert.throws(() => normalizeVideoMeta({ title: "ok", durationSeconds: -1 }), /مدة/);
  assert.throws(() => normalizeVideoMeta({ title: "x".repeat(201) }), /طويل/);
});

test("video references are canonical and never accept embed HTML", () => {
  const ref = normalizeVideoRef(ID, { title: "t" });
  assert.equal(ref.url, `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(embedUrl(ID), `https://www.youtube-nocookie.com/embed/${ID}`);
  assert.throws(() => normalizeVideoRef('<iframe src="x">', { title: "t" }), /غير صالح/);
});

test("browser and server copies of the shared rules stay identical", () => {
  assert.equal(
    readFileSync("scripts/lib/youtube-rules.js", "utf8"),
    readFileSync("public/src/shared/youtube-rules.js", "utf8"),
    "run `npm run sync:mcp`",
  );
});
}

// ── youtube-agent-schemas ──
{
test("the three YouTube agent tools have stable names and required inputs", () => {
  assert.equal(SEARCH_YOUTUBE_TOOL.name, "search_youtube");
  assert.deepEqual(SEARCH_YOUTUBE_TOOL.input_schema.required, ["query"]);
  assert.equal(LIST_YOUTUBE_TOOL.name, "list_youtube");
  assert.deepEqual(LIST_YOUTUBE_TOOL.input_schema.properties.kind.enum, ["video", "playlist", "all"]);
  assert.equal(ADD_YOUTUBE_TOOL.name, "add_youtube");
  assert.deepEqual(ADD_YOUTUBE_TOOL.input_schema.required, ["url"]);
});
}

// ── youtube-badge-contrast ──
{
const css = readFileSync(new URL("../public/src/styles/themes.css", import.meta.url), "utf8").replace(/\r/g, "");
const THEMES = ["light", "dark", "dark-slate"];

function blocks() {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) out.push({ sel: m[1].replace(/\/\*[\s\S]*?\*\//g, "").trim(), body: m[2] });
  return out;
}
const BLOCKS = blocks();
const themeSel = (t) => (t === "light" ? /(^|,)\s*(:root|html\[data-theme="light"\])\s*(,|$)/ : new RegExp(`^html\\[data-theme="${t}"\\]$`));

function token(theme, name, depth = 0) {
  if (depth > 5) throw new Error(`token loop ${name}`);
  const scopes = theme === "light" ? ["light"] : [theme, "light"];
  for (const t of scopes) {
    for (const b of BLOCKS) {
      if (!themeSel(t).test(b.sel)) continue;
      const m = b.body.match(new RegExp(`${name}:\\s*([^;]+);`));
      if (!m) continue;
      const v = m[1].trim();
      const ref = v.match(/^var\((--[\w-]+)/);
      return ref ? token(theme, ref[1], depth + 1) : v;
    }
  }
  throw new Error(`${name} not defined for ${theme}`);
}
function rgb(v) {
  let m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    return { c: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)), a: 1 };
  }
  m = v.match(/^rgba?\(([^)]+)\)$/);
  assert.ok(m, `unsupported colour ${v}`);
  const p = m[1].split(",").map((x) => parseFloat(x));
  return { c: p.slice(0, 3), a: p[3] ?? 1 };
}
const lum = ([r, g, b]) => [r, g, b].map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

for (const theme of THEMES) {
  test(`badge token pairs reach 4.5:1 on a solid background in ${theme}`, () => {
    const bg = rgb(token(theme, "--yt-badge-bg"));
    assert.equal(bg.a, 1, "badge background must be solid");
    for (const fg of ["--yt-badge-fg", "--yt-flag-fg"]) {
      const f = rgb(token(theme, fg));
      assert.equal(f.a, 1);
      const r = contrast(f.c, bg.c);
      assert.ok(r >= 4.5, `${fg} on --yt-badge-bg in ${theme}: ${r.toFixed(2)}`);
    }
  });
}
}
