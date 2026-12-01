// PURE (no DOM): link + embed-snippet builders for YouTube cards.
import { canonicalPlaylistUrl, canonicalWatchUrl, isValidPlaylistId, isValidVideoId } from "../../shared/youtube-rules.js";

const escapeAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Normalizes a published manifest item or a local «محتواي» row to { playlist, id, title }. */
export function describeYoutubeItem(item) {
  const type = item?.meta?.type;
  const playlist = type === "youtube_playlist" || item?.itemType === "youtube_playlist" || item?.kind === "playlist";
  const src = item?.meta || item || {};
  return {
    playlist,
    id: playlist ? src.playlistId : src.youtubeId,
    title: String(src.title || "").trim(),
  };
}

/** The YouTube link for a video / playlist ("" when the id is invalid). */
export function youtubeLinkFor({ playlist, id }) {
  if (playlist) return isValidPlaylistId(id) ? canonicalPlaylistUrl(id) : "";
  return isValidVideoId(id) ? canonicalWatchUrl(id) : "";
}

/** Privacy-enhanced iframe snippet. Title is attribute-escaped. "" for an invalid id. */
export function buildYoutubeEmbedCode({ playlist, id, title }) {
  if (playlist ? !isValidPlaylistId(id) : !isValidVideoId(id)) return "";
  const src = playlist
    ? `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(id)}`
    : `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`;
  const label = escapeAttr(title || (playlist ? "قائمة تشغيل يوتيوب" : "فيديو يوتيوب"));
  return `<iframe width="560" height="315" src="${src}" title="${label}" frameborder="0" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen loading="lazy"></iframe>`;
}

/**
 * Player iframe URL with the postMessage API on (no external script) and an optional resume point.
 * `start` is whole seconds (0 = omitted). `origin` is this page's origin.
 */
export function buildPlayerSrc(videoId, { start = 0, autoplay = false, origin = "" } = {}) {
  const q = ["enablejsapi=1"];
  if (origin) q.push(`origin=${encodeURIComponent(origin)}`);
  if (Number.isFinite(start) && start > 0) q.push(`start=${Math.floor(start)}`);
  if (autoplay) q.push("autoplay=1");
  return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${q.join("&")}`;
}
