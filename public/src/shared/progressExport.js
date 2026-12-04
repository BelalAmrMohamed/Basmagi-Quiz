// =============================================================================
// public/src/shared/progressExport.js
// Export / import of a student's progress as one JSON file.
//
//   buildExport(...)      -> the object that is downloaded (format + version, profile fields
//                            WITHOUT pictures, attempts, bookmarks, badges)
//   parseProgressFile()   -> validates untrusted text; returns clean data or a readable Arabic error
//
// Import never writes anything itself: profileStore.importProgress() takes the CLEAN data and sends
// attempts through the same attempt queue as a quiz result, so the server's limits (points cap,
// per-exam / per-day limits, de-duplication by id) still apply to imported attempts.
// =============================================================================

import { isValidAttemptId, legacyAttemptId } from "./attemptQueue.js";
import { isValidGoal, DEFAULT_WEEKLY_GOAL } from "./streak.js";

export const EXPORT_FORMAT = "basmagi-progress";
export const EXPORT_VERSION = 1;
export const MAX_FILE_BYTES = 1.5 * 1024 * 1024;
export const MAX_ATTEMPTS_KEPT = 200; // what the server keeps and accepts per request
const MAX_ATTEMPTS_PARSED = 2000;
const MAX_BOOKMARKS = 200;
const OLDEST_DATE = Date.parse("2020-01-01T00:00:00Z");
const KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
const BOOKMARK_RE = /^[A-Za-z0-9_.:-]{1,120}_\d{1,4}$/;
const BADGE_RE = /^[A-Za-z0-9_-]{1,60}$/;
const SOCIAL_KEYS = ["linkedin", "github", "telegram", "whatsapp"];

/** Same ceiling the server applies (api/_attempts.js): points can never exceed this for a score. */
export const maxPointsFor = (score) => Math.round(score * 10 * 1.65) + 50;

export function exportFileName(now = new Date()) {
  return `basmagi-progress-${now.toISOString().slice(0, 10)}.json`;
}

const isDataUrl = (v) => typeof v === "string" && /^data:/i.test(v.trim());

/** No picture, no base64: only text fields a person typed and plain numbers. */
export function buildExport({ profile = {}, attempts = [], bookmarks = [], badges = [], now = new Date() } = {}) {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    profile: {
      displayName: profile.displayName || "",
      bio: profile.bio || "",
      socialLinks: Object.fromEntries(Object.entries(profile.socialLinks || {}).filter(([k, v]) => SOCIAL_KEYS.includes(k) && typeof v === "string" && !isDataUrl(v))),
      weeklyGoal: isValidGoal(profile.weeklyGoal) ? profile.weeklyGoal : DEFAULT_WEEKLY_GOAL,
    },
    attempts: attempts
      .filter((a) => a && a.examId)
      .map((a) => ({
        id: isValidAttemptId(a.id) ? a.id : legacyAttemptId(a),
        examId: String(a.examId),
        title: a.title ? String(a.title).slice(0, 200) : null,
        score: a.score,
        total: a.total,
        pointsEarned: a.pointsEarned,
        date: a.date,
        timeElapsed: a.timeElapsed ?? 0,
        mode: a.mode || "exam",
      })),
    bookmarks: [...new Set(bookmarks)].filter((b) => BOOKMARK_RE.test(String(b))).slice(0, MAX_BOOKMARKS),
    badges: [...new Set(badges)].filter((b) => BADGE_RE.test(String(b))),
  };
}

function hasDataUrl(node, depth = 0) {
  if (depth > 6) return true; // absurdly nested: treat as hostile
  if (typeof node === "string") return isDataUrl(node);
  if (Array.isArray(node)) return node.some((n) => hasDataUrl(n, depth + 1));
  if (node && typeof node === "object") return Object.values(node).some((n) => hasDataUrl(n, depth + 1));
  return false;
}

function cleanAttempt(a, now, stats) {
  if (!a || typeof a !== "object") return null;
  const examId = String(a.examId ?? "");
  const score = a.score;
  const total = a.total;
  const t = Date.parse(a.date);
  if (!KEY_RE.test(examId) || !Number.isInteger(score) || !Number.isInteger(total)) return null;
  if (total < 1 || total > 10000 || score < 0 || score > total) return null;
  if (Number.isNaN(t) || t < OLDEST_DATE || t > now + 86400000) return null;
  let pts = Number.isInteger(a.pointsEarned) ? a.pointsEarned : 0;
  if (pts < 0) pts = 0;
  const ceiling = maxPointsFor(score);
  if (pts > ceiling) { pts = ceiling; stats.adjusted += 1; }
  const timeElapsed = Number.isInteger(a.timeElapsed) && a.timeElapsed >= 0 && a.timeElapsed <= 86400 ? a.timeElapsed : 0;
  const mode = typeof a.mode === "string" && /^[A-Za-z0-9_-]{1,20}$/.test(a.mode) ? a.mode : "exam";
  const base = { examId, title: typeof a.title === "string" ? a.title.slice(0, 200) : null, score, total, pointsEarned: pts, date: new Date(t).toISOString(), timeElapsed, mode };
  return { id: isValidAttemptId(a.id) ? a.id : legacyAttemptId(base), ...base };
}

