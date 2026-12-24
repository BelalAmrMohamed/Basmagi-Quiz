# Auto Retry for Gemini Models — Implementation Plan

**Status:** Implemented and tested (2026-12-25)
**Date:** 2026-12-25

## Goal

Automatically retry failed **Gemini** (`provider === "google"`) model calls when the model is temporarily unavailable or briefly rate-limited — matching the automatic retry UX in Google Antigravity — across both the **Web AI Agent** and the **Telegram/WhatsApp bot**, without double-charging quota, duplicating partial replies, or exceeding serverless time limits.

## Decisions (Confirmed)

| Area | Decision |
| --- | --- |
| **Scope** | Gemini only (`provider === "google"`), in both **Web AI Agent** (`chat.js` + `agent-loop.js`) and **Telegram/WhatsApp bot** (`bot.js`). DeepSeek and Claude are unchanged. |
| **Retryable errors** | HTTP `503`, `529`, `500`, `502`, network-level failures (`fetch failed`, DNS/reset), and **short-term** upstream `429` rate limits. |
| **Non-retryable errors** | Paid-only free-key errors (`429` with `limit: 0` / `model_needs_paid_plan`), daily quota exhaustion (`PerDay` / `daily`), platform's own `AI_AGENT_DAILY_LIMIT` `429`, own-key per-IP rate limit `429`, `400`/`401`/`402`/`403`/`404`, and mid-stream failures after partial text/thinking was already emitted. |
| **Retry budget & backoff** | **3 retries** (up to **4 total attempts**). Exponential backoff with jitter: base delays `2s`, `4s`, `8s`, capped at `15s`. Honors upstream `retryDelay` / `retry in …` when finite and `<= 15s` (never exceeds the cap). |
| **Settings & UI** | Always on with fixed defaults (no new Settings toggle). Shows live status in the existing typing indicator (`"جاري إعادة المحاولة (1/3)…"` / `"Retrying (1/3)…"` via `pick()`), immediately cancelable via the Stop button (`AbortSignal`). Keeps the existing error bubble and manual `"إعادة المحاولة"` button after retries are exhausted. |

## Current State (Verified)

