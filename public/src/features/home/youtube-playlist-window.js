// =============================================================================
// public/src/features/home/youtube-playlist-window.js
// Window for a «قائمة تشغيل» object (saved in «محتواي» or published): the window
// frame from youtube-player-window.js around the study pane. The list shown is
// the stored snapshot; it is then synced with YouTube in the background.
// =============================================================================

import { isValidVideoId } from "../../shared/youtube-rules.js";
import { openYoutubeWindow, buildUnavailableNotice } from "./youtube-player-window.js";
import { buildStudyPane } from "./youtube-study-pane.js";
import { syncPublishedPlaylist, syncLocalPlaylist } from "./youtube-playlist-sync.js";

function message(node) {
  const box = document.createElement("div");
  box.className = "ytw-pane";
  box.append(node);
  return box;
}

/**
 * Opens a playlist object (meta.type "youtube_playlist").
 * @param {object} entry
 * @param {{publicId?: string, onSync?: Function}} [options] `publicId`: the youtube_public row to sync
 */
export function openYoutubePlaylistWindow(entry, { publicId, onSync } = {}) {
  const title = entry?.meta?.title || entry?.playlist?.title || "قائمة تشغيل";
  const playlistId = entry?.meta?.playlistId || entry?.playlist?.id || "";
  const items = (Array.isArray(entry?.playlist?.items) ? entry.playlist.items : [])
    .filter((it) => isValidVideoId(it?.videoId));
  // Only a copy this device owns, or a published row, can be brought up to date.
  const sync = publicId
    ? () => syncPublishedPlaylist(publicId)
    : entry?.id && playlistId
      ? (force) => syncLocalPlaylist(entry, { force })
      : null;

  let content;
  if (entry?.unavailable) {
    content = message(buildUnavailableNotice("هذه القائمة لم تعد متاحة على يوتيوب. قد تكون أصبحت خاصة أو تم حذفها."));
  } else if (items.length) {
    content = buildStudyPane({ items, playlist: true, playlistId, title, sync, onSync });
  } else {
    const empty = document.createElement("p");
    empty.className = "yt-empty";
    empty.textContent = "لا توجد فيديوهات في هذه القائمة.";
    content = message(empty);
  }
  const channel = entry?.meta?.channelTitle || entry?.playlist?.channelTitle || "";
  const win = openYoutubeWindow({
    title,
    subtitle: channel,
    content,
    key: `playlist:${entry?.id || playlistId || title}`,
    onClose: () => content.dispose?.(),
  });
  // Opening an already open playlist only raises its window: drop the pane built for nothing.
  if (!win.el.contains(content)) content.dispose?.();
  else content.attach?.(win.el);
  return win;
}