function cleanProfile(p) {
  const out = {};
  if (!p || typeof p !== "object") return out;
  if (typeof p.displayName === "string" && p.displayName.trim() && p.displayName.trim().length <= 60) out.displayName = p.displayName.trim();
  if (typeof p.bio === "string" && p.bio.trim() && p.bio.trim().length <= 300) out.bio = p.bio.trim();
  if (isValidGoal(p.weeklyGoal)) out.weeklyGoal = p.weeklyGoal;
  if (p.socialLinks && typeof p.socialLinks === "object" && !Array.isArray(p.socialLinks)) {
    const links = {};
    for (const k of SOCIAL_KEYS) {
      const v = typeof p.socialLinks[k] === "string" ? p.socialLinks[k].trim().slice(0, 200) : "";
      if (v && !/^(javascript|data|vbscript):/i.test(v)) links[k] = v;
    }
    if (Object.keys(links).length) out.socialLinks = links;
  }
  return out;
}

/**
 * @param {string} text the file's content
 * @returns {{ ok: true, data: {profile:object, attempts:object[], bookmarks:string[], badges:string[]}, stats: {inFile:number, kept:number, skipped:number, adjusted:number} }
 *          | { ok: false, error: string }}
 */
export function parseProgressFile(text, now = Date.now()) {
  if (typeof text !== "string" || !text.trim()) return { ok: false, error: "الملف فارغ" };
  if (text.length > MAX_FILE_BYTES) return { ok: false, error: "الملف كبير جداً (الحد الأقصى 1.5 ميجابايت)" };
  let raw;
  try { raw = JSON.parse(text); } catch (_) { return { ok: false, error: "الملف ليس بصيغة JSON صحيحة" }; }
  if (!raw || typeof raw !== "object" || raw.format !== EXPORT_FORMAT) return { ok: false, error: "هذا ليس ملف تقدّم من منصة بصمجي" };
  if (!Number.isInteger(raw.version) || raw.version < 1) return { ok: false, error: "إصدار الملف غير معروف" };
  if (raw.version > EXPORT_VERSION) return { ok: false, error: "هذا الملف من إصدار أحدث، حدّث الصفحة وحاول مرة أخرى" };
  if (hasDataUrl(raw)) return { ok: false, error: "الملف يحتوي على صور مضمّنة وهذا غير مسموح" };
  if (!Array.isArray(raw.attempts)) return { ok: false, error: "الملف لا يحتوي على قائمة نتائج" };

  const stats = { inFile: raw.attempts.length, kept: 0, skipped: 0, adjusted: 0 };
  const seen = new Set();
  const attempts = [];
  for (const a of raw.attempts.slice(0, MAX_ATTEMPTS_PARSED)) {
    const clean = cleanAttempt(a, now, stats);
    if (!clean || seen.has(clean.id)) { stats.skipped += 1; continue; }
    seen.add(clean.id);
    attempts.push(clean);
  }
  stats.skipped += Math.max(0, raw.attempts.length - MAX_ATTEMPTS_PARSED);
  attempts.sort((x, y) => Date.parse(y.date) - Date.parse(x.date));
  const kept = attempts.slice(0, MAX_ATTEMPTS_KEPT);
  stats.skipped += attempts.length - kept.length;
  stats.kept = kept.length;

  const bookmarks = (Array.isArray(raw.bookmarks) ? raw.bookmarks : []).filter((b) => typeof b === "string" && BOOKMARK_RE.test(b)).slice(0, MAX_BOOKMARKS);
  const badges = (Array.isArray(raw.badges) ? raw.badges : []).filter((b) => typeof b === "string" && BADGE_RE.test(b)).slice(0, 100);
  if (!kept.length && !bookmarks.length && !Object.keys(cleanProfile(raw.profile)).length) {
    return { ok: false, error: "لا توجد بيانات صالحة للاستيراد في هذا الملف" };
  }
  return { ok: true, data: { profile: cleanProfile(raw.profile), attempts: kept, bookmarks: [...new Set(bookmarks)], badges: [...new Set(badges)] }, stats };
}

/** Browser: downloads `obj` as a JSON file. */
export function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
