// public/src/shared/exam-countdown.js
// The home header's exam countdown. Developers set it in /control (site_settings row "exam_countdown");
// DEFAULT_COUNTDOWN is used until that row exists or when the database is unreachable.
export const COUNTDOWN_KEY = "exam_countdown";
export const DEFAULT_COUNTDOWN = { show: true, date: "2026-12-30" };

/** A valid { show, date } or null. `date` is a real calendar day, YYYY-MM-DD. */
export function cleanCountdown(value) {
  if (!value || typeof value.show !== "boolean" || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null;
  const d = new Date(`${value.date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value.date) return null;
  return { show: value.show, date: value.date };
}

export function daysUntil(date, now = new Date()) {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round((new Date(y, m - 1, d) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);
}

/** The line to show, or "" when it is switched off or the finals started three weeks ago. */
export function countdownText({ show, date }, now = new Date()) {
  const left = daysUntil(date, now);
  if (!show || left <= -21) return "";
  if (left < 0) return "الفاينال بدأ، بالتوفيق!";
  if (left === 0) return "الفاينال النهارده، بالتوفيق!";
  const count = left === 1 ? "يوم واحد" : left === 2 ? "يومين" : `${left} ${left <= 10 ? "أيام" : "يوم"}`;
  return `فاضل ${count} على الفاينال`;
}
