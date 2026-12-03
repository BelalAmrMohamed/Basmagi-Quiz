// In-memory stand-in for api/user-profile.js student actions, with the same contract Phase 1
// documents: idempotent attempts by id, expectedUpdatedAt -> 409 {error, current}, base64 uploads.
export function createFakeStudentServer() {
  let stamp = 1;
  const state = {
    profile: {
      handle: "sara", displayName: "sara", bio: "", avatarUrl: null, bannerUrl: null, socialLinks: {},
      isPrivate: false, bookmarks: [], badgeIds: [], totalPoints: 0, totalQuizzes: 0, totalBadges: 0,
      currentLevel: 0, activityHeatmap: {}, claimedLocal: false, profileUpdatedAt: "T1",
    },
    attempts: new Map(),
  };
  const calls = [];
  const failures = []; // "network" | "applied-then-lost" | <http status>
  const bump = () => { stamp += 1; state.profile.profileUpdatedAt = `T${stamp}`; };
  const owner = () => JSON.parse(JSON.stringify(state.profile));
  const levelFor = (p) => Math.floor(Math.sqrt(p / 100));

  function applyAttempts(body) {
    let inserted = 0;
    for (const a of body.attempts || []) {
      if (state.attempts.has(a.id)) continue; // idempotent
      state.attempts.set(a.id, a);
      state.profile.totalPoints += a.pointsEarned;
      state.profile.totalQuizzes += 1;
      inserted += 1;
    }
    if (Array.isArray(body.badgeIds)) {
      state.profile.badgeIds = body.badgeIds;
      state.profile.totalBadges = body.badgeIds.length;
    }
    state.profile.currentLevel = levelFor(state.profile.totalPoints);
    if (body.claim) state.profile.claimedLocal = true;
    return inserted;
  }

  function handle(action, { method = "GET", body, query = "" } = {}) {
    calls.push({ action, method, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)), query });
    const failure = action === "student-attempts" ? failures.shift() : undefined;
    if (failure === "network") return { ok: false, status: 0, data: null, networkError: true };
    if (typeof failure === "number") return { ok: false, status: failure, data: { error: "x" } };

    let res;
    switch (action) {
      case "student-me":
        res = { ok: true, status: 200, data: { profile: owner(), attempts: [...state.attempts.values()].reverse() } };
        break;
      case "student-attempts":
        applyAttempts(body);
        res = { ok: true, status: 200, data: { profile: owner() } };
        break;
      case "student-update": {
        if (body.expectedUpdatedAt && body.expectedUpdatedAt !== state.profile.profileUpdatedAt) {
          return { ok: false, status: 409, data: { error: "edited elsewhere", current: owner() } };
        }
        for (const k of ["displayName", "bio", "socialLinks", "isPrivate", "bookmarks", "handle"]) if (k in body) state.profile[k] = body[k];
        if (body.removeAvatar) state.profile.avatarUrl = null;
        if (body.removeBanner) state.profile.bannerUrl = null;
        bump();
        res = { ok: true, status: 200, data: { profile: owner() } };
        break;
      }
      case "student-upload": {
        if (!["avatar", "banner"].includes(body.kind) || typeof body.image !== "string" || body.image.startsWith("data:")) {
          return { ok: false, status: 400, data: { error: "bad image" } };
        }
        state.profile[body.kind === "avatar" ? "avatarUrl" : "bannerUrl"] = `https://cdn.test/${body.kind}-${stamp + 1}.webp`;
        bump();
        res = { ok: true, status: 200, data: { profile: owner() } };
        break;
      }
      case "student-public":
        if (state.profile.isPrivate) return { ok: false, status: 404, data: { error: "not found" } };
        res = { ok: true, status: 200, data: { profile: { ...owner(), bookmarks: undefined } } };
        break;
      case "leaderboard":
        res = { ok: true, status: 200, data: { entries: state.profile.isPrivate ? [] : [{ rank: 1, handle: state.profile.handle, displayName: state.profile.displayName, avatarUrl: state.profile.avatarUrl, totalPoints: state.profile.totalPoints, level: state.profile.currentLevel }], me: null } };
        break;
      default:
        res = { ok: false, status: 400, data: { error: "unknown" } };
    }
    if (failure === "applied-then-lost") return { ok: false, status: 0, data: null, networkError: true };
    return res;
  }

  return { state, calls, failures, handle, bump };
}

export function createMemoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    _map: map,
  };
}
