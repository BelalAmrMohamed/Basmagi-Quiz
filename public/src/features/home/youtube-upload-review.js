// PURE (no DOM): helpers for the upload wizard's YouTube rows: thumbnail, duplicate warning
// and the per-item result list. The DB enforces one published row per video / playlist id
// (platform-wide unique indexes), so duplicates are checked against every published item.
import { isAllowedThumbnailUrl } from "../../shared/youtube-rules.js";

export const DUPLICATE_REASON = "منشور بالفعل في المنصة";
const isYoutube = (it) => it?.type === "youtube_video" || it?.type === "youtube_playlist";

export function youtubeItemKey(item) {
  if (item?.type === "youtube_playlist") return item.youtube?.playlistId ? `p:${item.youtube.playlistId}` : "";
  if (item?.type === "youtube_video") return item.youtube?.youtubeId ? `v:${item.youtube.youtubeId}` : "";
  return "";
}

/** First allowed thumbnail of a payload item ("" when none). */
export function youtubeThumbFor(item) {
  const y = item?.youtube || {};
  const cands = item?.type === "youtube_playlist"
    ? [y.playlist?.thumbnailUrl, y.meta?.thumbnailUrl, y.items?.[0]?.thumbnailUrl]
    : [y.meta?.thumbnailUrl];
  return cands.find((u) => isAllowedThumbnailUrl(u)) || "";
}

/** Keys of every published YouTube item in the (already loaded) category tree. */
export function publishedYoutubeKeys(categoryTree) {
  const keys = new Set();
  for (const node of Object.values(categoryTree || {})) {
    for (const y of node?.youtube || []) {
      if (y.kind === "playlist" && y.playlistId) keys.add(`p:${y.playlistId}`);
      else if (y.youtubeId) keys.add(`v:${y.youtubeId}`);
    }
  }
  return keys;
}

/** Payload items that are already published, or repeat an earlier item of the same batch. */
export function findYoutubeDuplicates(items, publishedKeys) {
  const seen = new Set();
  const out = [];
  for (const it of items || []) {
    if (!isYoutube(it)) continue;
    const k = youtubeItemKey(it);
    if (!k) continue;
    if (publishedKeys?.has(k) || seen.has(k)) out.push(it);
    seen.add(k);
  }
  return out;
}

export const isDuplicateReason = (r) => /منشور بالفعل|23505|duplicate key|unique/i.test(String(r || ""));

/**
 * Per-item results for the YouTube rows, matched to the server's `failed` list by name.
 * @returns {{rows: Array<{name:string,type:string,status:"ok"|"duplicate"|"failed",reason?:string}>, consumed:Set<number>}}
 */
export function youtubeResults(items, failed) {
  const list = Array.isArray(failed) ? failed : [];
  const consumed = new Set();
  const rows = [];
  for (const it of items || []) {
    if (!isYoutube(it)) continue;
    const names = [it.name, it.youtube?.meta?.title, it.youtube?.playlist?.title].filter(Boolean);
    const idx = list.findIndex((f, i) => !consumed.has(i) && names.includes(f?.name));
    const name = it.name || "يوتيوب";
    if (idx < 0) { rows.push({ name, type: it.type, status: "ok" }); continue; }
    consumed.add(idx);
    const reason = String(list[idx].reason || "");
    rows.push(isDuplicateReason(reason)
      ? { name, type: it.type, status: "duplicate", reason: DUPLICATE_REASON }
      : { name, type: it.type, status: "failed", reason: reason || "فشل الرفع" });
  }
  return { rows, consumed };
}
