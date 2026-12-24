import test from "node:test";
import assert from "node:assert/strict";
import {
  GEMINI_MAX_RETRIES,
  GEMINI_RETRY_MAX_DELAY_MS,
  computeGeminiRetryDelay,
  isDailyQuotaText,
  isPaidPlanLimitZeroText,
  isRetryableGeminiStatus,
  parseRetryAfterHeaderMs,
  parseRetryAfterMs,
  sleepWithAbort,
} from "../public/src/shared/gemini-retry.js";
import { getNextKey } from "../api/ai-agent/_keyPool.js";
import { BOT_RETRY_MIN_HEADROOM_MS, fetchGeminiWithRetry } from "../api/ai-agent/_geminiBotRetry.js";

test("classifies retryable vs non-retryable Gemini statuses", () => {
  for (const s of [429, 500, 502, 503, 529]) {
    assert.equal(isRetryableGeminiStatus(s, "temporarily unavailable"), true, `status ${s}`);
  }
  for (const s of [400, 401, 402, 403, 404]) {
    assert.equal(isRetryableGeminiStatus(s, "error"), false, `status ${s}`);
  }
  assert.equal(isRetryableGeminiStatus(429, "Quota exceeded: limit: 0, model: gemini-4-argon"), false);
  assert.equal(isRetryableGeminiStatus(429, "Quota exceeded PerDay limit"), false);
  assert.equal(isRetryableGeminiStatus(429, "Daily quota reached"), false);
  assert.equal(isPaidPlanLimitZeroText("limit: 0"), true);
  assert.equal(isPaidPlanLimitZeroText("limit: 10"), false);
  assert.equal(isDailyQuotaText("GenerateRequestsPerDay"), true);
});

test("parses RetryInfo, message text, and Retry-After headers", () => {
  const bodySec = { error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "3.5s" }] } };
  assert.equal(parseRetryAfterMs(bodySec, ""), 3500);
  const bodyMs = { error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "750ms" }] } };
  assert.equal(parseRetryAfterMs(bodyMs, ""), 750);
  assert.equal(parseRetryAfterMs(null, "Please retry in 4.2s."), 4200);
  assert.equal(parseRetryAfterMs(null, "Please retry in 1m2s."), 62_000);
  assert.equal(parseRetryAfterMs(null, "unknown error"), null);
  assert.equal(parseRetryAfterHeaderMs("5"), 5000);
  const futureDate = new Date(1_000_000 + 6000).toUTCString();
  assert.equal(parseRetryAfterHeaderMs(futureDate, 1_000_000), 6000);
  assert.equal(parseRetryAfterHeaderMs("", 1_000_000), null);
});

test("computes exponential backoff with jitter and cap", () => {
  assert.equal(computeGeminiRetryDelay(0, { random: () => 0.5 }), 2000);
  assert.equal(computeGeminiRetryDelay(1, { random: () => 0.5 }), 4000);
  assert.equal(computeGeminiRetryDelay(2, { random: () => 0.5 }), 8000);
  assert.equal(computeGeminiRetryDelay(0, { random: () => 0 }), 1600);
  assert.equal(computeGeminiRetryDelay(0, { random: () => 1 }), 2400);
  assert.equal(computeGeminiRetryDelay(0, { retryAfterMs: 6500, random: () => 0.5 }), 6500);
  assert.equal(computeGeminiRetryDelay(0, { retryAfterMs: 45_000, random: () => 0.5 }), GEMINI_RETRY_MAX_DELAY_MS);
  assert.equal(computeGeminiRetryDelay(10, { random: () => 1 }), GEMINI_RETRY_MAX_DELAY_MS);
});

test("sleepWithAbort resolves normally and aborts immediately", async () => {
  await sleepWithAbort(5);
  const controller = new AbortController();
  const pending = sleepWithAbort(5000, controller.signal);
  controller.abort();
  await assert.rejects(pending, (err) => err?.name === "AbortError");
});

test("getNextKey rotates keys immediately when given an offset", () => {
  const prev = process.env.AI_AGENT_GOOGLE_KEYS;
  process.env.AI_AGENT_GOOGLE_KEYS = "k1,k2,k3";
  try {
    const first = getNextKey("google", 0);
    const second = getNextKey("google", 1);
    const third = getNextKey("google", 2);
    assert.equal(first.poolSize, 3);
    assert.equal(new Set([first.key, second.key, third.key]).size, 3);
    assert.equal(getNextKey("google", 3).key, first.key);
  } finally {
    if (prev === undefined) delete process.env.AI_AGENT_GOOGLE_KEYS;
    else process.env.AI_AGENT_GOOGLE_KEYS = prev;
  }
});

test("bot fetchGeminiWithRetry retries 503 and short 429 with rotating keys", async () => {
  const usedKeys = [];
  const delays = [];
  let calls = 0;
  const result = await fetchGeminiWithRetry({
    model: "gemini-flash-lite-latest",
    body: { contents: [] },
    getKey: (offset) => `key-${offset}`,
    startedAt: 0,
    timeBudgetMs: 45_000,
    random: () => 0.5,
    now: () => 0,
    sleep: async (ms) => { delays.push(ms); },
    fetchImpl: async (_url, init) => {
      usedKeys.push(init.headers["x-goog-api-key"]);
      calls++;
      if (calls === 1) return new Response("overloaded", { status: 503 });
      if (calls === 2) return new Response("rate limit", { status: 429 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }), { status: 200 });
    },
  });
  assert.equal(result.res.ok, true);
  assert.equal(result.data.candidates[0].content.parts[0].text, "ok");
  assert.deepEqual(usedKeys, ["key-0", "key-1", "key-2"]);
  assert.deepEqual(delays, [2000, 4000]);
});

test("bot fetchGeminiWithRetry stops on non-retryable 429 and tight time budget", async () => {
  let calls = 0;
  const nonRetry = await fetchGeminiWithRetry({
    model: "gemini-flash-lite-latest",
    body: { contents: [] },
    getKey: () => "key-0",
    startedAt: 0,
    timeBudgetMs: 45_000,
    sleep: async () => { throw new Error("should not sleep"); },
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "Quota exceeded limit: 0" } }), { status: 429 });
    },
  });
  assert.equal(calls, 1);
  assert.equal(nonRetry.res.status, 429);

  let budgetCalls = 0;
  const tight = await fetchGeminiWithRetry({
    model: "gemini-flash-lite-latest",
    body: { contents: [] },
    getKey: () => "key-0",
    startedAt: 0,
    timeBudgetMs: BOT_RETRY_MIN_HEADROOM_MS + 1000,
    maxRetries: GEMINI_MAX_RETRIES,
    random: () => 0.5,
    now: () => 0,
    sleep: async () => { throw new Error("should not sleep past budget"); },
    fetchImpl: async () => {
      budgetCalls++;
      return new Response("unavailable", { status: 503 });
    },
  });
  assert.equal(budgetCalls, 1);
  assert.equal(tight.res.status, 503);
});
