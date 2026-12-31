// public/src/shared/quiz-bulb-prefs.js
// Who hid the quiz bulb, and for how long. Shared by the quiz page and /settings.
const KEY = "bq_quiz_bulb";
const BATCH = 4;
const MAX_HIDDEN = 300;

function read(store) {
  try {
    const v = JSON.parse(store.getItem(KEY)) || {};
    return { forever: v.forever === true, quizzes: Array.isArray(v.quizzes) ? v.quizzes : [], batch: Array.isArray(v.batch) ? v.batch : null };
  } catch {
    return { forever: false, quizzes: [], batch: null };
  }
}

function write(store, value) {
  try { store.setItem(KEY, JSON.stringify(value)); } catch { /* storage blocked: hidden until reload */ }
}

/** Call once per quiz visit: a running "4 quizzes" batch counts each new quiz here. */
export function isBulbHidden(quizId, store = localStorage) {
  const v = read(store);
  if (v.forever || v.quizzes.includes(quizId)) return true;
  if (!v.batch) return false;
  if (v.batch.includes(quizId)) return true;
  const hide = v.batch.length < BATCH;
  if (hide) v.batch.push(quizId);
  else v.batch = null; // the fifth quiz: the bulb is back
  write(store, v);
  return hide;
}

/** @param {"quiz"|"batch"|"forever"} mode */
export function hideBulb(mode, quizId, store = localStorage) {
  const v = read(store);
  if (mode === "forever") v.forever = true;
  else if (mode === "batch") v.batch = [quizId];
  else v.quizzes = [...v.quizzes.filter((id) => id !== quizId), quizId].slice(-MAX_HIDDEN);
  write(store, v);
}

export const isBulbOffForever = (store = localStorage) => read(store).forever;

/** The /settings switch: turning it on clears every kind of hiding. */
export function setBulbEnabled(on, store = localStorage) {
  if (on) write(store, { forever: false, quizzes: [], batch: null });
  else hideBulb("forever", "", store);
}
