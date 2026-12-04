// =============================================================================
// public/src/shared/streak.js
// Streak and weekly goal, derived from the activity heatmap { "YYYY-MM-DD": attempts }.
//
// The server builds that heatmap with UTC day keys (see record_profile_attempts), so every
// function here uses UTC days too. That keeps /profile, /@handle and the server in agreement;
// the only visible effect is that "a day" turns over at 02:00-03:00 in Egypt, not at midnight.
// The week starts on Saturday (Egypt). Pure functions: no DOM, no storage.
// =============================================================================

export const DEFAULT_WEEKLY_GOAL = 5;
export const MIN_WEEKLY_GOAL = 1;
export const MAX_WEEKLY_GOAL = 50;
export const WEEK_START_DAY = 6; // 0 = Sunday ... 6 = Saturday
const DAY_MS = 86400000;
const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const utcDayKey = (date) => new Date(date).toISOString().slice(0, 10);
const keyToMs = (key) => Date.parse(`${key}T00:00:00.000Z`);
const msToKey = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (key, n) => msToKey(keyToMs(key) + n * DAY_MS);

export function isValidGoal(n) {
  return Number.isInteger(n) && n >= MIN_WEEKLY_GOAL && n <= MAX_WEEKLY_GOAL;
}

/** Local history (entries with an ISO `date`) -> heatmap, same shape the server stores. */
export function heatmapFromHistory(history) {
  const map = {};
  for (const h of Array.isArray(history) ? history : []) {
    const t = Date.parse(h?.date);
    if (Number.isNaN(t)) continue;
    const key = utcDayKey(t);
    map[key] = (map[key] || 0) + 1;
  }
  return map;
}

/** Adds attempts that the server has not counted yet (pending ones) to a server heatmap. */
export function mergeHeatmap(base, extraEntries) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(heatmapFromHistory(extraEntries))) out[k] = (out[k] || 0) + v;
  return out;
}

const activeDays = (heatmap) =>
  Object.keys(heatmap || {}).filter((k) => KEY_RE.test(k) && Number(heatmap[k]) > 0).sort();

/**
 * @returns {{ current: number, longest: number, activeToday: boolean, atRisk: boolean }}
 *   current: consecutive active days ending today, or ending yesterday while today is still open
 *   (a streak is not lost until a whole day passes without a quiz). atRisk = alive but not yet
 *   extended today.
 */
export function computeStreak(heatmap, now = new Date()) {
  const days = activeDays(heatmap);
  if (!days.length) return { current: 0, longest: 0, activeToday: false, atRisk: false };
  const set = new Set(days);
  const today = utcDayKey(now);
  const activeToday = set.has(today);

  let current = 0;
  let cursor = activeToday ? today : addDays(today, -1);
  while (set.has(cursor)) {
    current += 1;
    cursor = addDays(cursor, -1);
  }

  let longest = 0;
  let run = 0;
  let prev = null;
  for (const d of days) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = d;
  }
  return { current, longest, activeToday, atRisk: current > 0 && !activeToday };
}

export function weekStartKey(now = new Date(), startDay = WEEK_START_DAY) {
  const today = utcDayKey(now);
  const dow = new Date(keyToMs(today)).getUTCDay();
  return addDays(today, -((dow - startDay + 7) % 7));
}

/**
 * Quizzes done this week against the goal.
 * @returns {{ done: number, goal: number, pct: number, remaining: number, reached: boolean, weekStart: string, daysLeft: number }}
 */
export function weeklyProgress(heatmap, goal = DEFAULT_WEEKLY_GOAL, now = new Date()) {
  const g = isValidGoal(goal) ? goal : DEFAULT_WEEKLY_GOAL;
  const start = weekStartKey(now);
  let done = 0;
  for (let i = 0; i < 7; i += 1) done += Number((heatmap || {})[addDays(start, i)]) || 0;
  const today = utcDayKey(now);
  const daysLeft = 7 - Math.round((keyToMs(today) - keyToMs(start)) / DAY_MS) - 1;
  return {
    done,
    goal: g,
    pct: Math.min(100, Math.round((done / g) * 100)),
    remaining: Math.max(0, g - done),
    reached: done >= g,
    weekStart: start,
    daysLeft,
  };
}

export function progressSummary(heatmap, goal, now = new Date()) {
  return { streak: computeStreak(heatmap, now), week: weeklyProgress(heatmap, goal, now) };
}
