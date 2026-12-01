// Relative and exact times in Arabic for the admin pages ("قبل ٣ ساعات", tooltip with the full date).
// Pure functions: no DOM access, safe to import from tests.

const UNITS = [
  { ms: 365 * 86400000, one: "سنة", two: "سنتين", few: "سنوات", many: "سنة" },
  { ms: 30 * 86400000, one: "شهر", two: "شهرين", few: "أشهر", many: "شهرًا" },
  { ms: 86400000, one: "يوم", two: "يومين", few: "أيام", many: "يومًا" },
  { ms: 3600000, one: "ساعة", two: "ساعتين", few: "ساعات", many: "ساعة" },
  { ms: 60000, one: "دقيقة", two: "دقيقتين", few: "دقائق", many: "دقيقة" },
];

const digits = (n) => Number(n).toLocaleString("ar-EG");

/** "الآن", "قبل دقيقة", "قبل دقيقتين", "قبل ٣ ساعات", "قبل ١١ يومًا" ... ; "" for an invalid date. */
export function relativeTimeAr(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const diff = Math.max(0, now - t);
  if (diff < 45000) return "الآن";
  for (const u of UNITS) {
    const n = Math.floor(diff / u.ms);
    if (n < 1) continue;
    if (n === 1) return `قبل ${u.one}`;
    if (n === 2) return `قبل ${u.two}`;
    return `قبل ${digits(n)} ${n <= 10 ? u.few : u.many}`;
  }
  return "قبل دقيقة";
}

/** Full local date and time for a tooltip. */
export function exactTimeAr(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("ar-EG", { dateStyle: "medium", timeStyle: "short" });
}
