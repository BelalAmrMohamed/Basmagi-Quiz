// =============================================================================
// api/_youtubeRefresh.js
// Pure helpers for the manual YouTube metadata refresh (action refresh-youtube-metadata in
// api/admin.js). The admin's browser fetches fresh data through /api/youtube and posts it; this
// server never calls YouTube, so every field is re-validated here. No I/O in this file.
// =============================================================================

import { publishedVideoFields } from "../scripts/lib/youtube-mcp-model.js";
import { YOUTUBE_LIMITS, isAllowedThumbnailUrl } from "../scripts/lib/youtube-rules.js";

export const REFRESH_MAX_ITEMS = 200;

/** Validates an admin-typed description for a published YouTube item. Throws Error(<Arabic>). */
export function cleanYoutubeDescription(description) {
  if (description === undefined || description === null) return "";
  if (typeof description !== "string") throw new Error("الوصف يجب أن يكون نصاً.");
  const clean = description.trim();
  if (clean.length > YOUTUBE_LIMITS.descriptionMax) {
    throw new Error(`الوصف طويل جداً (الحد الأقصى ${YOUTUBE_LIMITS.descriptionMax} حرف).`);
  }
  return clean;
}

/**
 * Column patch for one row from fresh data YouTube returned. Edited fields are skipped. Throws
 * Error(<Arabic>) when the fresh data is invalid (the row is then reported as failed, untouched).
 * Never touches youtube_id, playlist_id, items or the counts.
 * @param {object} row youtube_public row
 * @param {object} meta fresh data from /api/youtube (video item, or playlist object)
 * @param {string} nowIso
 */
export function refreshPatch(row, meta, nowIso) {
  const patch = { refreshed_at: nowIso, unavailable_at: null, updated_at: nowIso };
  if (row.kind === "playlist") {
    const title = String(meta?.title || "").trim().slice(0, YOUTUBE_LIMITS.titleMax);
    if (!title) throw new Error("عنوان قائمة التشغيل مطلوب.");
    if (!row.title_edited) patch.title = title;
    patch.channel_title = String(meta?.channelTitle || "").trim().slice(0, YOUTUBE_LIMITS.channelMax);
    if (isAllowedThumbnailUrl(meta?.channelThumbnailUrl)) patch.channel_thumbnail_url = meta.channelThumbnailUrl;
    if (isAllowedThumbnailUrl(meta?.thumbnailUrl)) patch.thumbnail_url = meta.thumbnailUrl;
    return patch;
  }
  const f = publishedVideoFields({ youtubeId: row.youtube_id, meta: meta || {} });
  if (!row.title_edited) patch.title = f.title;
  if (!row.description_edited) patch.description = f.description;
  patch.channel_title = f.channel_title;
  patch.channel_id = f.channel_id;
  if (f.channel_thumbnail_url) patch.channel_thumbnail_url = f.channel_thumbnail_url;
  if (f.thumbnail_url) patch.thumbnail_url = f.thumbnail_url;
  patch.published_at = f.published_at;
  patch.duration_seconds = f.duration_seconds;
  return patch;
}
