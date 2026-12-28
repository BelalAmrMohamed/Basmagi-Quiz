import test from "node:test";
import assert from "node:assert/strict";
import { canAutoRetryError, autoRetryDelayMs, arabicSeconds, startRetryCountdown } from "../public/src/components/ai-agent/core/retry-policy.js";
import { runAgentLoop } from "../public/src/components/ai-agent/core/agent-loop.js";
import { describeProviderError } from "../api/ai-agent/_providerErrors.js";

const describe = (status, body) => describeProviderError(
  Object.assign(new Error(`Google AI Studio error (${status}): ${JSON.stringify(body)}`), { upstreamStatus: status }),
  { provider: "google", model: "gemini-helium", ownKey: true },
);
const sse = (events) => new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(""),
  { headers: { "content-type": "text/event-stream" } });

async function run(responses, extra = {}) {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => responses[calls++]();
  try {
    const history = [{ role: "user", content: "hi" }];
    const result = await runAgentLoop({
      history, systemPrompt: "s", provider: "google", apiUrl: (p) => p, signal: new AbortController().signal,
      executeToolCall: async () => "ok", retrySleep: async () => {}, retryRandom: () => 0.5, ...extra,
    });
    return { result, history, calls };
  } finally {
    globalThis.fetch = original;
  }
}

test("provider errors carry reason, retryable and suggestModel", () => {
  const hours = describe(429, { error: { message: "quota", details: [{ "@type": "x.RetryInfo", retryDelay: "10800s" }] } });
  assert.deepEqual([hours.reason, hours.retryable, hours.suggestModel], ["daily_quota", false, true]);
  const minute = describe(429, { error: { message: "slow down" } });
  assert.deepEqual([minute.reason, minute.retryable], ["rate_limit", true]);
  assert.equal(describe(404, {}).reason, "model_unavailable");
  assert.equal(describe(503, {}).reason, "overloaded");
  assert.equal(describe(401, {}).suggestModel, undefined);
});

test("never retries long quota, bad key, unavailable model or a wait over 60s", () => {
  for (const reason of ["daily_quota", "invalid_key", "model_unavailable"]) {
    assert.equal(canAutoRetryError({ reason, retryable: true }, { status: 429 }), false, reason);
  }
  assert.equal(canAutoRetryError({ retryable: true, retryAfterMs: 61_000 }), false);
  assert.equal(canAutoRetryError({ retryable: true, retryAfterMs: 60_000 }), true);
  assert.equal(autoRetryDelayMs(0, { retryAfterMs: 45_000 }), 45_000);
});

test("a stream that fails after thinking only is retried, without keeping the partial", async () => {
  const { result, history, calls } = await run([
    () => sse([["thinking", { delta: "..." }], ["error", { error: "busy", retryable: true }]]),
    () => sse([["done", { text: "تم" }]]),
  ]);
  assert.equal(calls, 2);
  assert.equal(result.success, true);
  assert.deepEqual(history.map((m) => m.content), ["hi", "تم"]);
});

test("a retry after a tool step does not run the tool again", async () => {
  let ran = 0;
  const { result, calls } = await run([
    () => sse([["done", { toolCalls: [{ id: "1", name: "create_folder", input: { name: "a" } }] }]]),
    () => sse([["error", { error: "busy", retryable: true }]]),
    () => sse([["done", { text: "تم" }]]),
  ], { executeToolCall: async () => { ran += 1; return "ok"; } });
  assert.equal(result.success, true);
  assert.equal(calls, 3);
  assert.equal(ran, 1);
});

test("the final failure keeps reason and suggestModel; network failure stays manually retryable", async () => {
  const quota = await run([() => Response.json({ error: "x", reason: "daily_quota", suggestModel: true, retryable: false, transient: true }, { status: 429 })]);
  assert.equal(quota.calls, 1);
  assert.equal(quota.result.suggestModel, true);
  const down = () => { throw new TypeError("Failed to fetch"); };
  const offline = await run([down, down, down, down]);
  assert.equal(offline.calls, 4);
  assert.deepEqual([offline.result.transient, offline.result.reason], [true, "network"]);
});

test("Arabic seconds use the right counted noun", () => {
  assert.deepEqual([1, 2, 3, 10, 11, 60].map(arabicSeconds),
    ["ثانية واحدة", "ثانيتين", "3 ثوانٍ", "10 ثوانٍ", "11 ثانية", "60 ثانية"]);
});

test("the countdown ticks down once a second and stops", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const seen = [];
  const stop = startRetryCountdown(3000, (n) => seen.push(n));
  for (let i = 0; i < 8; i++) t.mock.timers.tick(250);
  assert.deepEqual(seen, [3, 2, 1]);
  stop();
  t.mock.timers.tick(5000);
  assert.deepEqual(seen, [3, 2, 1]);
});
