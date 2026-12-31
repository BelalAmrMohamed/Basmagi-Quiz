// PURE (no DOM / storage): watch-progress rules for YouTube items, per device.
// Store shape: { [videoId]: { t, d, at } } plus playlist rows under `list:<playlistId>`:
// { t:0, d:0, at, v: videoId, i: index, n: count }. Nothing else about the user is kept.

export const PROGRESS_KEY = "bq_youtube_progress";
export const PROGRESS_MAX = 500;
export const SAVE_INTERVAL_MS = 5000;
export const RESUME_MIN_SECONDS = 5;
export const RESUME_MAX_RATIO = 0.95;
export const WATCHED_RATIO = 0.9;
export const LIST_PREFIX = "list:";

const num = (v) => typeof v === "number" && Number.isFinite(v);
const int = (v) => Number.isInteger(v) && v >= 0;

function validEntry(e) {
  if (!e || typeof e !== "object") return false;
  if (!num(e.t) || e.t < 0 || !num(e.d) || e.d < 0 || !num(e.at)) return false;
  if (e.v !== undefined && typeof e.v !== "string") return false;
  if (e.i !== undefined && !int(e.i)) return false;
  if (e.n !== undefined && !int(e.n)) return false;
  return true;
}

/** Parses the stored JSON. Corrupt input or rows are dropped; never throws. */
export function parseProgress(raw) {
  let obj;
  try {
    obj = JSON.parse(raw || "{}");
  } catch {
    return {};
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__" || !validEntry(v)) continue;
    out[k] = v;
  }
  return out;
}

/** Keeps the newest `max` entries (by `at`). */
export function capProgress(store, max = PROGRESS_MAX) {
  const keys = Object.keys(store);
  if (keys.length <= max) return store;
  keys.sort((a, b) => store[b].at - store[a].at);
  const out = {};
  for (const k of keys.slice(0, max)) out[k] = store[k];
  return out;
}

export function recordProgress(store, videoId, { t, d }, now = Date.now(), max = PROGRESS_MAX) {
  if (!videoId || !num(t) || t < 0) return store;
  const dur = num(d) && d > 0 ? d : 0;
  const marked = store[videoId]?.w ? { w: 1 } : {}; // a manual «تمت المشاهدة» survives rewatching
  return capProgress({ ...store, [videoId]: { t: Math.min(t, dur || t), d: dur, at: now, ...marked } }, max);
}

/** Marks a video watched by hand, or forgets its progress (`on` = false). */
export function setWatched(store, videoId, on, duration = 0, now = Date.now(), max = PROGRESS_MAX) {
  if (!videoId) return store;
  if (!on) {
    const next = { ...store };
    delete next[videoId];
    return next;
  }
  const d = num(duration) && duration > 0 ? duration : store[videoId]?.d || 0;
  return capProgress({ ...store, [videoId]: { t: d, d, at: now, w: 1 } }, max);
}

export const listKeyFor = (playlistId) => `${LIST_PREFIX}${playlistId}`;

export function recordListPosition(store, playlistId, { videoId, index, count }, now = Date.now(), max = PROGRESS_MAX) {
  if (!playlistId || !videoId || !int(index)) return store;
  return capProgress({ ...store, [listKeyFor(playlistId)]: { t: 0, d: 0, at: now, v: videoId, i: index, n: int(count) ? count : 0 } }, max);
}

export const listState = (store, playlistId) => store?.[listKeyFor(playlistId)] || null;

/** Index of the last played item of a playlist, or -1 when none (or no longer in the list). */
export function lastPlayedIndex(store, playlistId, items) {
  const st = listState(store, playlistId);
  if (!st?.v) return -1;
  return (items || []).findIndex((it) => it?.videoId === st.v);
}

/** Seconds to pass as `start`, or 0 when resuming is not worth it. */
export function resumeStart(entry) {
  if (!entry || !num(entry.t) || entry.t < RESUME_MIN_SECONDS) return 0;
  if (entry.d > 0 && entry.t > entry.d * RESUME_MAX_RATIO) return 0;
  return Math.floor(entry.t);
}

export const isWatched = (entry) => Boolean(entry) && (Boolean(entry.w) || (entry.d > 0 && entry.t >= entry.d * WATCHED_RATIO));

export function progressPercent(entry) {
  if (entry?.w) return 100;
  if (!entry || !(entry.d > 0)) return 0;
  return Math.round(Math.min(Math.max(entry.t / entry.d, 0), 1) * 100);
}

/** What a card shows: { percent, watched, resume }. Playlists: `resume` once some item was played. */
export function cardProgressView(store, { playlist = false, id }) {
  if (!id) return { percent: 0, watched: false, resume: false };
  if (playlist) {
    const st = listState(store, id);
    if (!st) return { percent: 0, watched: false, resume: false };
    return { percent: st.n > 0 ? Math.round((st.i / st.n) * 100) : 0, watched: false, resume: true };
  }
  const e = store?.[id];
  return { percent: progressPercent(e), watched: isWatched(e), resume: false };
}

/** Parses an iframe postMessage payload (string or object) from YouTube's player. */
export function parsePlayerMessage(data) {
  let m = data;
  if (typeof data === "string") {
    try { m = JSON.parse(data); } catch { return null; }
  }
  if (!m || typeof m !== "object") return null;
  const out = {};
  if (m.event === "onReady") return { ready: true };
  if (m.event === "onStateChange" && num(m.info)) return { state: m.info };
  if ((m.event === "infoDelivery" || m.event === "initialDelivery") && m.info && typeof m.info === "object") {
    if (num(m.info.currentTime)) out.t = m.info.currentTime;
    if (num(m.info.duration)) out.d = m.info.duration;
    if (num(m.info.playerState)) out.state = m.info.playerState;
    if (typeof m.info.videoData?.video_id === "string") out.videoId = m.info.videoData.video_id;
    return Object.keys(out).length ? out : null;
  }
  return null;
}

/**
 * Throttled saver. feed() takes parsed player messages; saves at most every `intervalMs` while
 * playing (state 1) and on pause (2), end (0), setVideo() and flush().
 */
export function createTracker({ onSave, onEnd, onPlay, intervalMs = SAVE_INTERVAL_MS, now = Date.now } = {}) {
  let videoId = null, t = null, d = 0, state = -1, last = 0, ended = false, played = false;
  const save = () => {
    if (!videoId || t === null) return;
    last = now();
    onSave?.(videoId, t, d);
  };
  return {
    setVideo(id) {
      save();
      videoId = id; t = null; d = 0; state = -1; last = 0; ended = false; played = false;
    },
    feed(msg) {
      if (!msg || !videoId) return;
      if (msg.videoId && msg.videoId !== videoId) return;
      if (num(msg.t)) t = msg.t;
      if (num(msg.d) && msg.d > 0) d = msg.d;
      if (num(msg.state) && msg.state !== state) {
        const prev = state;
        state = msg.state;
        if (state === 1 && !played) { played = true; onPlay?.(videoId); }
        if (state === 0) {
          if (d > 0) t = d;
          save();
          if (!ended) { ended = true; onEnd?.(videoId); }
          return;
        }
        if (state === 2 && prev !== 2) { save(); return; }
        if (state === 1) ended = false;
      }
      if (state === 1 && t !== null && now() - last >= intervalMs) save();
    },
    flush: save,
  };
}
