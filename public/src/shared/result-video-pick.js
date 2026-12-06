// =============================================================================
// public/src/shared/result-video-pick.js
// Pure logic for the result-page videos (no DOM, no network): themes, user preferences,
// and which video an attempt gets. Shared by the result page, the settings page and
// the /control panel; unit-tested in tests/result-video-pick.test.js.
// =============================================================================

export const RESULT_VIDEO_BUCKET = "result-videos";

/** Display order. `min`/`max` are the default score range prefilled when a developer uploads a video of that theme. */
export const RESULT_VIDEO_THEMES = [
  { id: "meme_positive", label: "ميمز تشجيع إيجابية", min: 70, max: 100 },
  { id: "quran", label: "قرآن", min: 70, max: 89 },
  { id: "dawah", label: "دعوية إسلامية", min: 50, max: 69 },
  { id: "meme_negative", label: "ميمز تشجيع سلبية", min: 0, max: 49 },
];
export const themeLabel = (id) => RESULT_VIDEO_THEMES.find((t) => t.id === id)?.label || id;

/** The score bands the /control panel reports coverage for. */
export const COVERAGE_BANDS = [
  { min: 0, max: 49 },
  { min: 50, max: 69 },
  { min: 70, max: 89 },
  { min: 90, max: 100 },
];

export const PREFS_KEY = "result_video_prefs";

export const defaultPrefs = () => ({
  enabled: true,
  themes: Object.fromEntries(RESULT_VIDEO_THEMES.map((t) => [t.id, true])),
});

/** Anything unknown or malformed falls back to "on": the default is everything enabled. */
export function normalizePrefs(raw) {
  const out = defaultPrefs();
  if (!raw || typeof raw !== "object") return out;
  if (raw.enabled === false) out.enabled = false;
  if (raw.themes && typeof raw.themes === "object") {
    for (const t of RESULT_VIDEO_THEMES) if (raw.themes[t.id] === false) out.themes[t.id] = false;
  }
  return out;
}

export function readPrefs(storage = globalThis.localStorage) {
  try {
    return normalizePrefs(JSON.parse(storage.getItem(PREFS_KEY)));
  } catch {
    return defaultPrefs();
  }
}

export function writePrefs(prefs, storage = globalThis.localStorage) {
  try {
    storage.setItem(PREFS_KEY, JSON.stringify(normalizePrefs(prefs)));
    return true;
  } catch {
    return false;
  }
}

/** FNV-1a, 32 bit: a small stable hash so the same attempt always maps to the same video. */
export function hashSeed(input) {
  let h = 0x811c9dc5;
  const s = String(input);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Identifies one quiz attempt from the stored result, so a page refresh keeps the same video. */
export function attemptSeed(result) {
  const r = result || {};
  return [r.examId, r.quizDbId, r.mode ?? r.quizMode, r.timeElapsed, r.score, r.total, JSON.stringify(r.userAnswers ?? null)].join("|");
}

/**
 * Picks the video for an attempt, or null.
 * @param {{id:string, theme:string, min_pct:number, max_pct:number}[]} videos enabled videos
 * @param {number} pct final score, 0-100
 * @param {ReturnType<typeof defaultPrefs>} prefs the viewer's preferences
 * @param {string|number} seed per-attempt seed (see attemptSeed)
 */
export function pickResultVideo(videos, pct, prefs, seed) {
  const p = normalizePrefs(prefs);
  if (!p.enabled || !Array.isArray(videos)) return null;
  const score = Math.min(100, Math.max(0, Math.round(Number(pct))));
  if (!Number.isFinite(score)) return null;
  const pool = videos
    .filter((v) => v && p.themes[v.theme] !== false && v.min_pct <= score && score <= v.max_pct)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // stable order, so the seed alone decides
  if (!pool.length) return null;
  return pool[hashSeed(seed) % pool.length];
}

/** For /control: how many enabled videos can appear in each score band (a band with 0 shows nothing). */
export function bandCoverage(videos, bands = COVERAGE_BANDS) {
  return bands.map((b) => ({
    ...b,
    count: (videos || []).filter((v) => v.enabled !== false && v.min_pct <= b.max && v.max_pct >= b.min).length,
  }));
}
