// Thin localStorage layer for the study window (notes and «جديدة» marks).
// Every call is try/catch-wrapped: the window works with storage empty or blocked.

export const NOTES_KEY = "bq_youtube_notes";
export const SEEN_KEY = "bq_youtube_seen";

function read(key) {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(key) || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function write(key, value) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const readNotes = () => read(NOTES_KEY);
export const writeNotes = (store) => write(NOTES_KEY, store);
export const readSeen = () => read(SEEN_KEY);
export const writeSeen = (store) => write(SEEN_KEY, store);
