// =============================================================================
// public/src/features/home/admin-bulk-model.js
// PURE helpers (no DOM, no storage) for the admin tools on the course/folder views:
//   - summarizeMoveResults(): Arabic summary of a move-items response
//   - summarizeRefresh():     Arabic summary of a refresh-youtube-metadata run
//   - collectFreshYoutube():  fetches fresh YouTube data through /api/youtube (injected `getJson`)
//                             in batches, and shapes it for action=refresh-youtube-metadata
// =============================================================================

import { fetchWholePlaylist, fetchDurations } from "./youtube-playlist-fetch.js";

export const BULK_MOVE_MAX = 50;
export const REFRESH_POST_MAX = 200;
export const YOUTUBE_BATCH = 50;

export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

/**
 * @param {Array<{id:string, ok:boolean, error?:string}>} results
 * @returns {{moved:number, failed:number, type:"success"|"warning"|"error", title:string, message:string}}
 */
export function summarizeMoveResults(results) {
  const list = Array.isArray(results) ? results : [];
  const moved = list.filter((r) => r.ok).length;
  const failed = list.length - moved;
  const reasons = new Map();
  for (const r of list) if (!r.ok) reasons.set(r.error || "سبب غير معروف.", (reasons.get(r.error || "سبب غير معروف.") || 0) + 1);
  const reasonText = [...reasons].map(([text, n]) => `${text.replace(/[.。]+$/, "")}${n > 1 ? ` (${n})` : ""}`).join("؛ ");
  if (!failed) {
    return { moved, failed, type: "success", title: "تم النقل", message: `تم نقل ${plural(moved, "عنصر واحد", "عناصر")} بنجاح.` };
  }
  if (!moved) {
    return { moved, failed, type: "error", title: "تعذّر النقل", message: `لم يتم نقل أي عنصر. السبب: ${reasonText}.` };
  }
  return {
    moved, failed, type: "warning", title: "تم نقل بعض العناصر",
    message: `تم نقل ${moved} من ${list.length} عنصراً. تعذّر نقل ${failed}: ${reasonText}.`,
  };
}

/** counts: { updated, unavailable, restored, stillUnavailable?, failed } */
export function summarizeRefresh(counts) {
  const c = { updated: 0, unavailable: 0, restored: 0, stillUnavailable: 0, failed: 0, ...counts };
  const parts = [`تم تحديث ${c.updated}`, `أصبح غير متاح ${c.unavailable}`, `أُعيد توفره ${c.restored}`, `فشل ${c.failed}`];
  if (c.added) parts.unshift(`فيديوهات جديدة ${c.added}`);
  if (c.stillUnavailable) parts.push(`ما زال غير متاح ${c.stillUnavailable}`);
  return parts.join(" · ");
}

function videoMeta(v) {
  return {
    title: v.title, description: v.description, channelTitle: v.channelTitle, channelId: v.channelId,
    channelThumbnailUrl: v.channelThumbnailUrl, thumbnailUrl: v.thumbnailUrl, publishedAt: v.publishedAt,
    durationSeconds: v.durationSeconds,
  };
}

/**
 * Fetches fresh data for published rows. `rows`: [{ id, kind, youtubeId, playlistId }].
 * `getJson(query)` → Promise<{ok:boolean, status:number, body:any}> (the browser calls /api/youtube).
 * Returns { items, failed } where `items` is ready for the server action and `failed` lists ids that
 * could not be fetched (network, quota, rate limit): those are never sent, so they stay untouched.
 */
export async function collectFreshYoutube(rows, getJson, { onProgress } = {}) {
  const items = [];
  const failed = [];
  let done = 0;
  const tick = (n) => { done += n; onProgress?.(done, rows.length); };

  const videos = rows.filter((r) => r.kind !== "playlist" && r.youtubeId);
  for (const group of chunk(videos, YOUTUBE_BATCH)) {
    let res;
    try {
      res = await getJson({ action: "video", ids: group.map((g) => g.youtubeId).join(",") });
    } catch {
      res = { ok: false };
    }
    if (!res.ok || !Array.isArray(res.body?.items)) {
      failed.push(...group.map((g) => g.id));
    } else {
      const byVideo = new Map(res.body.items.map((v) => [v.videoId, v]));
      for (const g of group) {
        const v = byVideo.get(g.youtubeId);
        items.push(v ? { id: g.id, state: "ok", meta: videoMeta(v) } : { id: g.id, state: "missing" });
      }
    }
    tick(group.length);
  }

  for (const row of rows.filter((r) => r.kind === "playlist" && r.playlistId)) {
    const res = await fetchWholePlaylist(getJson, row.playlistId);
    if (res.ok) {
      const p = res.playlist;
      const durations = await fetchDurations(getJson, res.items.map((it) => it.videoId));
      const list = res.items.map((it) => ({ ...it, durationSeconds: durations.get(it.videoId) ?? it.durationSeconds }));
      items.push({
        id: row.id,
        state: "ok",
        meta: {
          title: p.title, channelTitle: p.channelTitle, channelThumbnailUrl: p.channelThumbnailUrl,
          thumbnailUrl: res.thumbnailUrl,
          itemCount: p.itemCount, partial: res.partial, items: list,
        },
      });
    } else if (res.status === 404 && res.code === "not_found") {
      items.push({ id: row.id, state: "missing" });
    } else {
      failed.push(row.id);
    }
    tick(1);
  }
  return { items, failed };
}
