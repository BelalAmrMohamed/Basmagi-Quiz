// =============================================================================
// api/ai-agent/_geminiBotRetry.js
// Server-side auto-retry helper for Gemini HTTP calls made by bot.js
// (Telegram + WhatsApp webhooks). Uses the shared retry policy from
// public/src/shared/gemini-retry.js while bounding total wait time inside the
// serverless time budget and rotating platform keys immediately on each retry.
// =============================================================================

import {
  GEMINI_MAX_RETRIES,
  computeGeminiRetryDelay,
  isRetryableGeminiStatus,
  parseRetryAfterHeaderMs,
  parseRetryAfterMs,
  sleepWithAbort,
} from "../../public/src/shared/gemini-retry.js";

/** Minimum time left in the budget after sleeping so the retry request can finish. */
export const BOT_RETRY_MIN_HEADROOM_MS = 4000;

function parseErrorJson(rawText) {
  const start = rawText.indexOf("{");
  if (start === -1) return null;
  try { return JSON.parse(rawText.slice(start)); } catch { return null; }
}

/**
 * Calls a Gemini endpoint with up to `maxRetries` automatic retries for
 * transient overload/network errors and short-term 429 rate limits.
 *
 * @param {object} opts
 * @param {string} opts.model
 * @param {object} opts.body
 * @param {(offset: number) => string|null} opts.getKey
 * @param {number} [opts.startedAt=Date.now()]
 * @param {number} [opts.timeBudgetMs=45000]
 * @param {number} [opts.maxRetries=GEMINI_MAX_RETRIES]
 * @param {typeof fetch} [opts.fetchImpl=fetch]
 * @param {(ms: number) => Promise<void>} [opts.sleep=sleepWithAbort]
 * @param {() => number} [opts.now=Date.now]
 * @param {() => number} [opts.random=Math.random]
 * @returns {Promise<{ res: Response, data: object|null, errText?: string }>}
 */
export async function fetchGeminiWithRetry({
  model,
  body,
  getKey,
  startedAt = Date.now(),
  timeBudgetMs = 45_000,
  maxRetries = GEMINI_MAX_RETRIES,
  fetchImpl = fetch,
  sleep = sleepWithAbort,
  now = Date.now,
  random = Math.random,
}) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const payload = JSON.stringify(body);
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const key = getKey(attempt);
    if (!key) throw new Error("No Google API keys configured");

    let res;
    let errText = "";
    let retryAfterMs = null;
    let retryable = false;

    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: payload,
      });

      if (res.ok) {
        const data = await res.json();
        return { res, data };
      }

      errText = await res.text().catch(() => "");
      const parsedBody = parseErrorJson(errText);
      retryAfterMs = parseRetryAfterMs(parsedBody, errText) ?? parseRetryAfterHeaderMs(res.headers?.get?.("retry-after"), now());
      retryable = isRetryableGeminiStatus(res.status, errText);
      lastError = new Error(`Gemini ${model} error (${res.status}): ${errText}`);
      lastError.upstreamStatus = res.status;

      if (!retryable || attempt >= maxRetries) {
        return { res, data: null, errText, error: lastError };
      }
    } catch (networkErr) {
      lastError = networkErr;
      if (attempt >= maxRetries) {
        throw lastError;
      }
      retryable = true;
    }

    const delayMs = computeGeminiRetryDelay(attempt, { retryAfterMs, random });
    const remainingMs = timeBudgetMs - (now() - startedAt);
    if (remainingMs - delayMs < BOT_RETRY_MIN_HEADROOM_MS) {
      if (res) return { res, data: null, errText, error: lastError };
      throw lastError;
    }

    console.warn(
      `[bot] Gemini ${model} attempt ${attempt + 1}/${maxRetries + 1} failed (${res ? res.status : lastError?.message}), retrying in ${Math.round(delayMs)}ms...`,
    );
    await sleep(delayMs);
  }

  throw lastError || new Error(`Gemini ${model} failed`);
}
