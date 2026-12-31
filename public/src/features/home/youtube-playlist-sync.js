// =============================================================================
// public/src/features/home/youtube-playlist-sync.js
// Keeps an open playlist in step with YouTube.
//   published playlist → the server syncs it (action=sync); it is throttled there
//   playlist saved in «محتواي» → this device reloads it, at most once an hour
// =============================================================================

import { LIBRARY_KEY } from "../../shared/library-key.js";
import { getFromStorage, setInStorage } from "../../shared/storage-helpers.js";
import { ytApi } from "./youtube-library.js";
import { fetchWholePlaylist, fetchDurations } from "./youtube-playlist-fetch.js";

export const LOCAL_SYNC_TTL_MS = 60 * 60 * 1000;

export const syncPublishedPlaylist = (rowId) => ytApi({ action: "sync", id: rowId });

async function getJson(query) {
  try {
    // The hourly bucket keeps the CDN copy at most an hour old.
    const body = await ytApi({ ...query, r: String(Math.floor(Date.now() / LOCAL_SYNC_TTL_MS)) });
    return { ok: true, status: 200, body };
  } catch {
    return { ok: false };
  }
}

/**
 * Reloads a saved playlist object and writes it back to the library.
 * @returns {Promise<{syncedAt:string, items?:object[], partial?:boolean, totalCount?:number}>}
 */
export async function syncLocalPlaylist(entry, { force = false } = {}) {
  const last = entry?.playlist?.syncedAt || entry?.playlist?.importedAt;
  if (!force && last && Date.now() - Date.parse(last) < LOCAL_SYNC_TTL_MS) return { syncedAt: last };

  const result = await fetchWholePlaylist(getJson, entry.meta.playlistId);
  if (!result.ok || !result.items.length) throw new Error("sync failed");
  const known = new Map((entry.playlist.items || []).map((it) => [it.videoId, it.durationSeconds]));
  const durations = await fetchDurations(getJson, result.items.filter((it) => !known.get(it.videoId)).map((it) => it.videoId));
  const items = result.items.map((it) => ({
    ...it,
    title: it.title || "فيديو بدون عنوان",
    durationSeconds: durations.get(it.videoId) ?? known.get(it.videoId) ?? null,
  }));
  const totalCount = Math.max(Number(result.playlist.itemCount) || 0, items.length);
  const syncedAt = new Date().toISOString();

  // Re-read right before writing: the library may have changed while YouTube was answering.
  const list = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
  const row = list.find((r) => r.id === entry.id);
  if (row?.playlist) {
    Object.assign(row.playlist, { items, itemCount: totalCount, partial: result.partial, syncedAt });
    row.stats = { ...row.stats, itemCount: items.length };
    setInStorage(LIBRARY_KEY, JSON.stringify(list));
    Object.assign(entry.playlist, row.playlist);
  }
  return { syncedAt, items, partial: result.partial, totalCount };
}
