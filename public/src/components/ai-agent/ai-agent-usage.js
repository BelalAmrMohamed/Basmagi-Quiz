// =============================================================================
// public/src/components/ai-agent/ai-agent-usage.js
// Client for GET /api/ai-agent/usage — the platform's shared API-key pool
// usage shown in the model menu's "View Usage" submenu. Small in-memory cache
// so hovering the submenu repeatedly doesn't hammer the endpoint.
// =============================================================================
import { apiUrl } from "../../shared/api-base.js";
import { isAdminAuthenticated, getToken as getAdminToken } from "../../shared/adminAuth.js";
import { getUserToken } from "../../shared/userLevel.js";

const CACHE_MS = 30_000;
let cache = null; // { at, tokenKey, data }
let inflight = null;

async function resolveAuthToken() {
  try {
    if (isAdminAuthenticated()) return getAdminToken() || "";
    return (await getUserToken()) || "";
  } catch (_) {
    return "";
  }
}

/** @returns {Promise<{groups: Array<{id:string,label:string,percentLeft:number,window:string,resetsAt:string}>, userQuota?: {used?:number, limit?:number, unlimited?:boolean}}>} */
export function fetchPlatformUsage({ force = false } = {}) {
  return resolveAuthToken().then((token) => {
    const tokenKey = token ? token.slice(-12) : "anon";
    if (!force && cache && cache.tokenKey === tokenKey && Date.now() - cache.at < CACHE_MS) {
      return cache.data;
    }
    if (inflight && inflight.tokenKey === tokenKey) return inflight.promise;
    const headers = { Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const promise = fetch(apiUrl("/api/ai-agent/usage"), { headers })
      .then((r) => {
        if (!r.ok) throw new Error(`usage ${r.status}`);
        return r.json();
      })
      .then((data) => {
        cache = { at: Date.now(), tokenKey, data };
        return data;
      })
      .finally(() => {
        if (inflight?.promise === promise) inflight = null;
      });
    inflight = { tokenKey, promise };
    return promise;
  });
}

/** Cached platform provider ids without triggering a network request (empty array if not yet loaded). */
export function getCachedPlatformProviders() {
  return Array.isArray(cache?.data?.groups) ? cache.data.groups.map((g) => g.id) : [];
}

/** "Weekly limit, resets in 6d 23h" (Arabic UI). */
export function formatReset(resetsAt, now = Date.now()) {
  const ms = Math.max(0, new Date(resetsAt).getTime() - now);
  const mins = Math.floor(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  const when = d > 0 ? `${d}ي ${h}س` : h > 0 ? `${h}س ${m}د` : `${m}د`;
  return `الحد الأسبوعي، يتجدد خلال ${when}`;
}
