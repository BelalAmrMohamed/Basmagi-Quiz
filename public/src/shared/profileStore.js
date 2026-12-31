// =============================================================================
// public/src/shared/profileStore.js
// ONE place that knows who the user is, what their profile says and what their
// points are. The sidebar, the profile page and the result page all read from it,
// so they can no longer disagree.
//
//   mode "local"    nobody is signed in. localStorage OWNS the data (name, picture,
//                   banner, points). Nothing here ever forces a sign-in.
//   mode "student"  a signed-in student. The SERVER is the source of truth; the
//                   browser (localStorage) is only a cache for instant first paint
//                   and offline use. Edits are optimistic, sync status is visible.
//   mode "admin"    an admin / developer. Same rules as "student", different endpoints.
//
//   getProfile() / getTotals() / getHistory()   read
//   subscribe(fn)                               change notifications
//   update(patch)                               optimistic edit (+ expectedUpdatedAt, 409 handling)
//   setPicture(kind, source) / removePicture(kind)
//   init() / refresh()                          load (cache first, then the server)
//   signInStudent(session) / signOutStudent()
//
// Totals: signed in, points = the server's total + attempts still waiting in the
// queue. Once the queue is empty that is exactly the number /@handle and the
// leaderboard show, because they come from the same server row.
// =============================================================================

import { attemptQueue, legacyAttemptId, toAttemptPayload, OWNER_KEY } from "./attemptQueue.js";
import { MEDIA_LIMITS, compressImage, dataUrlToBlob, loadImageFromBlob } from "./imageCompress.js";
import { studentRequest, getStudentSession, hasStoredSupabaseSession, hasStudentHint } from "./studentAuth.js";
import { DEFAULT_WEEKLY_GOAL, isValidGoal, heatmapFromHistory, mergeHeatmap, progressSummary } from "./streak.js";
import { buildExport } from "./progressExport.js";
import { FOLLOWS_CACHE_KEY, installCourseFollowSync } from "./follows.js";

export const CACHE_KEY = "bq_profile_cache_v1";
const GAME_KEY = "quiz_user_profile";
const NAME_KEY = "username";
const AVATAR_KEY = "quiz_user_avatar";
const BANNER_KEY = "quiz_user_thumbnail";
const LEGACY_IMAGE_KEY = "user_avatar_image";
const MAX_HISTORY = 200;
const MAX_BOOKMARKS = 200;

// Same formula as gameEngine.calculateLevel and the server: floor(sqrt(points / 100)).
export const levelFor = (points) => Math.floor(Math.sqrt(Math.max(0, Number(points) || 0) / 100));

const isDataUrl = (v) => typeof v === "string" && v.startsWith("data:");
const clone = (o) => JSON.parse(JSON.stringify(o));
const EDITABLE = ["displayName", "bio", "socialLinks", "isPrivate", "bookmarks", "handle", "weeklyGoal"];

const emptyIdentity = () => ({
  handle: null,
  displayName: "",
  bio: "",
  avatarUrl: null,
  bannerUrl: null,
  socialLinks: {},
  isPrivate: false,
  weeklyGoal: DEFAULT_WEEKLY_GOAL,
  updatedAt: null,
});

// ── Default (browser) dependencies, resolved lazily so tests never import the DOM modules ──
async function defaultAdmin() {
  const m = await import("./adminAuth.js");
  const info = m.getAdminRoleInfo();
  const token = m.getToken();
  return info?.email && token ? { email: String(info.email).toLowerCase(), token, handle: info.handle || null } : null;
}

async function defaultParkForeignState() {
  // A signed-out admin can still "own" the live local keys (adminAccounts keeps the owner on
  // purpose). Hand them back before a student signs in, so the student cannot claim them.
  const { readRegistry, releaseLiveState } = await import("./adminAccounts.js");
  const owner = readRegistry().stateOwner;
  if (owner) releaseLiveState(owner);
}

async function defaultAfterIdentityChange() {
  try {
    const m = await import("./profileSync.js");
    m.cacheActiveAccountIdentity();
  } catch (_) { /* switcher cache is cosmetic */ }
}

/**
 * Factory. The app uses the `profileStore` singleton below; tests inject fakes.
 */
