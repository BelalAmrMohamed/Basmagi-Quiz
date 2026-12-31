// =============================================================================
// supabase/functions/youtube/sync.js
// Keeps PUBLISHED playlists in step with YouTube without an admin.
//   GET /api/youtube?action=sync&id=<youtube_public.id>  one playlist, when a visitor opens it
//   GET /api/youtube?action=sweep                        the stalest ones (pg_cron, every 15 min)
// Safe without a login: everything written comes from YouTube (never from the
// caller), and each row is claimed atomically at most once per TTL, which also
// bounds the quota a flood of requests can spend.
// =============================================================================

import { playlistItemsPatch } from "../../../api/_youtubeRefresh.js";
import { YOUTUBE_LIMITS, isAllowedThumbnailUrl } from "../../../scripts/lib/youtube-rules.js";

export const OPEN_TTL_MS = 15 * 60_000;
export const SWEEP_TTL_MS = 60 * 60_000;
export const SWEEP_BATCH = 8;
const RETRY_AFTER_ERROR_MS = 5 * 60_000;
const COLUMNS = "id,playlist_id,title,channel_title,thumbnail_url,items,item_count,total_count,partial,title_edited,unavailable_at,refreshed_at";

/** Minimal PostgREST access with the service key (the public role cannot write). */
export function createPlaylistStore({ url, key, fetchImpl = fetch }) {
  const call = async (query, init = {}) => {
    const res = await fetchImpl(`${url}/rest/v1/youtube_public?${query}`, {
      ...init,
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...init.headers },
    });
    if (!res.ok) throw new Error(`youtube_public ${init.method || "GET"} failed (${res.status})`);
    return init.method === "PATCH" && !init.headers?.Prefer ? null : res.json();
  };
  const playlists = "kind=eq.playlist&is_published=eq.true";
  const olderThan = (iso) => `or=(refreshed_at.is.null,refreshed_at.lt.${encodeURIComponent(iso)})`;
  return {
    get: async (id) => (await call(`id=eq.${id}&${playlists}&select=${COLUMNS}`))[0] || null,
    stalest: (cutoff, limit) => call(`${playlists}&${olderThan(cutoff)}&order=refreshed_at.asc.nullsfirst&limit=${limit}&select=${COLUMNS}`),
    /** True when this caller won the right to sync the row. */
    claim: async (id, cutoff, now) => (await call(`id=eq.${id}&${olderThan(cutoff)}&select=id`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ refreshed_at: now }),
    })).length > 0,
    update: (id, patch) => call(`id=eq.${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  };
}

/**
 * The whole playlist as YouTube has it now. Any failed page throws, so a half list never
 * replaces a full one. `loadPage(id, token)` is the proxy's action=playlist;
 * `loadDurations(ids)` → Map (only the videos the row does not know yet are asked).
 */
export async function loadSnapshot(row, { loadPage, loadDurations }) {
  let playlist = null;
  let token = null;
  const raw = [];
  do {
    const page = await loadPage(row.playlist_id, token);
    playlist = playlist || page.playlist;
    raw.push(...page.items);
    token = page.nextPageToken;
  } while (token && raw.length < YOUTUBE_LIMITS.playlistItemsMax);

  const items = raw.filter((it) => !it.unavailable).slice(0, YOUTUBE_LIMITS.playlistItemsMax);
  const known = new Map((row.items || []).filter((it) => it.durationSeconds).map((it) => [it.videoId, it.durationSeconds]));
  let durations = new Map();
  try {
    durations = await loadDurations(items.filter((it) => !known.has(it.videoId)).map((it) => it.videoId));
  } catch (err) {
    console.warn("[youtube] durations unavailable:", err?.code || err?.message);
  }
  return {
    title: playlist.title,
    channelTitle: playlist.channelTitle,
    channelThumbnailUrl: playlist.channelThumbnailUrl,
    itemCount: playlist.itemCount,
    partial: Boolean(token),
    items: items.map((it) => ({ ...it, durationSeconds: known.get(it.videoId) ?? durations.get(it.videoId) ?? null })),
  };
}

const view = (row, extra) => ({
  syncedAt: row.refreshed_at,
  items: row.items || [],
  itemCount: row.item_count,
  totalCount: row.total_count,
  partial: row.partial,
  added: 0,
  removed: 0,
  ...extra,
});

/**
 * Syncs one row unless it was synced less than `ttlMs` ago.
 * @returns what the window needs: the list, the counts and how many videos changed.
 */
export async function syncRow(row, { store, loadPage, loadDurations, ttlMs = OPEN_TTL_MS, now = Date.now() }) {
  const nowIso = new Date(now).toISOString();
  if (!(await store.claim(row.id, new Date(now - ttlMs).toISOString(), nowIso))) return view(row, { checked: false });

  let snapshot;
  try {
    snapshot = await loadSnapshot(row, { loadPage, loadDurations });
  } catch (err) {
    if (err?.code === "not_found") {
      await store.update(row.id, { unavailable_at: row.unavailable_at || nowIso, updated_at: nowIso });
      return view(row, { syncedAt: nowIso, checked: true, unavailable: true });
    }
    // Quota or network trouble: try again in a few minutes, not on every visit.
    await store.update(row.id, { refreshed_at: new Date(now - ttlMs + RETRY_AFTER_ERROR_MS).toISOString() });
    throw err;
  }

  const patch = { unavailable_at: null };
  const title = String(snapshot.title || "").trim().slice(0, YOUTUBE_LIMITS.titleMax);
  if (title && !row.title_edited && title !== row.title) patch.title = title;
  const channel = String(snapshot.channelTitle || "").trim().slice(0, YOUTUBE_LIMITS.channelMax);
  if (channel && channel !== row.channel_title) patch.channel_title = channel;
  if (isAllowedThumbnailUrl(snapshot.channelThumbnailUrl)) patch.channel_thumbnail_url = snapshot.channelThumbnailUrl;

  const list = playlistItemsPatch(row, { ...snapshot, title: title || row.title });
  if (list) {
    Object.assign(patch, list.fields);
    const thumbnail = list.fields.items.find((it) => it.thumbnailUrl)?.thumbnailUrl;
    if (thumbnail) patch.thumbnail_url = thumbnail;
    if (list.added || list.removed) patch.updated_at = nowIso;
  }
  await store.update(row.id, patch);
  return view({ ...row, ...patch, refreshed_at: nowIso }, { checked: true, added: list?.added || 0, removed: list?.removed || 0 });
}

/** Syncs up to SWEEP_BATCH of the longest-unchecked playlists. One failure does not stop the rest. */
export async function sweep({ store, loadPage, loadDurations, now = Date.now() }) {
  const rows = await store.stalest(new Date(now - SWEEP_TTL_MS).toISOString(), SWEEP_BATCH);
  const out = { checked: 0, added: 0, removed: 0, failed: 0 };
  for (const row of rows) {
    try {
      const res = await syncRow(row, { store, loadPage, loadDurations, ttlMs: SWEEP_TTL_MS, now });
      if (res.checked) out.checked++;
      out.added += res.added;
      out.removed += res.removed;
    } catch (err) {
      out.failed++;
      console.warn("[youtube] sweep failed for", row.id, err?.code || err?.message);
      if (err?.code === "quota") break;
    }
  }
  return out;
}
