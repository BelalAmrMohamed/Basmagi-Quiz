// =============================================================================
// public/src/shared/gemini-retry.js
// Single source of truth for Gemini auto-retry policy and helpers.
// Imported by BOTH the browser (agent-loop.js) and the server (_providerErrors.js,
// chat.js, _geminiBotRetry.js / bot.js). Pure ES module: no DOM, no Node APIs.
// =============================================================================

/** Maximum automatic retries after the initial attempt (3 retries = 4 total attempts). */
export const GEMINI_MAX_RETRIES = 3;

/** Base backoff delay (ms) before doubling per attempt: 2s, 4s, 8s. */
export const GEMINI_RETRY_BASE_MS = 2000;

/** Upper bound (ms) for any single retry wait, including server-requested delays. */
export const GEMINI_RETRY_MAX_DELAY_MS = 15_000;

/** Upstream HTTP statuses considered temporarily unavailable / rate-limited. */
export const GEMINI_RETRY_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

/** Mapped error codes from _providerErrors.js that retrying cannot fix. */
export const NON_RETRYABLE_ERROR_CODES = new Set([
  "invalid_key",
  "platform_key_invalid",
  "no_credit",
  "permission_denied",
  "model_unavailable",
  "model_needs_paid_plan",
]);

/** True when a 429 error body/message indicates daily quota exhaustion (not a brief burst). */
export function isDailyQuotaText(text) {
  return /per day|daily|PerDay/i.test(String(text || ""));
}

/** True when Google answers a paid-only model on a free key with quota "limit: 0". */
export function isPaidPlanLimitZeroText(text) {
  return /limit:\s*0\b/.test(String(text || ""));
}

/**
 * Extracts a retry delay in milliseconds from a parsed Google error JSON body
 * (`google.rpc.RetryInfo`) or its raw message text (`retry in ...`).
 * @param {object|null} body
 * @param {string} [rawText]
 * @returns {number|null}
 */
export function parseRetryAfterMs(body, rawText = "") {
  const info = (body?.error?.details || []).find((d) => /RetryInfo/.test(d?.["@type"] || ""));
  const delayStr = String(info?.retryDelay || "").trim();
  if (delayStr) {
    const val = parseFloat(delayStr);
    if (Number.isFinite(val) && val > 0) {
      return delayStr.toLowerCase().endsWith("ms") ? val : val * 1000;
    }
  }
  const m = /retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i.exec(String(rawText || ""));
  if (m && (m[1] || m[2] || m[3])) {
    const sec = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
    if (sec > 0) return sec * 1000;
  }
  return null;
}

/** Parses a standard HTTP `Retry-After` header (seconds or HTTP-date) into ms. */
export function parseRetryAfterHeaderMs(headerValue, now = Date.now()) {
  const raw = String(headerValue || "").trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = parseFloat(raw);
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - now;
    return diff > 0 ? diff : null;
  }
  return null;
}

/**
 * Determines whether a Gemini HTTP failure should be automatically retried.
 * Excludes non-transient codes, paid-only `limit: 0` errors, and daily quota limits.
 * @param {number} status
 * @param {string} [rawText]
 * @returns {boolean}
 */
export function isRetryableGeminiStatus(status, rawText = "") {
  if (!GEMINI_RETRY_STATUSES.has(status)) return false;
  if (status === 429) {
    if (isPaidPlanLimitZeroText(rawText) || isDailyQuotaText(rawText)) return false;
  }
  return true;
}

/**
 * Computes the backoff wait before retry `attempt` (0-indexed: 0 => 2s, 1 => 4s, 2 => 8s).
 * Applies ±20% jitter and clamps to `maxDelayMs`. A server `retryAfterMs` is honoured up to `hintMaxMs`.
 * @param {number} attempt
 * @param {{ retryAfterMs?: number|null, maxDelayMs?: number, hintMaxMs?: number, baseMs?: number, random?: () => number }} [opts]
 * @returns {number}
 */
export function computeGeminiRetryDelay(
  attempt,
  {
    retryAfterMs = null,
    maxDelayMs = GEMINI_RETRY_MAX_DELAY_MS,
    baseMs = GEMINI_RETRY_BASE_MS,
    hintMaxMs = maxDelayMs,
    random = Math.random,
  } = {},
) {
  const exp = Math.min(maxDelayMs, baseMs * (2 ** Math.max(0, attempt)));
  const jitterFactor = 0.8 + random() * 0.4;
  let delay = Math.round(Math.min(maxDelayMs, exp * jitterFactor));
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    delay = Math.max(delay, Math.min(hintMaxMs, Math.round(retryAfterMs)));
  }
  return delay;
}

/**
 * Sleeps for `ms`, rejecting immediately with an AbortError if `signal` aborts.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function sleepWithAbort(ms, signal) {
  const abortError = () => signal?.reason || new DOMException("Aborted", "AbortError");
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
