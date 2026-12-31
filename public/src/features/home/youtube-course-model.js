// =============================================================================
// public/src/features/home/youtube-course-model.js
// PURE helpers (no DOM, no storage, no network) behind the study window:
// chapters read from a description, course statistics, the "new lecture" marks
// and timestamped notes.
// =============================================================================

import { formatDurationSeconds, canonicalWatchUrl } from "../../shared/youtube-rules.js";
import { isWatched } from "./youtube-progress.js";

export const NEW_BADGE_MS = 7 * 24 * 60 * 60 * 1000;
export const NOTE_MAX_CHARS = 500;
export const NOTES_PER_VIDEO = 100;
const NOTE_VIDEOS_MAX = 300;
const SEEN_PLAYLISTS_MAX = 100;

export const CLOCK_SOURCE = "(?:\\d{1,2}:)?\\d{1,2}:[0-5]\\d";
const BIDI_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const LINE_STARTS = new RegExp(`^\\s*(?:[-•*▪►]\\s*)?[\\[(]?(${CLOCK_SOURCE})[\\])]?\\s*[-–—:|.]*\\s*(.+?)\\s*$`);
const LINE_ENDS = new RegExp(`^\\s*(?:[-•*▪►]\\s*)?(.+?)\\s*[-–—:|]*\\s*[\\[(]?(${CLOCK_SOURCE})[\\])]?\\s*$`);

export const clockToSeconds = (clock) => String(clock).split(":").reduce((sum, part) => sum * 60 + Number(part), 0);

/** "m:ss" for a player position (always shows something, also for 0). */
export const clockOf = (seconds) => formatDurationSeconds(Math.max(0, Math.floor(Number(seconds) || 0)));

/** YouTube-style chapter lines of a description. Fewer than two lines is not a chapter list. */
export function parseChapters(description, duration = 0) {
  const out = [];
  for (const raw of String(description || "").split("\n")) {
    const line = raw.replace(BIDI_MARKS, "");
    let m = LINE_STARTS.exec(line);
    let clock = m?.[1];
    let label = m?.[2];
    if (!m) {
      m = LINE_ENDS.exec(line);
      label = m?.[1];
      clock = m?.[2];
    }
    if (!m || !label || /https?:\/\//i.test(label)) continue;
    const t = clockToSeconds(clock);
    if (duration > 0 && t >= duration) continue;
    if (out.length && t <= out[out.length - 1].t) continue;
    out.push({ t, label: label.slice(0, 80) });
  }
  return out.length >= 2 ? out : [];
}

/** Index of the chapter that contains second `t`, or -1. */
export function chapterAt(chapters, t) {
  let found = -1;
  for (let i = 0; i < chapters.length && chapters[i].t <= t; i++) found = i;
  return found;
}

/** Relative widths of the course ribbon: by duration; unknown durations count as an average lecture. */
export function ribbonWeights(items) {
  const known = items.map((it) => Number(it?.durationSeconds) || 0).filter((n) => n > 0);
  const average = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  return items.map((it) => Number(it?.durationSeconds) || average);
}

/** How much of the course is done. `percent` is by time when durations are known. */
export function courseStats(items, progress) {
  let watched = 0;
  let totalSeconds = 0;
  let doneSeconds = 0;
  for (const it of items) {
    const entry = progress?.[it.videoId];
    const length = Number(it.durationSeconds) || 0;
    const done = isWatched(entry);
    if (done) watched++;
    totalSeconds += length;
    doneSeconds += done ? length : Math.min(length, Number(entry?.t) || 0);
  }
  const percent = totalSeconds > 0
    ? Math.round((doneSeconds / totalSeconds) * 100)
    : Math.round((watched / (items.length || 1)) * 100);
  return { total: items.length, watched, totalSeconds, remainingSeconds: Math.max(0, totalSeconds - doneSeconds), percent };
}

/** "3 س 20 د" / "45 د". */
export function formatStudyTime(seconds) {
  const minutes = Math.round((Number(seconds) || 0) / 60);
  if (minutes < 1) return "أقل من دقيقة";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} د`;
  return m ? `${h} س ${m} د` : `${h} س`;
}

/**
 * Remembers which videos of a playlist this device has already seen listed, so videos added
 * later can be marked «جديدة» for a week. Store: { [playlistId]: { k: ids, f: {id: since}, at } }.
 * The first visit marks nothing.
 * @returns {{store: object, fresh: Set<string>}}
 */
export function updateSeen(store, playlistId, ids, now = Date.now()) {
  const prev = store?.[playlistId];
  const known = new Set(Array.isArray(prev?.k) ? prev.k : []);
  const since = {};
  if (prev) {
    for (const [id, at] of Object.entries(prev.f || {})) if (now - at < NEW_BADGE_MS) since[id] = at;
    for (const id of ids) if (!known.has(id)) since[id] = now;
  }
  for (const id of ids) known.add(id);
  const next = { ...store, [playlistId]: { k: [...known].slice(-600), f: since, at: now } };
  const keys = Object.keys(next);
  if (keys.length > SEEN_PLAYLISTS_MAX) {
    keys.sort((a, b) => next[b].at - next[a].at);
    for (const key of keys.slice(SEEN_PLAYLISTS_MAX)) delete next[key];
  }
  return { store: next, fresh: new Set(ids.filter((id) => since[id])) };
}

/** Drops the «جديدة» mark of one video (it was opened). */
export function clearFresh(store, playlistId, videoId) {
  const rec = store?.[playlistId];
  if (!rec?.f?.[videoId]) return store;
  const f = { ...rec.f };
  delete f[videoId];
  return { ...store, [playlistId]: { ...rec, f } };
}

export const notesFor = (store, videoId) => (Array.isArray(store?.[videoId]) ? store[videoId] : []);

/** Adds a note at second `t`. Returns the same store when the text is empty or the video is full. */
export function addNote(store, videoId, { t, text }, now = Date.now()) {
  const clean = String(text || "").trim().slice(0, NOTE_MAX_CHARS);
  const list = notesFor(store, videoId);
  if (!videoId || !clean || list.length >= NOTES_PER_VIDEO) return store;
  const note = { id: `${now.toString(36)}-${list.length}`, t: Math.max(0, Math.floor(Number(t) || 0)), text: clean, at: now };
  const next = { ...store, [videoId]: [...list, note].sort((a, b) => a.t - b.t || a.at - b.at) };
  const keys = Object.keys(next);
  if (keys.length > NOTE_VIDEOS_MAX) {
    const newest = (k) => Math.max(0, ...next[k].map((n) => n.at));
    keys.sort((a, b) => newest(b) - newest(a));
    for (const key of keys.slice(NOTE_VIDEOS_MAX)) delete next[key];
  }
  return next;
}

export function removeNote(store, videoId, noteId) {
  const list = notesFor(store, videoId).filter((n) => n.id !== noteId);
  const next = { ...store };
  if (list.length) next[videoId] = list;
  else delete next[videoId];
  return next;
}

/** Markdown of every note of `videos` ([{videoId,title}]), each timestamp linking to that moment. */
export function notesMarkdown(heading, videos, store) {
  const blocks = [];
  for (const v of videos) {
    const list = notesFor(store, v.videoId);
    if (!list.length) continue;
    blocks.push(`## ${v.title}\n` + list
      .map((n) => `- [${clockOf(n.t)}](${canonicalWatchUrl(v.videoId)}&t=${n.t}s) ${n.text.replace(/\n+/g, " ")}`)
      .join("\n"));
  }
  return blocks.length ? [`# ${heading}`, ...blocks].join("\n\n") : "";
}
