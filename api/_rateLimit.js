// =============================================================================
// api/_rateLimit.js
// Shared rate limiting utility.
// Uses Upstash Redis REST API when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
// are configured (distributed across Vercel serverless instances). Falls back to
// an in-memory sliding-window Map with expired-key eviction otherwise.
// =============================================================================

const requestLog = new Map(); // ip -> [timestamps]
const DEFAULT_RATE_WINDOW_MS = 60_000; // per minute
const PRUNE_THRESHOLD = 500;
const UPSTASH_TIMEOUT_MS = 1500;

function pruneExpired(log, now, windowMs) {
  for (const [key, timestamps] of log) {
    const active = timestamps.filter((t) => now - t < windowMs);
    if (active.length === 0) {
      log.delete(key);
    } else if (active.length !== timestamps.length) {
      log.set(key, active);
    }
  }
}

/**
 * Checks if the given IP has exceeded the specified limit within the time window.
 * @param {string} ip The IP address to check.
 * @param {number} limit Maximum allowed requests in the window.
 * @param {Map} log The Map instance to use for tracking (defaults to shared requestLog).
 * @param {number} windowMs The time window in milliseconds (defaults to 1 minute).
 * @returns {boolean} True if rate limited, false otherwise.
 */
export function isRateLimited(ip, limit, log = requestLog, windowMs = DEFAULT_RATE_WINDOW_MS) {
  const now = Date.now();
  if (log.size >= PRUNE_THRESHOLD) {
    pruneExpired(log, now, windowMs);
  }
  const timestamps = (log.get(ip) || []).filter(
    (t) => now - t < windowMs,
  );
  timestamps.push(now);
  log.set(ip, timestamps);
  return timestamps.length > limit;
}

/**
 * Distributed rate limiter backed by Upstash Redis REST API (atomic INCR + PEXPIRE).
 * Gracefully falls back to in-memory isRateLimited() when Upstash is not configured
 * or unreachable, so local dev and unconfigured deployments continue working.
 *
 * @param {string} key Rate-limit bucket key (e.g. `auth:${ip}` or `chat:${ip}`).
 * @param {number} limit Maximum allowed requests in the window.
 * @param {number} [windowMs=60000] Window length in milliseconds.
 * @returns {Promise<boolean>} True if rate limited, false otherwise.
 */
export async function isRateLimitedAsync(key, limit, windowMs = DEFAULT_RATE_WINDOW_MS) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    return isRateLimited(key, limit, requestLog, windowMs);
  }

  const bucket = `bq:rl:${key}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTASH_TIMEOUT_MS);
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["INCR", bucket],
        ["PEXPIRE", bucket, String(Math.max(1000, Math.round(windowMs))), "NX"],
      ]),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
    const data = await res.json();
    const count = Number(data?.[0]?.result);
    if (!Number.isFinite(count)) throw new Error("Invalid Upstash count");
    return count > limit;
  } catch (err) {
    console.warn("[rateLimit] Upstash unavailable, falling back to memory:", err?.message || err);
    return isRateLimited(key, limit, requestLog, windowMs);
  } finally {
    clearTimeout(timer);
  }
}
