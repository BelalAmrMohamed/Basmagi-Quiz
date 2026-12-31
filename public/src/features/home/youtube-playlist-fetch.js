// =============================================================================
// public/src/features/home/youtube-playlist-fetch.js
// Loads a WHOLE playlist through /api/youtube (every page up to the item cap).
// PURE apart from the injected `getJson(query)` → {ok, status, body}, so the
// admin refresh and the personal-library sync share it and tests can drive it.
// =============================================================================

import { YOUTUBE_LIMITS, isValidVideoId } from "../../shared/youtube-rules.js";

/**
 * A failed page fails the whole load: a half list must never replace a full one.
 * @returns {Promise<{ok:false, status?:number, code?:string}
 *   | {ok:true, playlist:object, items:object[], partial:boolean}>}
 */
export async function fetchWholePlaylist(getJson, playlistId) {
  let playlist = null;
  let token = null;
  let loaded = 0;
  const items = [];
  let thumbnailUrl = "";
  do {
    let res;
    try {
      res = await getJson(token ? { action: "playlist", id: playlistId, pageToken: token } : { action: "playlist", id: playlistId });
    } catch {
      return { ok: false };
    }
    if (!res.ok || !res.body?.playlist) return { ok: false, status: res.status, code: res.body?.code };
    playlist = playlist || res.body.playlist;
    const page = Array.isArray(res.body.items) ? res.body.items : [];
    loaded += page.length;
    thumbnailUrl = thumbnailUrl || page.find((it) => !it.unavailable && it.thumbnailUrl)?.thumbnailUrl || "";
    for (const it of page) {
      if (it.unavailable || !isValidVideoId(it.videoId)) continue;
      items.push({ videoId: it.videoId, title: it.title || "", thumbnailUrl: it.thumbnailUrl || "", durationSeconds: it.durationSeconds ?? null });
    }
    token = res.body.nextPageToken || null;
  } while (token && loaded < YOUTUBE_LIMITS.playlistItemsMax);
  return { ok: true, playlist, thumbnailUrl, items: items.slice(0, YOUTUBE_LIMITS.playlistItemsMax), partial: Boolean(token) };
}

/** Best effort: videoId → seconds. A failed batch just leaves those durations unknown. */
export async function fetchDurations(getJson, ids) {
  const map = new Map();
  for (let i = 0; i < ids.length; i += YOUTUBE_LIMITS.detailBatchMax) {
    try {
      const res = await getJson({ action: "video", ids: ids.slice(i, i + YOUTUBE_LIMITS.detailBatchMax).join(",") });
      for (const v of res.ok ? res.body?.items || [] : []) {
        if (Number.isInteger(v.durationSeconds)) map.set(v.videoId, v.durationSeconds);
      }
    } catch { /* keep what we have */ }
  }
  return map;
}
