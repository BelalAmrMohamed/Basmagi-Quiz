// =============================================================================
// public/src/shared/follows.js
// A student follows an admin/developer (by handle) or a course (by id) and gets a notification in
// the bell when new content is uploaded (server side: api/_follows.js).
//
// Only signed-in STUDENTS can follow: that is where the inbox lives. For everyone else the follow
// button answers { needsSignIn: true } and the caller opens the sign-in dialog.
// =============================================================================

import { studentRequest, getStudentSession, getOwnerKey } from "./studentAuth.js";

export const FOLLOWS_CACHE_KEY = "bq_follows_v1";
export const FOLLOWS_EVENT = "bq:follows-changed";
export const MAX_FOLLOWS = 100;

const MESSAGES = {
  network: "تعذّر الاتصال، تحقق من الإنترنت وحاول مرة أخرى",
  generic: "تعذّر تنفيذ العملية، حاول مرة أخرى",
};

export function createFollowService({
  request = studentRequest,
  getToken = async () => (await getStudentSession())?.accessToken || null,
  storage = globalThis.localStorage,
  getOwner = getOwnerKey,
  getAdminToken = async () => { try { return (await import("./adminAuth.js")).getToken() || null; } catch (_) { return null; } },
  fetchImpl = (...a) => globalThis.fetch(...a),
  emit = () => {
    if (typeof window !== "undefined" && typeof CustomEvent === "function") window.dispatchEvent(new CustomEvent(FOLLOWS_EVENT));
  },
} = {}) {
  let list = null;

  const isStudent = () => String(getOwner() || "").startsWith("student:");
  // Admins/developers are students too: they follow and get notified through the admin API + inbox.
  const isAdmin = () => String(getOwner() || "").startsWith("admin:");
  const canFollow = () => isStudent() || isAdmin();
  const ADMIN_ACTION = { "student-follows": "follows-list", "student-follow": "follows-follow", "student-unfollow": "follows-unfollow", "student-follow-people": "follows-people" };
  const keyOf = (type, key) => `${type}:${String(key).toLowerCase() === String(key) || type === "admin" ? String(key).toLowerCase() : String(key)}`;

  function readCache() {
    try {
      const c = JSON.parse(storage.getItem(FOLLOWS_CACHE_KEY) || "null");
      return c && c.owner === getOwner() && Array.isArray(c.list) ? c.list : null;
    } catch (_) { return null; }
  }
  function remember(next) {
    list = next;
    try { storage.setItem(FOLLOWS_CACHE_KEY, JSON.stringify({ owner: getOwner(), list })); } catch (_) { /* quota: memory copy still works */ }
    emit();
  }
  function current() {
    if (!canFollow()) return [];
    if (!list) list = readCache() || [];
    return list;
  }

  async function callAdmin(action, body) {
    const token = await getAdminToken();
    if (!token) return { ok: false, needsSignIn: true, error: "انتهت الجلسة، سجّل الدخول مرة أخرى" };
    let res;
    try {
      const r = await fetchImpl("/api/admin-stats", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: ADMIN_ACTION[action], ...(body || {}) }),
      });
      let data = null;
      try { data = await r.json(); } catch (_) { /* empty */ }
      res = { ok: r.ok, status: r.status, data };
    } catch (_) { return { ok: false, error: MESSAGES.network, retryable: true }; }
    if (res.ok) return { ok: true, follows: res.data?.follows || [], people: res.data?.people };
    if (res.status === 401) return { ok: false, needsSignIn: true, error: "انتهت الجلسة، سجّل الدخول مرة أخرى" };
    return { ok: false, error: res.data?.error || MESSAGES.generic };
  }

  async function call(action, body) {
    if (isAdmin()) return callAdmin(action, body);
    const token = await getToken();
    if (!token) return { ok: false, needsSignIn: true, error: "انتهت الجلسة، سجّل الدخول مرة أخرى" };
    const res = await request(action, { method: "POST", body: body || {}, token });
    if (res.ok) return { ok: true, follows: res.data?.follows || [], people: res.data?.people };
    if (res.networkError || res.status === 0) return { ok: false, error: MESSAGES.network, retryable: true };
    if (res.status === 401) return { ok: false, needsSignIn: true, error: "انتهت الجلسة، سجّل الدخول مرة أخرى" };
    return { ok: false, error: res.data?.error || MESSAGES.generic };
  }

  return {
    isStudent,
    canFollow,
    /** Synchronous: from memory / the cache, so a button can paint before the network answers. */
    isFollowing: (type, key) => current().some((f) => keyOf(f.targetType, f.targetKey) === keyOf(type, key)),
    getAll: () => [...current()],
    /** Public numbers for any profile: { followers, following, canBeFollowed } or null. */
    async counts(handle) {
      try {
        const r = await fetchImpl(`/api/user-profile?action=follow-counts&handle=${encodeURIComponent(String(handle || "").replace(/^@/, ""))}`);
        return r.ok ? await r.json() : null;
      } catch (_) { return null; }
    },
    /** Public achievements timeline of any profile: [{ kind: "level"|"badge", ref, at }]. */
    async achievements(handle) {
      try {
        const r = await fetchImpl(`/api/user-profile?action=achievements-public&handle=${encodeURIComponent(String(handle || "").replace(/^@/, ""))}`);
        return r.ok ? ((await r.json()).items || []) : [];
      } catch (_) { return []; }
    },
    /** PRIVATE lists of the signed-in account itself. tab: "followers" | "following". */
    async people(tab) {
      if (!canFollow()) return { ok: false, needsSignIn: true };
      return call("student-follow-people", { tab });
    },
    async load() {
      if (!canFollow()) return { ok: false, needsSignIn: true };
      const r = await call("student-follows");
      if (r.ok) remember(r.follows);
      return r;
    },
    async follow(type, key) {
      if (!canFollow()) return { ok: false, needsSignIn: true };
      const before = current();
      remember([{ targetType: type, targetKey: String(key), createdAt: new Date().toISOString() }, ...before.filter((f) => keyOf(f.targetType, f.targetKey) !== keyOf(type, key))]);
      const r = await call("student-follow", { targetType: type, targetKey: key });
      if (r.ok) remember(r.follows); else remember(before);
      return r;
    },
    async unfollow(type, key) {
      if (!canFollow()) return { ok: false, needsSignIn: true };
      const before = current();
      remember(before.filter((f) => keyOf(f.targetType, f.targetKey) !== keyOf(type, key)));
      const r = await call("student-unfollow", { targetType: type, targetKey: key });
      if (r.ok) remember(r.follows); else remember(before);
      return r;
    },
    /** Courses the student subscribed to locally become follows (batch, only the missing ones). */
    async followCourses(courseIds) {
      if (!canFollow()) return { ok: false, needsSignIn: true };
      const missing = [...new Set(courseIds || [])].filter((id) => id && !this.isFollowing("course", id)).slice(0, 50);
      if (!missing.length) return { ok: true, follows: current() };
      const r = await call("student-follow", { targets: missing.map((id) => ({ targetType: "course", targetKey: String(id) })) });
      if (r.ok) remember(r.follows);
      return r;
    },
    clear() { list = null; try { storage.removeItem(FOLLOWS_CACHE_KEY); } catch (_) { /* ignore */ } },
  };
}

export const follows = createFollowService();

let courseSyncInstalled = false;
/** Keeps "subscribe to a course" (local, userProfile) and "follow a course" (server) in step. Idempotent. */
export function installCourseFollowSync() {
  if (courseSyncInstalled || typeof window === "undefined") return;
  courseSyncInstalled = true;
  window.addEventListener("bq:course-subscription", (e) => {
    const { courseId, subscribed } = e.detail || {};
    if (!courseId || !follows.canFollow()) return;
    (subscribed ? follows.follow("course", courseId) : follows.unfollow("course", courseId)).catch(() => { });
  });
  const reconcile = () => import("./userProfile.js")
    .then((m) => follows.followCourses(m.userProfile.getSubscribedCourseIds()))
    .catch(() => { });
  reconcile();
  // Safety net: a subscription made while the session/owner was not ready yet is pushed on the next focus.
  let lastReconcile = Date.now();
  window.addEventListener("focus", () => { if (Date.now() - lastReconcile > 30000) { lastReconcile = Date.now(); reconcile(); } });
}

/** Students cannot be followed: only an explicit `canBeFollowed: false` hides the followers number. */
export function canShowFollowers(counts) {
  return !!counts && counts.canBeFollowed !== false;
}
