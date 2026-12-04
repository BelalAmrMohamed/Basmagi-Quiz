// In-memory stand-in for /api/admin-stats (admin / developer profile + attempts), one account per
// bearer token "tok-<email>". Mirrors the contract in api/admin.js: attempts are idempotent by id.
export function createFakeAdminServer() {
  const accounts = new Map();
  const calls = [];
  const get = (email) => {
    if (!accounts.has(email)) {
      accounts.set(email, {
        handle: email.split("@")[0], displayName: email.split("@")[0], avatarUrl: null, thumbnailUrl: null, bio: "",
        socialLinks: {}, weeklyGoal: 5, totalPoints: 0, totalQuizzes: 0, totalBadges: 0, currentLevel: 0,
        activityHeatmap: {}, attempts: new Map(),
      });
    }
    return accounts.get(email);
  };
  const json = (status, data) => ({ ok: status < 400, status, json: async () => data });

  async function fetch(path, init = {}) {
    const email = String(init.headers?.Authorization || "").replace("Bearer tok-", "");
    const a = get(email);
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push({ email, method: init.method || "GET", body });
    if ((init.method || "GET") === "GET") {
      const { attempts, ...rest } = a;
      return json(200, rest);
    }
    if (body.action === "attempts-list") return json(200, { attempts: [...a.attempts.values()].reverse() });
    if (body.action === "attempts") {
      for (const t of body.attempts || []) {
        if (a.attempts.has(t.id)) continue;
        a.attempts.set(t.id, t);
        a.totalPoints += t.pointsEarned;
        a.totalQuizzes += 1;
        const day = new Date(t.date).toISOString().slice(0, 10);
        a.activityHeatmap[day] = (a.activityHeatmap[day] || 0) + 1;
      }
      a.currentLevel = Math.floor(Math.sqrt(a.totalPoints / 100));
      return json(200, { inserted: 0, rejected: 0, totals: { totalPoints: a.totalPoints, totalQuizzes: a.totalQuizzes, totalBadges: a.totalBadges, currentLevel: a.currentLevel } });
    }
    for (const k of ["displayName", "bio", "socialLinks", "weeklyGoal", "handle"]) if (k in body) a[k] = body[k];
    return json(200, { success: true, handle: a.handle });
  }
  return { fetch, accounts, calls, get };
}