export function createProfileStore(overrides = {}) {
  const deps = {
    storage: globalThis.localStorage,
    now: () => Date.now(),
    queue: attemptQueue,
    studentRequest,
    adminFetch: (path, init) => globalThis.fetch(path, init),
    getAdmin: defaultAdmin,
    getStudentSession,
    hasStoredSession: hasStoredSupabaseSession,
    hasStudentHint,
    signOutSupabase: async () => {
      const { ensureSharedSupabaseClient } = await import("./supabaseClientRegistry.js");
      const client = await ensureSharedSupabaseClient();
      try { await client?.auth.signOut({ scope: "local" }); } catch (_) { /* already gone */ }
      try {
        Object.keys(localStorage).filter((k) => k.startsWith("sb-") && k.endsWith("-auth-token")).forEach((k) => localStorage.removeItem(k));
      } catch (_) { /* storage blocked */ }
    },
    parkForeignState: defaultParkForeignState,
    afterIdentityChange: defaultAfterIdentityChange,
    compress: compressImage,
    loadImage: loadImageFromBlob,
    fetchBlob: async (url) => (await globalThis.fetch(url)).blob(),
    emitWindowEvent: (name) => {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent(name));
      }
    },
    perUserKeys: [NAME_KEY, GAME_KEY, AVATAR_KEY, BANNER_KEY, LEGACY_IMAGE_KEY, FOLLOWS_CACHE_KEY],
    ...overrides,
  };
  const { storage } = deps;

  // ── state ─────────────────────────────────────────────────────────────────
  let mode = "local";
  let ownerKey = null;
  let identity = emptyIdentity();
  let serverIdentity = null; // last identity the server confirmed (revert target)
  let server = null; // { totalPoints, totalQuizzes, totalBadges, currentLevel, badgeIds, heatmap }
  let sync = { status: "saved", message: null, retryable: false, needsSignIn: false };
  let storageFull = false;
  let conflict = null; // { mine, theirs }
  let pendingPatch = null; // edits not confirmed by the server yet
  let pendingBase = null; // updatedAt those edits were made against
  let previews = { avatar: null, banner: null }; // in-memory object URLs while an upload runs, never persisted
  let hydrated = false;
  // Ids the server has just confirmed but the queue has not removed yet (the gap is a few
  // microtasks). Without this, that window counts them twice: server total + still-queued.
  const settled = new Set();
  let initPromise = null;
  let writeChain = Promise.resolve();
  let wired = false;
  const listeners = new Set();

  // ── storage helpers ───────────────────────────────────────────────────────
  const getItem = (k) => { try { return storage.getItem(k); } catch (_) { return null; } };
  const setItem = (k, v) => {
    try {
      storage.setItem(k, v);
      return true;
    } catch (_) {
      // Quota exceeded or storage blocked. Nothing throws out of the store; the flag lets the UI
      // say so, and signed-in data is safe on the server anyway.
      storageFull = true;
      return false;
    }
  };
  const removeItem = (k) => { try { storage.removeItem(k); } catch (_) { /* ignore */ } };

  function readGame() {
    try { return JSON.parse(getItem(GAME_KEY) || "{}") || {}; } catch (_) { return {}; }
  }
  function patchGame(fn) {
    const g = readGame();
    fn(g);
    if (!setItem(GAME_KEY, JSON.stringify(g)) && mode !== "local" && Array.isArray(g.history)) {
      // Signed in: the server keeps the history, so shrink the local mirror (pending entries stay).
      g.history = g.history.filter((h, i) => h.pending || i < 50);
      setItem(GAME_KEY, JSON.stringify(g));
    }
    return g;
  }

  function readCache() {
    try {
      const c = JSON.parse(getItem(CACHE_KEY) || "null");
      return c && c.v === 1 && c.owner === ownerKey ? c : null;
    } catch (_) { return null; }
  }
  function writeCache() {
    if (mode === "local") return;
    setItem(CACHE_KEY, JSON.stringify({ v: 1, owner: ownerKey, identity, serverIdentity, server, pendingPatch, pendingBase }));
  }

  /** Keeps the legacy keys (read by the inline pre-paint scripts and other modules) in step. Never a data: URL when signed in. */
  function mirrorLegacyKeys() {
    if (mode === "local") return;
    if (identity.displayName) setItem(NAME_KEY, identity.displayName); else removeItem(NAME_KEY);
    for (const [key, url] of [[AVATAR_KEY, identity.avatarUrl], [BANNER_KEY, identity.bannerUrl]]) {
      if (url && !isDataUrl(url)) setItem(key, url); else removeItem(key);
    }
    removeItem(LEGACY_IMAGE_KEY);
  }

  function setOwner(key) {
    ownerKey = key;
    if (key) setItem(OWNER_KEY, key); else removeItem(OWNER_KEY);
  }

  /** Attempts waiting for the server: the queue's items minus the ones just confirmed. */
  function pendingView() {
    const list = deps.queue.getPending();
    const ids = new Set(list.map((p) => p.id));
    for (const id of settled) if (!ids.has(id)) settled.delete(id);
    const live = list.filter((p) => !settled.has(p.id));
    return { count: live.length, points: live.reduce((s, p) => s + (Number(p.pointsEarned) || 0), 0) };
  }

  // ── notifications ─────────────────────────────────────────────────────────
  function notify() {
    const snap = getProfile();
    listeners.forEach((fn) => { try { fn(snap); } catch (_) { /* a bad listener must not break the store */ } });
  }
  function setSync(status, message = null, retryable = false, needsSignIn = false) {
    sync = { status, message, retryable, needsSignIn };
    notify();
  }

  // ── reading ───────────────────────────────────────────────────────────────
  function localIdentity() {
    const g = readGame();
    return {
      ...emptyIdentity(),
      displayName: getItem(NAME_KEY) || "",
      bio: typeof g.bio === "string" ? g.bio : "",
      avatarUrl: getItem(AVATAR_KEY) || null,
      bannerUrl: getItem(BANNER_KEY) || null,
      weeklyGoal: isValidGoal(g.weeklyGoal) ? g.weeklyGoal : DEFAULT_WEEKLY_GOAL,
    };
  }

  function getProfile() {
    const id = mode === "local" ? localIdentity() : identity;
    return {
      mode,
      signedIn: mode !== "local",
      ownerKey,
      ...id,
      avatarUrl: previews.avatar || id.avatarUrl,
      bannerUrl: previews.banner || id.bannerUrl,
      sync: {
        ...sync,
        pendingAttempts: mode === "local" ? 0 : pendingView().count,
        storageFull: storageFull || deps.queue.status().persistFailed,
      },
      conflict,
      hydrated,
    };
  }

  function getTotals() {
    const g = readGame();
    const history = Array.isArray(g.history) ? g.history : [];
    if (mode === "local" || !server) {
      const points = history.length ? history.reduce((s, h) => s + (Number(h.pointsEarned) || 0), 0) : Number(g.totalPoints) || 0;
      return {
        totalPoints: points,
        totalQuizzes: history.length,
        totalBadges: Array.isArray(g.badges) ? g.badges.length : 0,
        currentLevel: levelFor(points),
        pendingPoints: 0,
        source: "local",
      };
    }
    const q = pendingView();
    const points = server.totalPoints + q.points;
    return {
      totalPoints: points,
      totalQuizzes: server.totalQuizzes + q.count,
      totalBadges: Math.max(server.totalBadges, Array.isArray(g.badges) ? g.badges.length : 0),
      currentLevel: levelFor(points),
      pendingPoints: q.points,
      source: "server",
    };
  }

  /** Activity map { "YYYY-MM-DD": count } from the server (signed in) or null. */
  function getHeatmap() {
    return mode !== "local" && server ? { ...(server.heatmap || {}) } : null;
  }

  const getHistory = () => (Array.isArray(readGame().history) ? readGame().history : []);
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  // ── mode detection ────────────────────────────────────────────────────────
  async function resolveMode() {
    const admin = await deps.getAdmin();
    if (admin) return { mode: "admin", key: `admin:${admin.email}`, admin };
    // A student is only ever recognised by the owner key written at student sign-in. A stored
    // Supabase session WITHOUT it can be an admin whose JWT has not been re-derived yet
    // (adminBadgeSync does that); it must not be mistaken for a student.
    if (deps.hasStudentHint()) {
      const session = await deps.getStudentSession();
      if (session) return { mode: "student", key: `student:${session.user.id}`, session };
      // Stored but unreadable right now (offline, slow): keep working from the cache.
      if (deps.hasStoredSession()) return { mode: "student", key: getItem(OWNER_KEY), session: null };
      // The session itself is gone (expired / revoked) but attempts are still waiting to be sent:
      // keep this account's cache and queue, and ask for a new sign-in instead of dropping them.
      const owner = getItem(OWNER_KEY);
      if (owner && deps.queue.pendingCountFor(owner) > 0) return { mode: "student", key: owner, session: null, expired: true };
    }
    return { mode: "local", key: null };
  }

  async function studentToken() {
    const s = await deps.getStudentSession();
    return s?.accessToken || null;
  }

  async function adminCall(body, method = "POST", query = "") {
    const admin = await deps.getAdmin();
    if (!admin) return { ok: false, status: 401, data: null };
    try {
      const res = await deps.adminFetch(`/api/admin-stats${query}`, {
        method,
        headers: { Authorization: `Bearer ${admin.token}`, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
        body: method === "POST" ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
      let data = null;
      try { data = await res.json(); } catch (_) { /* empty */ }
      return { ok: res.ok, status: res.status, data };
    } catch (_) {
      return { ok: false, status: 0, data: null, networkError: true };
    }
  }

  async function call(action, body) {
    if (mode === "student") {
      const token = await studentToken();
      if (!token) return { ok: false, status: 401, data: null };
      return deps.studentRequest(action, { method: body === undefined ? "GET" : "POST", body, token });
    }
    return { ok: false, status: 0, data: null };
  }

  // ── applying server data ──────────────────────────────────────────────────
  function identityFromStudent(p) {
    return {
      handle: p.handle || null,
      displayName: p.displayName || "",
      bio: p.bio || "",
      avatarUrl: p.avatarUrl || null,
      bannerUrl: p.bannerUrl || null,
      socialLinks: p.socialLinks || {},
      isPrivate: !!p.isPrivate,
      weeklyGoal: isValidGoal(p.weeklyGoal) ? p.weeklyGoal : DEFAULT_WEEKLY_GOAL,
      updatedAt: p.profileUpdatedAt || null,
    };
  }

  function identityFromAdmin(d) {
    return {
      handle: d.handle || null,
      displayName: d.displayName || "",
      bio: d.bio || "",
      avatarUrl: d.avatarUrl || null,
      bannerUrl: d.thumbnailUrl || null,
      socialLinks: d.socialLinks || {},
      isPrivate: false,
      weeklyGoal: isValidGoal(d.weeklyGoal) ? d.weeklyGoal : DEFAULT_WEEKLY_GOAL,
      updatedAt: null,
    };
  }

  function applyTotals(t) {
    if (!t) return;
    server = {
      totalPoints: Number(t.totalPoints) || 0,
      totalQuizzes: Number(t.totalQuizzes) || 0,
      totalBadges: Number(t.totalBadges) || 0,
      currentLevel: Number(t.currentLevel) || 0,
      badgeIds: Array.isArray(t.badgeIds) ? t.badgeIds : server?.badgeIds || [],
      heatmap: t.activityHeatmap || t.heatmap || server?.heatmap || {},
    };
    patchGame((g) => {
      g.server = { totalPoints: server.totalPoints, totalQuizzes: server.totalQuizzes, totalBadges: server.totalBadges };
      g.totalPoints = server.totalPoints + pendingView().points;
    });
  }

  /** Replaces identity with the server copy, then re-applies edits the server has not seen yet. */
  function applyIdentity(next) {
    serverIdentity = clone(next);
    identity = clone(next);
    if (pendingPatch) identity = { ...identity, ...pendingPatch };
    patchGame((g) => { g.bio = identity.bio || ""; });
    mirrorLegacyKeys();
    writeCache();
  }

  /** Our own writes (upload, remove, attempts) move the server stamp; edits made against the old one must follow it. */
  function advanceStamp(next) {
    if (!next || next === identity.updatedAt) return;
    if (pendingPatch && pendingBase === identity.updatedAt) pendingBase = next;
    identity.updatedAt = next;
    if (serverIdentity) serverIdentity.updatedAt = next;
  }

  /** Rebuilds the local history mirror from the server's list + attempts still in the queue. */
  function applyAttempts(list, { badgeIds } = {}) {
    const pending = deps.queue.getPending();
    const pendingIds = new Set(pending.map((p) => p.id));
    const fromServer = (list || []).filter((a) => !pendingIds.has(a.id)).map((a) => ({
      id: a.id, examId: a.examId, title: a.title || null, date: a.date, score: a.score, total: a.total,
      percentage: a.percentage ?? (a.total ? Math.round((a.score / a.total) * 100) : 0),
      pointsEarned: a.pointsEarned, timeElapsed: a.timeElapsed, mode: a.mode || "exam",
    }));
    const local = pending.map((p) => ({
      id: p.id, examId: p.examId, title: p.title, date: p.date, score: p.score, total: p.total,
      percentage: p.total ? Math.round((p.score / p.total) * 100) : 0,
      pointsEarned: p.pointsEarned, timeElapsed: p.timeElapsed, mode: p.mode || "exam", pending: true,
    }));
    patchGame((g) => {
      g.history = [...local, ...fromServer].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, MAX_HISTORY);
      if (Array.isArray(badgeIds)) g.badges = [...new Set([...(badgeIds || []), ...(g.badges || []).filter((b) => !badgeIds.includes(b))])];
    });
  }

  function bookmarksOf(p) {
    return Array.isArray(p?.bookmarks) ? p.bookmarks : null;
  }
  function applyBookmarks(keys) {
    if (!Array.isArray(keys)) return;
    patchGame((g) => {
      const next = {};
      keys.forEach((k) => { next[k] = (g.bookmarks && g.bookmarks[k]) || { note: "", timestamp: deps.now() }; });
      g.bookmarks = next;
    });
  }

  // ── hydration ─────────────────────────────────────────────────────────────
  async function hydrateStudent() {
    const me = await call("student-me");
    if (!me.ok) {
      if (me.status === 401) setSync("failed", EXPIRED_MSG, false, true);
      else setSync("failed", "تعذّر الاتصال بالخادم", true);
      return false;
    }
    const p = me.data.profile;
    applyIdentity(identityFromStudent(p));
    applyTotals({ ...p, badgeIds: p.badgeIds });
    applyAttempts(me.data.attempts, { badgeIds: p.badgeIds });
    // Bookmarks toggled on the quiz page (no store there) are newer than the server copy: they win once.
    if (readGame().bookmarksDirty) {
      const keys = Object.keys(readGame().bookmarks || {}).slice(0, MAX_BOOKMARKS);
      patchGame((g) => { delete g.bookmarksDirty; });
      hydrated = true;
      update({ bookmarks: keys });
    } else {
      applyBookmarks(bookmarksOf(p));
    }
    hydrated = true;
    writeCache();
    return true;
  }

  async function hydrateAdmin() {
    const [stats, list] = await Promise.all([adminCall(undefined, "GET", "?me=true"), adminCall({ action: "attempts-list" })]);
    if (!stats.ok) { setSync("failed", "تعذّر الاتصال بالخادم", true); return false; }
    applyIdentity(identityFromAdmin(stats.data));
    applyTotals(stats.data);
    if (list.ok) applyAttempts(list.data.attempts, { badgeIds: stats.data.badgeIds });
    hydrated = true;
    writeCache();
    return true;
  }

  // ── attempt sending (installed on the queue) ──────────────────────────────
  function markSynced(ids) {
    const done = new Set(ids);
    patchGame((g) => {
      (g.history || []).forEach((h) => { if (h && done.has(h.id)) delete h.pending; });
    });
  }

  async function sendAttempts(attempts) {
    const g = readGame();
    const badgeIds = Array.isArray(g.badges) ? g.badges : [];
    let res;
    if (mode === "student") {
      const token = await studentToken();
      if (!token) return { ok: false, status: 401 };
      res = await deps.studentRequest("student-attempts", { method: "POST", token, body: { attempts, badgeIds }, keepalive: false });
      if (res.ok && res.data?.profile) {
        applyTotals(res.data.profile);
        advanceStamp(res.data.profile.profileUpdatedAt);
      }
    } else if (mode === "admin") {
      res = await adminCall({ action: "attempts", attempts, badgeIds });
      // The admin endpoint returns totals only (no heatmap): add the days just sent so the streak is not one attempt behind.
      if (res.ok && res.data?.totals) applyTotals({ ...res.data.totals, activityHeatmap: mergeHeatmap(server?.heatmap, attempts) });
    } else {
      return { ok: false, status: 401 };
    }
    if (res.ok) {
      attempts.forEach((a) => settled.add(a.id));
      markSynced(attempts.map((a) => a.id));
      // The totals above were written while these attempts still counted as pending: rewrite the mirror.
      patchGame((g) => { if (server) g.totalPoints = server.totalPoints + pendingView().points; });
      writeCache();
      notify();
    }
    return res;
  }

  const EXPIRED_MSG = "انتهت الجلسة، سجّل الدخول مرة أخرى لإكمال حفظ نتائجك";

  async function flush(options) {
    const r = await deps.queue.flush(options);
    if (mode !== "local") {
      if (r.status === "auth") {
        // Expired / unusable session: NOTHING is dropped (the queue keeps every attempt, tagged
        // with this account); the student is asked to sign in again.
        setSync("failed", EXPIRED_MSG, false, true);
      } else if ((r.sent || !deps.queue.status().pending) && sync.needsSignIn) {
        setSync("saved");
      } else if (r.sent) {
        notify();
      }
    }
    return r;
  }

  // ── profile edits ─────────────────────────────────────────────────────────
  const mergePatch = (a, b) => ({ ...(a || {}), ...(b || {}) });

  function runWrite(fn) {
    writeChain = writeChain.then(fn, fn);
    return writeChain;
  }

  /**
   * Optimistic edit. Local mode writes straight to localStorage. Signed in: the UI changes now,
   * the server write follows (serialised, with expectedUpdatedAt), and `sync` reports the outcome.
   * @param {{displayName?:string,bio?:string,socialLinks?:object,isPrivate?:boolean,bookmarks?:string[],handle?:string}} patch
   */
  function update(patch) {
    const clean = {};
    for (const k of EDITABLE) if (k in (patch || {})) clean[k] = patch[k];
    if (!Object.keys(clean).length) return Promise.resolve({ ok: true });
    if ("weeklyGoal" in clean && !isValidGoal(clean.weeklyGoal)) {
      return Promise.resolve({ ok: false, error: "الهدف الأسبوعي يجب أن يكون بين 1 و 50" });
    }

    if (mode === "local") {
      if ("weeklyGoal" in clean) patchGame((g) => { g.weeklyGoal = clean.weeklyGoal; });
      if ("displayName" in clean) {
        const n = String(clean.displayName || "").trim();
        if (n) setItem(NAME_KEY, n); else removeItem(NAME_KEY);
      }
      if ("bio" in clean) patchGame((g) => { g.bio = String(clean.bio || "").trim(); });
      notify();
      return Promise.resolve({ ok: true });
    }

    if (!pendingPatch) pendingBase = identity.updatedAt;
    pendingPatch = mergePatch(pendingPatch, clean);
    const { bookmarks, ...visible } = clean;
    identity = { ...identity, ...visible };
    if ("bookmarks" in clean) applyBookmarks(clean.bookmarks);
    mirrorLegacyKeys();
    patchGame((g) => { g.bio = identity.bio || ""; });
    writeCache();
    setSync("syncing");
    return runWrite(sendPending);
  }

  async function sendPending() {
    if (!pendingPatch || conflict) return { ok: true };
    const patch = pendingPatch;
    const base = pendingBase;
    pendingPatch = null;
    pendingBase = identity.updatedAt;
    setSync("syncing");

    let res;
    if (mode === "student") {
      res = await call("student-update", { ...patch, expectedUpdatedAt: base || undefined });
    } else {
      const body = {};
      if ("displayName" in patch) body.displayName = patch.displayName || null;
      if ("bio" in patch) body.bio = patch.bio || null;
      if ("socialLinks" in patch) body.socialLinks = patch.socialLinks;
      if ("handle" in patch) body.handle = patch.handle;
      if ("weeklyGoal" in patch) body.weeklyGoal = patch.weeklyGoal;
      res = await adminCall(body);
    }

    if (res.ok) {
      if (mode === "student" && res.data?.profile) {
        applyIdentity(identityFromStudent(res.data.profile));
        applyBookmarks(bookmarksOf(res.data.profile));
      } else if (mode === "admin") {
        serverIdentity = { ...(serverIdentity || identity), ...clone(patch) };
        if (res.data?.handle) identity.handle = res.data.handle;
        deps.afterIdentityChange();
      }
      writeCache();
      if (pendingPatch) {
        pendingBase = identity.updatedAt; // edits made meanwhile now sit on top of what the server just confirmed
        return sendPending();
      }
      setSync("saved");
      return { ok: true };
    }

    // 409 with `current` = somebody else (another device) edited the profile since this edit began.
    if (res.status === 409 && res.data?.current) {
      conflict = { mine: mergePatch(patch, pendingPatch), theirs: res.data.current };
      pendingPatch = null;
      writeCache();
      setSync("conflict", res.data.error || "تم تعديل الملف من جهاز آخر");
      return { ok: false, conflict: true };
    }

    const permanent = res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429;
    if (permanent) {
      // Rejected for good (validation, handle taken, cooldown): go back to what the server has.
      pendingPatch = null;
      if (serverIdentity) { identity = clone(serverIdentity); mirrorLegacyKeys(); }
      writeCache();
      setSync("failed", res.data?.error || "تعذّر حفظ التعديلات", false);
      return { ok: false, error: res.data?.error };
    }
    // Offline / 5xx / expired token: keep the edit, let the user (or the next online event) retry.
    pendingPatch = mergePatch(patch, pendingPatch);
    pendingBase = base;
    writeCache();
    setSync("failed", res.status === 401 ? "انتهت الجلسة، حدّث الصفحة" : "لم يتم الحفظ بعد، سنحاول مجدداً", true);
    return { ok: false, retryable: true };
  }

  function retry() {
    if (mode === "local" || !pendingPatch) return Promise.resolve({ ok: true });
    return runWrite(sendPending);
  }

  /** "keep mine" re-sends the edits on top of the other device's version; "use theirs" drops them. */
  function resolveConflict(choice) {
    if (!conflict) return Promise.resolve({ ok: true });
    const { mine, theirs } = conflict;
    conflict = null;
    if (choice === "theirs") {
      pendingPatch = null;
      applyIdentity(identityFromStudent(theirs));
      applyBookmarks(bookmarksOf(theirs));
      setSync("saved");
      return Promise.resolve({ ok: true });
    }
    applyIdentity(identityFromStudent(theirs)); // new base: their version, then our edits on top
    pendingPatch = mergePatch(mine, pendingPatch);
    pendingBase = theirs.profileUpdatedAt || null;
    identity = { ...identity, ...mine };
    mirrorLegacyKeys();
    setSync("syncing");
    return runWrite(sendPending);
  }

  // ── pictures ──────────────────────────────────────────────────────────────
  const urlField = (kind) => (kind === "avatar" ? "avatarUrl" : "bannerUrl");
  const localKey = (kind) => (kind === "avatar" ? AVATAR_KEY : BANNER_KEY);

  async function toCompressed(kind, source) {
    if (source.blob) {
      const img = await deps.loadImage(source.blob);
      return deps.compress(img, kind);
    }
    if (source.preset) {
      const blob = await deps.fetchBlob(source.preset);
      const img = await deps.loadImage(blob);
      return deps.compress(img, kind);
    }
    if (source.dataUrl) {
      const img = await deps.loadImage(dataUrlToBlob(source.dataUrl));
      return deps.compress(img, kind);
    }
    return deps.compress(source.image, kind, { rect: source.rect });
  }

  /** A readable Arabic reason for a failed upload: offline, too big, throttled, expired, or the server's own text. */
  function uploadError(res) {
    if (res.networkError || res.status === 0) return "تعذّر الاتصال بالإنترنت أثناء رفع الصورة، حاول مرة أخرى";
    if (res.status === 401) return EXPIRED_MSG;
    if (res.status === 413) return "الصورة كبيرة جداً";
    if (res.status === 429) return "محاولات كثيرة، انتظر قليلاً ثم حاول مرة أخرى";
    return res.data?.error || "تعذّر رفع الصورة، حاول مرة أخرى";
  }

  async function uploadCompressed(kind, packed) {
    if (mode === "student") {
      const res = await call("student-upload", { kind, image: packed.base64 });
      if (!res.ok) return { ok: false, error: uploadError(res), status: res.status };
      return { ok: true, student: res.data.profile };
    }
    const res = await adminCall({ action: "upload-image", kind: kind === "banner" ? "thumbnail" : "avatar", image: packed.base64 });
    if (!res.ok) return { ok: false, error: uploadError(res), status: res.status };
    return { ok: true, url: res.data.url };
  }

  /**
   * Sets the avatar or banner.
   * source: { image, rect } (cropper output) | { preset: "/assets/..." } | { dataUrl } | { blob }
   *   Local mode also accepts { localDataUrl } (the existing avatarEngine encoding).
   * Signed in: compressed here (WebP/JPEG within MEDIA_LIMITS), uploaded, and only the returned URL is stored.
   */
  async function setPicture(kind, source) {
    if (mode === "local") {
      const value = source.localDataUrl || source.preset || source.dataUrl;
      if (!value || !setItem(localKey(kind), value)) return { ok: false, error: "تعذّر حفظ الصورة، جرّب صورة أصغر" };
      deps.emitWindowEvent(kind === "avatar" ? "avatarUpdated" : "thumbnailUpdated");
      notify();
      return { ok: true };
    }
    setSync("syncing");
    return runWrite(async () => {
      let packed;
      try {
        packed = await toCompressed(kind, source);
      } catch (err) {
        setSync("failed", err?.message || "تعذّر معالجة الصورة", false);
        return { ok: false, error: err?.message };
      }
      try {
        previews[kind] = typeof URL !== "undefined" && URL.createObjectURL ? URL.createObjectURL(packed.blob) : null;
      } catch (_) { previews[kind] = null; }
      notify();
      const up = await uploadCompressed(kind, packed);
      if (previews[kind] && typeof URL !== "undefined" && URL.revokeObjectURL) URL.revokeObjectURL(previews[kind]);
      previews[kind] = null;
      if (!up.ok) {
        setSync("failed", up.error, up.status === 0 || up.status >= 500, up.status === 401);
        return { ok: false, error: up.error };
      }
      if (up.student) {
        identity = { ...identity, [urlField(kind)]: up.student[urlField(kind)] };
        serverIdentity = { ...(serverIdentity || identity), [urlField(kind)]: up.student[urlField(kind)] };
        advanceStamp(up.student.profileUpdatedAt);
      } else {
        identity = { ...identity, [urlField(kind)]: up.url };
        serverIdentity = { ...(serverIdentity || identity), [urlField(kind)]: up.url };
        deps.afterIdentityChange();
      }
      mirrorLegacyKeys();
      writeCache();
      deps.emitWindowEvent(kind === "avatar" ? "avatarUpdated" : "thumbnailUpdated");
      setSync("saved");
      return { ok: true, url: identity[urlField(kind)] };
    });
  }

  async function removePicture(kind) {
    if (mode === "local") {
      removeItem(localKey(kind));
      deps.emitWindowEvent(kind === "avatar" ? "avatarUpdated" : "thumbnailUpdated");
      notify();
      return { ok: true };
    }
    const field = urlField(kind);
    const before = identity[field];
    identity = { ...identity, [field]: null };
    mirrorLegacyKeys();
    setSync("syncing");
    notify();
    return runWrite(async () => {
      let res;
      if (mode === "student") {
        res = await call("student-update", { [kind === "avatar" ? "removeAvatar" : "removeBanner"]: true, expectedUpdatedAt: identity.updatedAt || undefined });
      } else {
        res = await adminCall({ [kind === "avatar" ? "avatarUrl" : "thumbnailUrl"]: null });
      }
      if (!res.ok) {
        if (res.status === 409 && res.data?.current) {
          conflict = { mine: {}, theirs: res.data.current };
          setSync("conflict", res.data.error);
        } else {
          identity = { ...identity, [field]: before };
          mirrorLegacyKeys();
          setSync("failed", res.data?.error || "تعذّر حذف الصورة", true);
        }
        return { ok: false };
      }
      if (mode === "student" && res.data?.profile) {
        serverIdentity = { ...(serverIdentity || identity), [field]: null };
        advanceStamp(res.data.profile.profileUpdatedAt);
      } else {
        serverIdentity = { ...(serverIdentity || identity), [field]: null };
        deps.afterIdentityChange();
      }
      writeCache();
      deps.emitWindowEvent(kind === "avatar" ? "avatarUpdated" : "thumbnailUpdated");
      setSync("saved");
      return { ok: true };
    });
  }

  /**
   * Legacy pictures stored as base64 (localStorage, or an admin row that the DB migration has not
   * reached yet) are uploaded ONCE and replaced by their URL. Safe to call on every load.
   */
  async function migrateLegacyMedia() {
    if (mode === "local") return { migrated: 0 };
    let migrated = 0;
    for (const kind of ["avatar", "banner"]) {
      const field = urlField(kind);
      const local = getItem(localKey(kind));
      const legacy = isDataUrl(local) ? local : isDataUrl(identity[field]) ? identity[field] : null;
      if (!legacy) { if (isDataUrl(local)) removeItem(localKey(kind)); continue; }
      const serverHasOne = serverIdentity && serverIdentity[field] && !isDataUrl(serverIdentity[field]);
      if (serverHasOne) { // the server already has a real picture: the local base64 is just stale
        removeItem(localKey(kind));
        continue;
      }
      const r = await setPicture(kind, { dataUrl: legacy });
      if (r.ok) migrated += 1;
    }
    return { migrated };
  }

  // ── attempts ──────────────────────────────────────────────────────────────
  /** Removes one history entry everywhere (local list, queue, server). */
  async function deleteAttempt(entry) {
    const g = readGame();
    const list = Array.isArray(g.history) ? g.history : [];
    const idx = list.findIndex((h) => (entry?.id && h.id === entry.id) || h === entry || (!entry?.id && h.date === entry?.date && h.examId === entry?.examId));
    if (idx < 0) return { ok: false };
    const removed = list[idx];
    if (mode === "local") {
      patchGame((x) => { x.history.splice(idx, 1); x.totalPoints = x.history.reduce((s, h) => s + (Number(h.pointsEarned) || 0), 0); });
      notify();
      return { ok: true };
    }
    patchGame((x) => { x.history.splice(idx, 1); });
    notify();
    if (removed.pending) { deps.queue.removeById?.(removed.id); notify(); return { ok: true }; }
    const id = removed.id || legacyAttemptId(removed);
    const res = mode === "student" ? await call("student-delete-attempt", { attemptId: id }) : await adminCall({ action: "delete-attempt", attemptId: id });
    if (!res.ok) {
      patchGame((x) => { x.history.splice(idx, 0, removed); });
      setSync("failed", "تعذّر حذف النتيجة", true);
      return { ok: false };
    }
    const totals = mode === "student" ? res.data?.profile : null;
    if (totals) applyTotals(totals);
    else await refresh();
    notify();
    return { ok: true };
  }

  /** Updates one attempt's score/points everywhere (local list, queue, server) after AI re-grading. */
  async function updateAttemptScore(entry) {
    if (!entry?.id) return { ok: false, deltaPoints: 0 };
    const payload = toAttemptPayload(entry);
    if (mode === "local") {
      notify();
      return { ok: true, deltaPoints: 0 };
    }
    if (entry.pending && deps.queue.updateById?.(payload.id, payload)) {
      notify();
      return { ok: true, queued: true, deltaPoints: 0 };
    }
    const res = mode === "student"
      ? await call("student-update-attempt", { attempt: payload })
      : await adminCall({ action: "update-attempt", attempt: payload });
    if (!res.ok) {
      setSync("failed", "تعذّر تحديث النتيجة على الخادم", true);
      return { ok: false, deltaPoints: 0 };
    }
    const totals = mode === "student" ? res.data?.profile : res.data?.totals;
    if (totals) applyTotals(totals);
    else await refresh();
    notify();
    return { ok: true, deltaPoints: Number(res.data?.deltaPoints) || 0 };
  }

  // ── streak, weekly goal, backup ───────────────────────────────────────────
  /** Heatmap of this account: the server's full-year map plus attempts the server has not counted yet. */
  function currentHeatmap() {
    if (mode === "local" || !server) return heatmapFromHistory(getHistory());
    return mergeHeatmap(server.heatmap || {}, getHistory().filter((h) => h.pending));
  }

  /** { streak: {current, longest, activeToday, atRisk}, week: {done, goal, pct, remaining, reached, daysLeft} } */
  function getProgress(now = new Date()) {
    return progressSummary(currentHeatmap(), getProfile().weeklyGoal, now);
  }

  const toLocalEntry = (a) => ({
    id: a.id, examId: a.examId, title: a.title || null, date: a.date, score: a.score, total: a.total,
    percentage: a.total ? Math.round((a.score / a.total) * 100) : 0,
    pointsEarned: a.pointsEarned, timeElapsed: a.timeElapsed, mode: a.mode || "exam",
  });

  /** The JSON file's content: profile fields (no pictures), attempts, bookmarks, badges. */
  async function exportProgress() {
    if (mode !== "local") { try { await refresh(); } catch (_) { /* export what is cached */ } }
    const g = readGame();
    return buildExport({
      profile: getProfile(),
      attempts: getHistory(),
      bookmarks: Object.keys(g.bookmarks || {}),
      badges: Array.isArray(g.badges) ? g.badges : [],
      now: new Date(deps.now()),
    });
  }

  /**
   * Applies CLEAN data from parseProgressFile(). Attempts go through the same path as a quiz result:
   * signed in, they are queued and the server applies its limits and ignores ids it already has;
   * signed out, they are added to the local history (de-duplicated by id).
   * Profile fields only fill what is empty (the weekly goal is the exception: it is always applied).
   */
  async function importProgress(data) {
    const summary = { attempts: 0, duplicates: 0, bookmarks: 0, badges: 0, profileFields: [] };
    const known = new Set(getHistory().map((h) => (h.id && /^[A-Za-z0-9_-]{8,64}$/.test(h.id) ? h.id : legacyAttemptId(h))));
    const fresh = (data.attempts || []).filter((a) => !known.has(a.id));
    summary.duplicates = (data.attempts || []).length - fresh.length;
    summary.attempts = fresh.length;

    if (fresh.length) {
      patchGame((g) => {
        const added = fresh.map((a) => ({ ...toLocalEntry(a), ...(mode === "local" ? {} : { pending: true }) }));
        const all = [...added, ...(Array.isArray(g.history) ? g.history : [])].sort((x, y) => Date.parse(y.date) - Date.parse(x.date));
        g.history = mode === "local" ? all.slice(0, 1000) : all.filter((h, i) => h.pending || i < MAX_HISTORY);
        if (mode === "local") g.totalPoints = g.history.reduce((s, h) => s + (Number(h.pointsEarned) || 0), 0);
      });
      if (mode !== "local") {
        fresh.forEach((a) => deps.queue.enqueue(a, ownerKey));
        flush();
      }
    }

    const g = readGame();
    const have = new Set(Object.keys(g.bookmarks || {}));
    const newMarks = (data.bookmarks || []).filter((b) => !have.has(b));
    if (newMarks.length) {
      const union = [...have, ...newMarks].slice(0, MAX_BOOKMARKS);
      if (mode === "local") applyBookmarks(union);
      else update({ bookmarks: union });
      summary.bookmarks = newMarks.length;
    }

    if (mode === "local" && (data.badges || []).length) {
      const before = new Set(g.badges || []);
      const add = data.badges.filter((b) => !before.has(b));
      if (add.length) { patchGame((x) => { x.badges = [...before, ...add]; }); summary.badges = add.length; }
    }

    const p = data.profile || {};
    const cur = getProfile();
    const patch = {};
    if (p.displayName && !cur.displayName) patch.displayName = p.displayName;
    if (p.bio && !cur.bio) patch.bio = p.bio;
    if (p.weeklyGoal && p.weeklyGoal !== cur.weeklyGoal) patch.weeklyGoal = p.weeklyGoal;
    if (p.socialLinks && mode !== "local" && !Object.keys(cur.socialLinks || {}).length) patch.socialLinks = p.socialLinks;
    if (Object.keys(patch).length) {
      await update(patch);
      summary.profileFields = Object.keys(patch);
    }
    notify();
    return summary;
  }

  // ── sign in / out ─────────────────────────────────────────────────────────
  async function signInStudent(session) {
    if (await deps.getAdmin()) return { ok: false, reason: "admin-active" };
    const user = session?.user;
    if (!user?.id) return { ok: false, reason: "server" };
    try { await deps.parkForeignState(); } catch (_) { /* nothing to park */ }

    const key = `student:${user.id}`;
    setOwner(key);
    mode = "student";
    identity = emptyIdentity();
    pendingPatch = null;

    const token = session.access_token || session.accessToken;
    const me = await deps.studentRequest("student-me", { token });
    if (!me.ok) {
      mode = "local"; setOwner(null);
      return { ok: false, reason: me.networkError ? "network" : me.status === 403 ? "forbidden" : "server" };
    }
    let profile = me.data.profile;
    const game = readGame();
    const localEntries = (Array.isArray(game.history) ? game.history : [])
      .filter((h) => h && h.examId && Number.isInteger(h.score) && Number.isInteger(h.total))
      .slice(0, MAX_HISTORY);

    if (!profile.claimedLocal) {
      // First sign-in: import the local history once (capped at 200) with claim:true.
      const claim = await deps.studentRequest("student-attempts", {
        method: "POST",
        token,
        body: { attempts: localEntries.map(toAttemptPayload), badgeIds: Array.isArray(game.badges) ? game.badges : [], claim: true },
      });
      if (!claim.ok) {
        mode = "local"; setOwner(null);
        return { ok: false, reason: claim.networkError ? "network" : "server" };
      }
      profile = claim.data.profile || profile;
    } else {
      // Another device of an account that already claimed: send this browser's history through the
      // queue instead (deterministic ids, so anything the server has is ignored).
      localEntries.forEach((e) => deps.queue.enqueue(e, key));
    }

    // Identity chosen while signed out wins over the empty defaults of a brand-new account.
    const patch = {};
    const localName = getItem(NAME_KEY);
    if (localName && (!profile.displayName || profile.displayName === profile.handle)) patch.displayName = localName.slice(0, 60);
    if (game.bio && !profile.bio) patch.bio = String(game.bio).slice(0, 300);
    const localMarks = Object.keys(game.bookmarks || {});
    if (localMarks.length) {
      const merged = [...new Set([...(profile.bookmarks || []), ...localMarks])].slice(0, MAX_BOOKMARKS);
      if (merged.length !== (profile.bookmarks || []).length) patch.bookmarks = merged;
    }
    if (Object.keys(patch).length) {
      const up = await deps.studentRequest("student-update", { method: "POST", token, body: { ...patch, expectedUpdatedAt: profile.profileUpdatedAt } });
      if (up.ok) profile = up.data.profile;
    }

    // Old browser data is now server data; never keep a second copy of the pictures around.
    const legacyAvatar = getItem(AVATAR_KEY);
    const legacyBanner = getItem(BANNER_KEY);
    await initInternal({ forceMode: { mode: "student", key, session: { accessToken: token, user } } });
    if (isDataUrl(legacyAvatar) && !identity.avatarUrl) await setPicture("avatar", { dataUrl: legacyAvatar });
    if (isDataUrl(legacyBanner) && !identity.bannerUrl) await setPicture("banner", { dataUrl: legacyBanner });
    return { ok: true, profile: getProfile() };
  }

  /** The last tasks of a student session on this browser. Unsent attempts stay in the queue, tagged with their owner. */
  async function signOutStudent() {
    let timer;
    try {
      await Promise.race([flush({ force: true }), new Promise((r) => { timer = setTimeout(r, 3000); })]);
    } catch (_) { /* best effort */ } finally { clearTimeout(timer); }
    await deps.signOutSupabase();
    clearSessionState();
    notify();
    return { ok: true };
  }

  /** Wipes the cache of the signed-out account so the next person on this device does not inherit it. */
  function clearSessionState() {
    deps.queue.setSender(null);
    const flags = readGame().flags; // flagged questions are a local-only study list: they outlive the sign-out
    for (const k of deps.perUserKeys) removeItem(k);
    if (flags && Object.keys(flags).length) setItem(GAME_KEY, JSON.stringify({ flags }));
    removeItem(CACHE_KEY);
    setOwner(null);
    mode = "local";
    identity = emptyIdentity();
    serverIdentity = null;
    server = null;
    pendingPatch = null;
    conflict = null;
    hydrated = true;
    sync = { status: "saved", message: null, retryable: false };
  }

  // ── init ──────────────────────────────────────────────────────────────────
  async function initInternal({ forceMode } = {}) {
    const resolved = forceMode || (await resolveMode());

    if (resolved.mode === "local") {
      // The hint said "student" but the session is gone (signed out elsewhere): drop that account's cache.
      if (String(getItem(OWNER_KEY) || "").startsWith("student:")) clearSessionState();
      mode = "local"; ownerKey = null;
      deps.queue.setSender(null);
      hydrated = true;
      notify();
      return getProfile();
    }

    // A different account than the one that owns the cache (admin <-> student on one browser).
    const previousOwner = getItem(OWNER_KEY);
    if (previousOwner && previousOwner !== resolved.key && previousOwner.startsWith("student:")) {
      for (const k of deps.perUserKeys) removeItem(k);
      removeItem(CACHE_KEY);
    }
    mode = resolved.mode;
    setOwner(resolved.key);

    const cache = readCache();
    if (cache) {
      identity = { ...emptyIdentity(), ...cache.identity };
      serverIdentity = cache.serverIdentity || null;
      server = cache.server || null;
      pendingPatch = cache.pendingPatch || null;
      pendingBase = cache.pendingBase || null;
    } else {
      identity = { ...emptyIdentity(), displayName: getItem(NAME_KEY) || "", bio: readGame().bio || "" };
    }
    mirrorLegacyKeys();
    notify(); // first paint from the cache, before any network

    deps.queue.setSender(sendAttempts);
    if (resolved.expired) {
      hydrated = true;
      setSync("failed", EXPIRED_MSG, false, true);
      wire();
      return getProfile();
    }
    const ok = mode === "student" ? await hydrateStudent() : await hydrateAdmin();
    if (ok) installCourseFollowSync(); // students AND admins: "subscribe to a course" = follow it
    if (ok) {
      if (pendingPatch) runWrite(sendPending); // edits that were not confirmed before the last reload
      else setSync("saved");
      await migrateLegacyMedia();
      if (mode === "admin") await claimAdminHistory();
      flush();
    }
    wire();
    notify();
    return getProfile();
  }

  /** Existing admins: send the history that only lives in this browser once (ids are deterministic). */
  async function claimAdminHistory() {
    const flagKey = `bq_history_claimed:${ownerKey}`;
    if (getItem(flagKey)) return;
    const history = (readGame().history || []).filter((h) => h && h.examId && !h.pending).slice(0, MAX_HISTORY);
    if (history.length) {
      const g = readGame();
      const res = await adminCall({ action: "attempts", attempts: history.map(toAttemptPayload), badgeIds: g.badges || [] });
      if (!res.ok) return;
      if (res.data?.totals) applyTotals({ ...res.data.totals, activityHeatmap: mergeHeatmap(server?.heatmap, history) });
    }
    setItem(flagKey, "1");
  }

  function wire() {
    if (wired || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    wired = true;
    window.addEventListener("online", () => { if (mode !== "local") { retry(); flush(); } });
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden" && mode !== "local") flush();
      });
    }
    // Signed in or out from another tab (supabase-js keeps the session in localStorage).
    window.addEventListener("storage", (e) => {
      if (e.key && e.key.startsWith("sb-") && e.key.endsWith("-auth-token")) refresh({ reinit: true });
    });
  }

  function init({ force = false } = {}) {
    if (!initPromise || force) initPromise = initInternal();
    return initPromise;
  }

  async function refresh({ reinit = false } = {}) {
    if (reinit) { initPromise = initInternal(); return initPromise; }
    if (mode === "local") return getProfile();
    if (mode === "student") await hydrateStudent(); else await hydrateAdmin();
    notify();
    return getProfile();
  }

  return {
    init, refresh, getProfile, getTotals, getHistory, getHeatmap, subscribe,
    update, retry, resolveConflict, setPicture, removePicture, migrateLegacyMedia,
    getProgress, exportProgress, importProgress,
    updateAttemptScore, deleteAttempt, flush, signInStudent, signOutStudent,
    isSignedIn: () => mode !== "local",
    isStudent: () => mode === "student",
    getMode: () => mode,
    MEDIA_LIMITS,
  };
}

export const profileStore = createProfileStore();

/** Synchronous: the signed-in student's handle from the cache (before any network), or null. */
export function peekStudentHandle(storage = globalThis.localStorage) {
  try {
    const cache = JSON.parse(storage.getItem(CACHE_KEY) || "null");
    return cache && String(cache.owner || "").startsWith("student:") ? cache.identity?.handle || null : null;
  } catch (_) {
    return null;
  }
}

// Back-compat for code that still calls the old global (quiz.js, other pages).
if (typeof window !== "undefined") {
  window.syncProgressToServer = () => profileStore.flush();
}
