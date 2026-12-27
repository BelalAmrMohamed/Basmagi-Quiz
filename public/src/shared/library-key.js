// Storage keys of «محتواي». Importing this module first moves data saved under the old
// "user_quizzes" names (the list holds courses, folders, lessons, notebooks and videos, not only quizzes).
export const LIBRARY_KEY = "basmagi_library";
export const LIBRARY_TRASH_KEY = "basmagi_library_trash";
export const LIBRARY_TRASH_RETENTION_KEY = "basmagi_library_trash_retention_days";

/**
 * Moves one key. The old value is removed before the new one is written, so a nearly full
 * storage can still migrate; it is put back if the write fails.
 * When both exist (a tab still running the old code saved something), list rows with new ids are added.
 */
export function migrateKey(storage, from, to) {
  const old = storage.getItem(from);
  if (old === null) return;
  const current = storage.getItem(to);
  let next = current ?? old;
  if (current !== null) {
    try {
      const a = JSON.parse(current), b = JSON.parse(old);
      if (Array.isArray(a) && Array.isArray(b)) {
        const idOf = (r) => r?.id || r?.meta?.id || r?.batchId || JSON.stringify(r);
        const have = new Set(a.map(idOf));
        next = JSON.stringify([...a, ...b.filter((r) => !have.has(idOf(r)))]);
      }
    } catch { return; } // unreadable: keep both untouched
  }
  storage.removeItem(from);
  try { storage.setItem(to, next); } catch { storage.setItem(from, old); }
}

export function migrateLibraryKeys(storage) {
  migrateKey(storage, "user_quizzes", LIBRARY_KEY);
  migrateKey(storage, "user_quizzes_trash", LIBRARY_TRASH_KEY);
  migrateKey(storage, "user_quizzes_trash_retention_days", LIBRARY_TRASH_RETENTION_KEY);
}

try { if (typeof localStorage !== "undefined") migrateLibraryKeys(localStorage); } catch { /* storage blocked */ }