- **All 3 Gemini API call sites in the repo:**
  1. `api/ai-agent/_providerClients.js:103` (`callGoogleAIStudio`, invoked by `api/ai-agent/chat.js`)
  2. `api/ai-agent/bot.js:273` (`generateGeminiReplyWithTools`)
  3. `api/ai-agent/bot.js:436` (`processWhatsAppMessage`)
  *(Note: `api/ai-agent/_telegramFiles.js` only builds inline parts and calls Telegram's Bot API — it does not call Gemini directly.)*
- **Error classification (`api/ai-agent/_providerErrors.js`):**
  - `retrySeconds()` parses `RetryInfo.retryDelay` and `retry in …` text, but discards the numeric value after formatting an Arabic wait string.
  - `describeProviderError()` does not expose a `retryable` boolean or `retryAfterMs`, and both daily and short-term `429` errors share `code: "rate_limited"`.
- **Chat handler (`api/ai-agent/chat.js`):**
  - `isTransientUpstreamStatus()` only checks `429 || 503` (missing `500` and `529`).
  - It sets `transient: true` on **all** `429` responses (including `model_needs_paid_plan` and daily quota exhaustion).
  - Network failures return `502` with `networkLevel: true` and no `retryable` flag.
  - Daily quota is charged **once per `turnId`** (`chargeAgentTurn` in `api/ai-agent/_quota.js`), so client-side retries sharing the same `turnId` do not double-charge.
  - Both `chat.js` and `bot.js` have `maxDuration = 60`s and are bundled into Supabase Edge Functions (`supabase/functions/ai-chat/index.ts`, `supabase/functions/ai-bot/index.ts`) via `scripts/build-edge-functions.mjs`.
- **Key pool (`api/ai-agent/_keyPool.js`):**
  - `getNextKey(provider)` buckets `Date.now()` into 3-second windows (`ROTATION_WINDOW_MS = 3000`). Calling it again immediately inside the same 3-second window returns the **exact same key**, so `bot.js`'s current immediate `429` retry does not actually rotate keys.
- **Web client (`public/src/components/ai-agent/`):**
  - `core/agent-loop.js` performs `fetch(apiUrl("/api/ai-agent/chat"))` per step, rethrows network `fetchErr` immediately (line 253), and returns on `!response.ok` or `streamErr` without retrying.
  - `core/turn-runner.js:156` resets tool groups whenever `info?.kind === "thinking"`.
  - `ai-agent-chat.js:1629` renders `typingController.show({ label, kind, step })`, where only `kind === "tool"` swaps to the tool icon.

## Architecture Choice: Client-Side for Web Chat, Server-Side for Bot

- **Web AI Agent retries in `core/agent-loop.js`**, not inside `api/ai-agent/chat.js`:
  - Avoids burning Vercel/Edge `maxDuration = 60`s while sleeping during backoff.
  - Gives the user immediate live retry status and instant cancellation via the Stop button (`AbortSignal`).
  - Covers `fetch()` network drops between browser and backend as well as upstream Gemini errors.
  - Reuses the same `turnId` across attempts so quota is still charged only once per user message.
- **Telegram/WhatsApp bot retries inside `api/ai-agent/bot.js`**:
  - Has no browser client, so retries run server-side bounded by the remaining `TOOL_LOOP_TIME_BUDGET_MS` (`45_000`ms in `api/ai-agent/_botLoop.js`).
  - Uses an explicit key-pool offset so each retry immediately rotates to the next configured platform key.

---

## Step-by-Step Plan

### 1. Create shared pure retry module: `public/src/shared/gemini-retry.js`

Follow the exact same pattern as `public/src/shared/ai-models.js` (pure ES module, zero DOM/Node APIs, imported by browser, Vercel API routes, and esbuild Edge bundles).

Export:
- Constants:
  - `GEMINI_MAX_RETRIES = 3` (4 total attempts: `attempt = 0..3`)
  - `GEMINI_RETRY_BASE_MS = 2000`
  - `GEMINI_RETRY_MAX_DELAY_MS = 15_000`
  - `GEMINI_RETRY_STATUSES = new Set([429, 500, 502, 503, 529])`
- `isDailyQuotaText(text)` — matches `/per day|daily|PerDay/i`.
- `isPaidPlanLimitZeroText(text)` — matches `/limit:\s*0\b/`.
- `parseRetryAfterMs(body, rawText)` — extracts `RetryInfo.retryDelay` or `retry in …` into milliseconds (or `null`).
- `isRetryableGeminiStatus(status, rawText = "")`:
  - Returns `false` if `!GEMINI_RETRY_STATUSES.has(status)`.
  - If `status === 429`: returns `false` when `isPaidPlanLimitZeroText(rawText)` or `isDailyQuotaText(rawText)`.
  - Otherwise returns `true`.
- `computeGeminiRetryDelay(attempt, { retryAfterMs = null, maxDelayMs = GEMINI_RETRY_MAX_DELAY_MS, random = Math.random } = {})`:
  - Exponential base: `Math.min(maxDelayMs, GEMINI_RETRY_BASE_MS * (2 ** attempt))` → `2000`, `4000`, `8000`.
  - Jitter: e.g. `base * (0.8 + random() * 0.4)` (clamped to `maxDelayMs`).
  - If `Number.isFinite(retryAfterMs) && retryAfterMs > 0 && retryAfterMs <= maxDelayMs`, use `Math.max(delay, retryAfterMs)` (wait at least what the server asked for, capped at `maxDelayMs`).
  - If `retryAfterMs > maxDelayMs`, still cap at `maxDelayMs` (wait no longer than `15s` per retry).
- `sleepWithAbort(ms, signal)`:
  - Resolves after `ms`, or rejects immediately with `AbortError` when `signal` aborts (always cleaning up the timer and event listener).

### 2. Expose structured retry metadata in `api/ai-agent/_providerErrors.js`

- Import `isDailyQuotaText`, `isPaidPlanLimitZeroText`, and `parseRetryAfterMs` from `../../public/src/shared/gemini-retry.js` (remove the duplicated local regexes/`retrySeconds`).
- Include `retryable: boolean` and `retryAfterMs: number | null` in the object returned by `describeProviderError()`:
  - `invalid_key`, `platform_key_invalid`, `no_credit`, `permission_denied`, `model_unavailable`, `model_needs_paid_plan`: `retryable: false`.
  - `provider_overloaded` (`500`, `503`, `529`): `retryable: true`.
  - `platform_busy` (`429`, shared pool): `retryable: !isDailyQuotaText(text)`.
  - `rate_limited` (`429`, own key): `retryable: !isDailyQuotaText(text)`.
  - Also pass `retryAfterMs: parseRetryAfterMs(body, raw)` on `429` / `503` / `529` responses.

### 3. Propagate retry metadata in `api/ai-agent/chat.js`

- Expand `isTransientUpstreamStatus(status)` to cover `429`, `500`, `503`, `529`.
- Derive `retryable` explicitly:
  - When `friendly` exists: `retryable = Boolean(friendly.retryable)`.
  - For unrecognised transient upstream status: `retryable = isTransientUpstreamStatus(err.upstreamStatus)`.
  - For `isNetworkLevelFailure(err)`: `retryable = true`.
  - For platform's own `AI_AGENT_DAILY_LIMIT` `429` (line 619) and own-key IP `isRateLimited` `429` (line 542): **omit `retryable` (i.e. non-retryable)**.
- Include `retryable: retryable || undefined` and `retryAfterMs: friendly?.retryAfterMs || undefined` in:
  - Both own-key and platform-key JSON error payloads.
  - Both own-key and platform-key SSE `error` event payloads (`streamState.fail(...)`).
- For `friendly.status === 500 || 529` (now transient), return HTTP `friendly.status` (or `502` if invalid) instead of masking it. Keep `transient` present for backward compatibility with the manual `"إعادة المحاولة"` button.
  - Note: for non-retryable `429` errors like `model_needs_paid_plan`, keep `retryable: undefined` so the client never auto-retries them.

### 4. Support immediate key rotation in `api/ai-agent/_keyPool.js`

- Update `getNextKey(provider, offset = 0)`:
  ```js
  const windowIndex = Math.floor(Date.now() / ROTATION_WINDOW_MS);
  const idx = (windowIndex + offset) % pool.length;
  ```
- Existing callers passing no `offset` behave identically; `bot.js` retries pass `attempt` (`0, 1, 2, 3`) so consecutive attempts hit distinct keys when `poolSize > 1`.

### 5. Add Gemini auto-retry loop in `public/src/components/ai-agent/core/agent-loop.js`

- Update `readChatResponse()` to preserve `retryable` and `retryAfterMs` on errors thrown from SSE `event: error` payloads:
  ```js
  if (payload.retryable) e.retryable = true;
  if (Number.isFinite(payload.retryAfterMs)) e.retryAfterMs = payload.retryAfterMs;
  ```
- Wrap the per-step `fetch` + `readChatResponse` block inside a retry loop (`for (let attempt = 0; ; attempt++)`):
  - Only retry when `provider === "google"` and `attempt < GEMINI_MAX_RETRIES` and `!signal?.aborted`.
  - Check retryability for each failure path:
    1. **`fetch()` rejection** (network drop, offline flap, DNS blip): retryable if `!signal?.aborted && err?.name !== "AbortError"`.
    2. **Non-OK JSON response** (`!response.ok`): retryable if `data.retryable === true`, OR (fallback for older/proxy responses lacking the flag) `GEMINI_RETRY_STATUSES.has(response.status)` **only when** `data.code` is not a non-retryable code (e.g. `model_needs_paid_plan`, `invalid_key`, `platform_key_invalid`, `no_credit`, `permission_denied`, `model_unavailable`) and `data.dailyLimit == null` and `!isDailyQuotaText(data.error)`.
    3. **SSE stream error** (`streamErr`): **only** retryable when `streamErr.retryable === true` AND **no partial output was received** (`!streamErr.partial?.text && !streamErr.partial?.thinking`). If partial text/thinking already streamed, keep existing persist-and-stop behavior.
  - Before sleeping, compute delay via `computeGeminiRetryDelay(attempt, { retryAfterMs })` (also check `Retry-After` HTTP header on `!response.ok` when `data.retryAfterMs` is absent).
  - Emit live retry status via `onStepChange`:
    ```js
    const nextRetry = attempt + 1;
    onStepChange?.({
      label: pick({
        ar: "النموذج غير متاح مؤقتًا، جاري إعادة المحاولة…",
        en: "Model unavailable, retrying…",
      }),
      kind: "retrying",
      step: `${nextRetry}/${GEMINI_MAX_RETRIES}`,
    });
    ```
    *(Optionally allow tests to inject `sleep` and `random` via `params.retrySleep` / `params.retryRandom` so unit tests run instantaneously and deterministically.)*
  - Wait with `await sleepWithAbort(delayMs, signal)`. On abort, return `{ success: false, aborted: true }`.
  - Before retrying the `fetch()`, reset the indicator back to the active step label (`kind: "thinking"`)? No — keep the retry status visible while the retry request is in flight until the server starts responding (so the user sees `"Retrying… 2/3"` instead of flickering back to `"Thinking…"` during a flaky outage). Only clear/replace it when a response arrives, another retry begins, or the turn finishes/fails.
  - On exhausting all 3 retries, return the final `{ success: false, error, debug, transient: true }` so the existing error bubble and manual `"إعادة المحاولة"` button render normally.
  - Because `turnId` is created once per turn outside the retry loop, every retry reuses the same `turnId`.

### 6. Preserve UI state on `kind: "retrying"` in `turn-runner.js` and `ai-agent-chat.js`

- In `public/src/components/ai-agent/core/turn-runner.js:156`:
  - Keep `if (info?.kind === "thinking") ui.resetToolGroup();` as-is — because we emit `kind: "retrying"`, tool groups will **not** be prematurely reset during a retry.
- In `public/src/components/ai-agent/ai-agent-chat.js`:
  - In `resendLastUserTurn` (`onStepChange` around line 1819): check that `thinkingFlow.newStep()` is only called when `info?.kind === "thinking"`, **not** when `info?.kind === "retrying"`.
  - In `typingController.show()` (line 1629): toggle an optional `.ai-agent-typing--retrying` modifier class when `kind === "retrying"` (keeps `TYPING_THINKING_ICON_SVG`, stays compatible with existing styling and the live elapsed timer).

### 7. Add server-side Gemini auto-retry in `api/ai-agent/bot.js`

- Create a small local helper `fetchGeminiWithRetry({ model, body, startedAt, timeBudgetMs, maxRetries = GEMINI_MAX_RETRIES, sleep, getKey })` inside `bot.js` (or `api/ai-agent/_geminiBotRetry.js` if easier to unit-test directly):
  - Loops `attempt = 0..maxRetries`.
  - Picks `const { key } = getNextKey("google", attempt)` so each retry rotates to the next key immediately when multiple keys are configured.
  - On network error or non-OK response:
    - Read error body text and check `isRetryableGeminiStatus(res.status, errText)` (plus `Retry-After` header / `parseRetryAfterMs`).
    - Compute delay via `computeGeminiRetryDelay(attempt, { retryAfterMs })`.
    - Check remaining time budget: `const remainingMs = timeBudgetMs - (Date.now() - startedAt)`. If `attempt >= maxRetries` or `delayMs >= remainingMs` (leave headroom for the actual request, e.g. `remainingMs - delayMs < 4000`), stop retrying and throw the error.
    - Log a concise warning (`[bot] Gemini ${model} attempt ${attempt + 1} failed (${status}), retrying in ${Math.round(delayMs)}ms...`).
    - Sleep `delayMs`, then retry.
  - On `res.ok`, return `{ res, data }` (in `generateGeminiReplyWithTools`, keep the existing check for empty/unusable response parts).
- Use this helper in:
  1. `generateGeminiReplyWithTools()` — replaces the existing single `429` retry block (lines 291–300), passing `startedAt` and `TOOL_LOOP_TIME_BUDGET_MS` (`45_000`ms).
  2. `processWhatsAppMessage()` — replaces the single unretried `fetch()` (lines 439–449), using its own `startedAt = Date.now()` and a conservative `20_000`ms budget.

### 8. Rebuild Edge Functions

- Run `node scripts/build-edge-functions.mjs ai-chat ai-bot` to regenerate:
  - `supabase/functions/ai-chat/index.ts`
  - `supabase/functions/ai-bot/index.ts`
- Note: `public/dist/` is produced by `npm run build:web` (built by Vercel on deploy; git-ignored locally).

### 9. Tests

1. **New `tests/gemini-retry.test.js`** (pure policy tests):
   - Retryable statuses (`503`, `529`, `500`, `502`, short-term `429`) vs non-retryable (`400`, `401`, `403`, `404`, `429` with `limit: 0`, `429` with `PerDay` / `daily`).
   - `parseRetryAfterMs()` for `RetryInfo.retryDelay` (`"3s"`, `"1.5s"`), text (`"Please retry in 4.2s"`), and missing/invalid values.
   - `computeGeminiRetryDelay()` exponential growth (`2s`, `4s`, `8s`), jitter bounds, `15s` cap, and `retryAfterMs` clamping.
   - `sleepWithAbort()` resolves normally and rejects immediately on abort.
   - `getNextKey("google", offset)` rotates across keys within the same 3-second window.
2. **Extend `tests/ai-agent-models-errors.test.js`:**
   - Assert `retryable: true` for `503`/`529`/`500` and short-term `429` (both own-key and shared pool).
   - Assert `retryable: false` for `model_needs_paid_plan`, daily `429`, `401`, `403`, `404`.
   - Assert `retryAfterMs` is populated when `RetryInfo` is present.
3. **New `tests/ai-agent-retry.test.js`** (agent-loop integration tests):
   - Gemini retries on `503`, `502`, `500`, short-term `429`, and `fetch()` network rejection, succeeding on attempt 2/3/4 while sending the **same `turnId`** every time.
   - Stops after 3 retries (4 total attempts) and returns `{ success: false, transient: true, error, debug }`.
   - Does **not** retry non-Gemini providers (`deepseek`, `claude`).
   - Does **not** retry `model_needs_paid_plan`, daily quota `429`, platform `AI_AGENT_DAILY_LIMIT` `429`, or `401`.
   - Does **not** retry SSE errors that already emitted partial `text` or `thinking`.
   - Emits `onStepChange` with `kind: "retrying"` and step `"1/3"`, `"2/3"`, `"3/3"`.
   - Cancels immediately when `AbortController.abort()` fires during retry backoff.
4. **Extend `tests/ai-agent-bot-loop.test.js`** (or test the bot retry helper):
   - Retries on `503` and short-term `429` with key rotation offset.
   - Does not retry `limit: 0` or daily `429`.
   - Stops retrying when remaining `TOOL_LOOP_TIME_BUDGET_MS` is insufficient.

---

## Edge Cases Covered

- **Quota safety:** All retries within a turn share one `turnId`, so `increment_ai_agent_usage_turn` charges only once.
- **No duplicate output:** Mid-stream failures with partial text/thinking never auto-retry.
- **Instant cancellation:** Clicking Stop during the `2s`/`4s`/`8s` wait aborts `sleepWithAbort` immediately and clears the typing indicator.
- **No `thinkingFlow` / tool-group flicker:** Using `kind: "retrying"` prevents `turn-runner.js` and `ai-agent-chat.js` from resetting the active step or tool-card group.
- **Key rotation on single-key pool:** When `pool.length === 1`, `(windowIndex + offset) % 1 === 0` safely returns the single key without error.
- **Long `retryDelay`:** If Google asks to wait e.g. `45s`, delay is capped at `15s` per retry (or skipped entirely if it's a daily quota error).
- **Backward compatibility:** Non-Gemini providers and existing `transient` consumers continue behaving identically.

## Verification Checklist

1. Run targeted & full AI agent tests:
   - `node --test tests/gemini-retry.test.js tests/ai-agent-retry.test.js`
   - `npm run test:ai-agent`
2. Rebuild edge bundles:
   - `node scripts/build-edge-functions.mjs ai-chat ai-bot`
3. Verify no syntax/bundle issues in web build:
   - `npm run build:web`
4. Manual smoke check:
   - Simulate a `503` response on the first 1–2 `/api/ai-agent/chat` requests with Gemini selected → verify indicator shows `"جاري إعادة المحاولة (1/3)…"` / `"Retrying (1/3)…"` (with Stop button active), then recovers cleanly and delivers the reply without charging extra quota.
   - Simulate 4 consecutive `503` responses → verify it stops after 3 retries and shows the error bubble with the manual `"إعادة المحاولة"` button.
   - Click Stop during the backoff wait → verify it stops immediately with no further requests.
   - Confirm DeepSeek/Claude do not auto-retry.
5. **Post-merge deploy step:** Redeploy `ai-chat` and `ai-bot` Supabase Edge Functions (`supabase functions deploy ai-chat --no-verify-jwt`, `supabase functions deploy ai-bot --no-verify-jwt`) if those edge hosts serve live traffic.
