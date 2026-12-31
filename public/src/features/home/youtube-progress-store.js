// Thin localStorage layer over youtube-progress.js. Every call is try/catch-wrapped:
// the page works with storage empty or blocked.
import { PROGRESS_KEY, parseProgress, recordProgress, recordListPosition, setWatched } from "./youtube-progress.js";

export const PROGRESS_EVENT = "bq-youtube-progress";
export const AUTOPLAY_KEY = "bq_youtube_autoplay";

export function readProgress(storage = globalThis.localStorage) {
  try {
    return parseProgress(storage?.getItem(PROGRESS_KEY));
  } catch {
    return {};
  }
}

function write(store, storage) {
  try {
    storage?.setItem(PROGRESS_KEY, JSON.stringify(store));
    globalThis.dispatchEvent?.(new CustomEvent(PROGRESS_EVENT));
    return true;
  } catch {
    return false;
  }
}

export const saveVideoProgress = (videoId, t, d, storage = globalThis.localStorage) =>
  write(recordProgress(readProgress(storage), videoId, { t, d }), storage);

export const saveListPosition = (playlistId, pos, storage = globalThis.localStorage) =>
  write(recordListPosition(readProgress(storage), playlistId, pos), storage);

export const saveWatched = (videoId, on, duration, storage = globalThis.localStorage) =>
  write(setWatched(readProgress(storage), videoId, on, duration), storage);

export function readAutoplay(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(AUTOPLAY_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeAutoplay(on, storage = globalThis.localStorage) {
  try {
    storage?.setItem(AUTOPLAY_KEY, on ? "1" : "0");
  } catch {
    /* not remembered */
  }
}
