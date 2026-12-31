// =============================================================================
// core/retry-policy.js
// Which failed model requests are retried automatically, and after how long.
// Decides from the structured fields of the error (reason / retryable / code /
// retryAfterMs), never from its Arabic text.
// =============================================================================

import {
  GEMINI_RETRY_STATUSES,
  NON_RETRYABLE_ERROR_CODES,
  computeGeminiRetryDelay,
  isDailyQuotaText,
} from "../../../shared/gemini-retry.js";
import { pick } from "./ui-strings.js";

/** A provider asking for a longer wait than this is left to the user. */
export const AUTO_RETRY_MAX_WAIT_MS = 60_000;

const NEVER_RETRY_REASONS = new Set([
  "daily_quota", "paid_plan", "invalid_key", "platform_key_invalid", "no_credit", "permission_denied", "model_unavailable",
]);

/**
 * @param {object} info error body (JSON response or SSE `error` event)
 * @param {{ status?: number, retryAfterMs?: number|null }} [opts] `status` is absent for stream errors
 */
export function canAutoRetryError(info, { status, retryAfterMs = info?.retryAfterMs } = {}) {
  if (info?.retryable === false || info?.dailyLimit != null) return false;
  if (NEVER_RETRY_REASONS.has(info?.reason) || NON_RETRYABLE_ERROR_CODES.has(info?.code)) return false;
  if (retryAfterMs > AUTO_RETRY_MAX_WAIT_MS) return false;
  if (info?.retryable === true) return true;
  // Older server builds send no flags: fall back to the HTTP status.
  if (!GEMINI_RETRY_STATUSES.has(status)) return false;
  return !(status === 429 && isDailyQuotaText(info?.error));
}

/** Exponential backoff with jitter; the provider's own delay wins when it is longer. */
export function autoRetryDelayMs(attempt, { retryAfterMs, random } = {}) {
  return computeGeminiRetryDelay(attempt, { retryAfterMs, random, hintMaxMs: AUTO_RETRY_MAX_WAIT_MS });
}

/** Arabic counted noun for seconds after «خلال»: 1, 2 (dual), 3–10 (plural), 11+ (singular). */
export function arabicSeconds(n) {
  if (n === 1) return "ثانية واحدة";
  if (n === 2) return "ثانيتين";
  const rest = n % 100;
  return rest >= 3 && rest <= 10 ? `${n} ثوانٍ` : `${n} ثانية`;
}

export function retryCountdownLabel(seconds, lang) {
  return pick({
    ar: `النموذج غير متاح مؤقتًا، إعادة المحاولة خلال ${arabicSeconds(seconds)}...`,
    en: `Model unavailable, retrying in ${seconds} second${seconds === 1 ? "" : "s"}...`,
  }, lang);
}

export function retryingNowLabel(lang) {
  return pick({
    ar: "جارٍ إعادة المحاولة...",
    en: "Retrying now...",
  }, lang);
}

/** Calls `onTick(secondsLeft)` now and whenever the whole second changes; returns the stop function. */
export function startRetryCountdown(delayMs, onTick) {
  const end = Date.now() + delayMs;
  let shown = 0;
  const tick = () => {
    const left = Math.max(1, Math.ceil((end - Date.now()) / 1000));
    if (left === shown) return;
    shown = left;
    onTick(left);
  };
  tick();
  const timer = setInterval(tick, 250);
  return () => clearInterval(timer);
}
