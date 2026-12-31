import test from "node:test";
import assert from "node:assert/strict";
import { readSse } from "../public/src/components/ai-agent/core/sse.js";
import { callProvider } from "../api/ai-agent/_providerClients.js";
import handler from "../api/ai-agent/chat.js";
import { runAgentLoop } from "../public/src/components/ai-agent/core/agent-loop.js";
import { canAutoRetryError, autoRetryDelayMs, arabicSeconds, startRetryCountdown } from "../public/src/components/ai-agent/core/retry-policy.js";
import { describeProviderError } from "../api/ai-agent/_providerErrors.js";
import { resolvePlatformModelId, resolveModelId, resolveEffort, getModelMeta, DEFAULT_MODELS, OWN_KEY_DEFAULT_MODELS } from "../public/src/shared/ai-models.js";
import { GEMINI_MAX_RETRIES, GEMINI_RETRY_MAX_DELAY_MS, computeGeminiRetryDelay, isDailyQuotaText, isPaidPlanLimitZeroText, isRetryableGeminiStatus, parseRetryAfterHeaderMs, parseRetryAfterMs, sleepWithAbort } from "../public/src/shared/gemini-retry.js";
import { getNextKey } from "../api/ai-agent/_keyPool.js";
import { BOT_RETRY_MIN_HEADROOM_MS, fetchGeminiWithRetry } from "../api/ai-agent/_geminiBotRetry.js";

// ── ai-agent-sse ──
{
function byteStream(text) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
}

test("SSE parser handles every byte boundary, CRLF, comments, multi-line data and Arabic UTF-8", async () => {
  const events = await readSse(byteStream(": keepalive\r\nevent: text\r\ndata: مرح\r\ndata: با\r\n\r\nevent: done\ndata: {}\n\n"));
  assert.deepEqual(events, [
    { event: "text", data: "مرح\nبا" },
    { event: "done", data: "{}" },
  ]);
});

test("SSE parser flushes a final event without a trailing blank line", async () => {
  assert.deepEqual(await readSse(byteStream("event: error\ndata: {\"error\":\"x\"}")), [
    { event: "error", data: "{\"error\":\"x\"}" },
  ]);
});
}

// ── ai-agent-provider-stream ──
{
const encoder = new TextEncoder();
function sseResponse(events) {
  const bytes = encoder.encode(events.map(([name, value]) => `${name ? `event: ${name}\n` : ""}data: ${JSON.stringify(value)}\n\n`).join(""));
  const chunks = [...bytes].map((byte) => Uint8Array.of(byte));
  return new Response(new ReadableStream({ start(c) { chunks.forEach((part) => c.enqueue(part)); c.close(); } }), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}
const originalFetch = globalThis.fetch;
const capture = async (response, assertion) => {
  let request;
  globalThis.fetch = async (url, init) => { request = { url: String(url), init }; return response; };
  try {
    const events = [];
    const result = await callProvider("google", "key", [{ role: "user", content: "go" }], "", [], undefined, undefined, {
      onOpen() {}, onEvent(event) { events.push(event); },
    });
    assertion(request, result, events);
  } finally { globalThis.fetch = originalFetch; }
};

test("Gemini stream assembles Arabic text and multiple complete tool calls", async () => {
  await capture(sseResponse([["", { candidates: [{ content: { parts: [{ text: "مر" }, { text: "حباً" }, { functionCall: { name: "search_library", args: { query: "a" } }, thoughtSignature: "sig" }, { functionCall: { name: "search_library", args: { query: "b" } } }] } }] }]]), (request, result, events) => {
    assert.match(request.url, /:streamGenerateContent\?alt=sse$/);
    assert.ok(!request.url.includes("key="), "API key must not be in the URL");
    assert.equal(request.init.headers["x-goog-api-key"], "key");
    assert.equal(result.text, "مرحباً");
    assert.equal(result.toolCalls.length, 2);
    assert.equal(result.toolCalls[0].thoughtSignature, "sig");
    assert.equal(events.filter((e) => e.type === "toolCall").length, 2);
  });
});

test("DeepSeek stream assembles indexed fragmented tool arguments", async () => {
  let request;
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(init.body);
    return sseResponse([
      ["", { choices: [{ delta: { content: "Hi", tool_calls: [{ index: 0, id: "c1", function: { name: "search_", arguments: "{\"query\":" } }] } }] }],
      ["", { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "library", arguments: "\"x\"}" } }, { index: 1, id: "c2", function: { name: "parse_item_info", arguments: "{}" } }] } }] }],
      ["", "[DONE]"],
    ]);
  };
  try {
    const result = await callProvider("deepseek", "key", [{ role: "user", content: "go" }], "", [], undefined, undefined, { onOpen() {}, onEvent() {} });
    assert.equal(request.stream, true);
    assert.equal(result.text, "Hi");
    assert.deepEqual(result.toolCalls.map((c) => c.name), ["search_library", "parse_item_info"]);
    assert.deepEqual(result.toolCalls[0].input, { query: "x" });
  } finally { globalThis.fetch = originalFetch; }
});

test("Claude stream joins JSON deltas and returns text and thinking", async () => {
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.equal(request.stream, true);
    return sseResponse([
      ["content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } }],
      ["content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "reason" } }],
      ["content_block_start", { index: 1, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { index: 1, delta: { type: "text_delta", text: "Hello" } }],
      ["content_block_start", { index: 2, content_block: { type: "tool_use", id: "tc", name: "edit_item", input: {} } }],
      ["content_block_delta", { index: 2, delta: { type: "input_json_delta", partial_json: "{\"target" } }],
      ["content_block_delta", { index: 2, delta: { type: "input_json_delta", partial_json: "Title\":\"Q\"}" } }],
      ["content_block_stop", { index: 2 }],
    ]);
  };
  try {
    const result = await callProvider("claude", "key", [{ role: "user", content: "go" }], "", [], undefined, undefined, { onOpen() {}, onEvent() {} });
    assert.equal(result.text, "Hello");
    assert.equal(result.thinking, "reason");
    assert.deepEqual(result.toolCalls, [{ id: "tc", name: "edit_item", input: { targetTitle: "Q" } }]);
  } finally { globalThis.fetch = originalFetch; }
});

test("provider errors before stream open keep upstream status for JSON mapping", async () => {
  globalThis.fetch = async () => new Response("busy", { status: 429 });
  try {
    await assert.rejects(
      callProvider("google", "key", [{ role: "user", content: "go" }], "", [], undefined, undefined, { onEvent() {} }),
      (error) => error.upstreamStatus === 429,
    );
  } finally { globalThis.fetch = originalFetch; }
});

test("Claude raises max_tokens and marks system prompt and last tool for caching", async () => {
  let request;
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(init.body);
    return sseResponse([
      ["content_block_start", { index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { index: 0, delta: { type: "text_delta", text: "ok" } }],
      ["content_block_stop", { index: 0 }],
    ]);
  };
  try {
    const tools = [
      { name: "tool_a", description: "A", input_schema: { type: "object", properties: {} } },
      { name: "tool_b", description: "B", input_schema: { type: "object", properties: {} } },
    ];
    await callProvider("claude", "key", [{ role: "user", content: "go" }], "System prompt", tools, undefined, undefined, { onOpen() {}, onEvent() {} });
    assert.ok(request.max_tokens >= 8192);
    assert.deepEqual(request.system, [{ type: "text", text: "System prompt", cache_control: { type: "ephemeral" } }]);
    assert.equal(request.tools[0].cache_control, undefined);
    assert.deepEqual(request.tools[1].cache_control, { type: "ephemeral" });
  } finally { globalThis.fetch = originalFetch; }
});

test("Claude throws instead of silently returning {} when tool JSON is truncated", async () => {
  globalThis.fetch = async () => sseResponse([
    ["content_block_start", { index: 0, content_block: { type: "tool_use", id: "tc", name: "create_quiz", input: {} } }],
    ["content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: "{\"title\":\"Cut" } }],
    ["content_block_stop", { index: 0 }],
    ["message_delta", { delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 8192 } }],
  ]);
  try {
    await assert.rejects(
      callProvider("claude", "key", [{ role: "user", content: "go" }], "", [], undefined, undefined, { onOpen() {}, onEvent() {} }),
      (error) => error.code === "TOOL_JSON_TRUNCATED" && /create_quiz/.test(error.message),
    );
  } finally { globalThis.fetch = originalFetch; }
});
}

// ── ai-agent-chat-stream ──
{
function responseStub() {
  return {
    statusCode: 200, headers: {}, chunks: [], ended: false, jsonBody: undefined,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    flushHeaders() { this.flushed = true; },
    write(chunk) { this.chunks.push(String(chunk)); return true; },
    end() { this.ended = true; return this; },
    json(body) { this.jsonBody = body; this.ended = true; return this; },
    on() {},
  };
}

function makeRequest(ownKey) {
  return {
    method: "POST", headers: { "x-forwarded-for": "198.51.100.20" },
    body: { provider: "google", messages: [{ role: "user", content: "hello" }], useOwnKey: true, ownKey, stream: true },
  };
}

test("chat route emits SSE headers, deltas and one final full-result event", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "hello" }] } }] })}\n\n`));
      controller.close();
    },
  }), { status: 200 });
  try {
    const res = responseStub();
    await handler(makeRequest(`test-key-${Date.now()}-ok`), res);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers["content-type"], /text\/event-stream/);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.ended, true);
    assert.match(res.chunks.join(""), /event: text/);
    assert.match(res.chunks.join(""), /event: done/);
    assert.deepEqual(JSON.parse(res.chunks.join("").match(/event: done\ndata: (.+)\n/)[1]), { text: "hello" });
  } finally { globalThis.fetch = originalFetch; }
});

test("upstream failure before stream open remains a normal mapped JSON error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("busy", { status: 429 });
  try {
    const res = responseStub();
    await handler(makeRequest(`test-key-${Date.now()}-429`), res);
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["content-type"], undefined);
    assert.equal(res.chunks.length, 0);
    assert.equal(res.jsonBody.transient, true);
  } finally { globalThis.fetch = originalFetch; }
});
}

// ── ai-agent-loop-stream ──
{
function eventStream(events) {
  const body = events.map(([name, value]) => `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`).join("");
  return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } }), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

test("agent loop consumes SSE text and complete tool calls and keeps the final answer", async () => {
  const original = globalThis.fetch;
  const requests = [];
  let count = 0;
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    count++;
    if (count === 1) return eventStream([
      ["text", { delta: "مرحباً" }],
      ["toolCall", { id: "search1", name: "search_library", input: { query: "x" } }],
      ["done", { text: "مرحباً", toolCalls: [{ id: "search1", name: "search_library", input: { query: "x" } }] }],
    ]);
    return eventStream([["text", { delta: "تم" }], ["done", { text: "تم" }]]);
  };
  try {
    const history = [{ role: "user", content: "ابحث" }];
    const updates = [];
    const result = await runAgentLoop({
      history, systemPrompt: "sys", provider: "google", apiUrl: (path) => path,
      signal: new AbortController().signal,
      executeToolCall: async () => "found",
      onAssistantStream: (partial) => updates.push(partial),
    });
    assert.equal(result.success, true);
    assert.deepEqual(history.filter((m) => m.role === "assistant").map((m) => m.content), ["مرحباً", "تم"]);
    assert.equal(history.find((m) => m.role === "tool").content, "found");
    assert.equal(requests[0].stream, true);
    assert.equal(requests[0].turnId, requests[1].turnId);
    assert.equal(updates.at(-1).text, "تم");
  } finally { globalThis.fetch = original; }
});
}

// ── ai-agent-retry ──
{
function jsonRes(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function sseRes(events) {
  const body = events.map(([name, value]) => `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`).join("");
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  }), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

test("Gemini retries transient 503, 429, and network failures using the same turnId", async () => {
  const original = globalThis.fetch;
  const turnIds = [];
  const steps = [];
  const delays = [];
  let calls = 0;

  globalThis.fetch = async (_url, init) => {
    turnIds.push(JSON.parse(init.body).turnId);
    calls++;
    if (calls === 1) throw new TypeError("Failed to fetch");
    if (calls === 2) return jsonRes({ error: "overloaded", transient: true, retryable: true }, 503);
    if (calls === 3) return jsonRes({ error: "busy", transient: true, retryable: true, retryAfterMs: 3200 }, 429);
    return sseRes([["text", { delta: "أهلاً" }], ["done", { text: "أهلاً" }]]);
  };

  try {
    const history = [{ role: "user", content: "مرحباً" }];
    const result = await runAgentLoop({
      history,
      systemPrompt: "sys",
      provider: "google",
      apiUrl: (p) => p,
      signal: new AbortController().signal,
      executeToolCall: async () => "",
      onStepChange: (info) => steps.push(info),
      retrySleep: async (ms) => { delays.push(ms); },
      retryRandom: () => 0.5,
    });
    assert.equal(result.success, true);
    assert.equal(calls, 4);
    assert.equal(new Set(turnIds).size, 1);
    assert.deepEqual(delays, [2000, 4000, 8000]);
    const retrySteps = steps.filter((s) => s.kind === "retrying");
    assert.deepEqual(retrySteps.map((s) => s.step), ["1/3", "1/3", "2/3", "2/3", "3/3", "3/3"]);
    assert.equal(retrySteps[1].label, "جارٍ إعادة المحاولة...");
  } finally {
    globalThis.fetch = original;
  }
});

test("Gemini stops after 3 retries and surfaces transient error for manual retry", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonRes({ error: "still down", transient: true, retryable: true }, 503);
  };
  try {
    const result = await runAgentLoop({
      history: [{ role: "user", content: "hi" }],
      systemPrompt: "sys",
      provider: "google",
      apiUrl: (p) => p,
      signal: new AbortController().signal,
      executeToolCall: async () => "",
      retrySleep: async () => {},
      retryRandom: () => 0.5,
    });
    assert.equal(calls, 4);
    assert.equal(result.success, false);
    assert.equal(result.transient, true);
    assert.equal(result.error, "still down");
  } finally {
    globalThis.fetch = original;
  }
});

test("auto-retries temporary errors for non-Google providers too", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonRes({ error: "overloaded", transient: true, retryable: true }, 503);
  };
  try {
    const result = await runAgentLoop({
      history: [{ role: "user", content: "hi" }],
      systemPrompt: "sys",
      provider: "claude",
      apiUrl: (p) => p,
      signal: new AbortController().signal,
      executeToolCall: async () => "",
      retrySleep: async () => {},
    });
    assert.equal(calls, 4);
    assert.equal(result.success, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("does not auto-retry non-retryable 429s (paid-only, daily quota, platform cap) or 401", async () => {
  const original = globalThis.fetch;
  const cases = [
    { status: 429, body: { error: "paid only", code: "model_needs_paid_plan" } },
    { status: 429, body: { error: "وصل مفتاحك إلى حدّه اليومي", code: "rate_limited", transient: true, retryable: false } },
    { status: 429, body: { error: "daily limit", dailyLimit: 15, usageCount: 15 } },
    { status: 401, body: { error: "bad key", code: "invalid_key" } },
  ];
  try {
    for (const c of cases) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return jsonRes(c.body, c.status);
      };
      const result = await runAgentLoop({
        history: [{ role: "user", content: "hi" }],
        systemPrompt: "sys",
        provider: "google",
        apiUrl: (p) => p,
        signal: new AbortController().signal,
        executeToolCall: async () => "",
        retrySleep: async () => { throw new Error("should not sleep"); },
      });
      assert.equal(calls, 1, `expected no retry for ${JSON.stringify(c.body)}`);
      assert.equal(result.success, false);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("does not auto-retry SSE error after partial output was streamed", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return sseRes([
      ["text", { delta: "جزء" }],
      ["error", { error: "overloaded", transient: true, retryable: true }],
    ]);
  };
  try {
    const history = [{ role: "user", content: "hi" }];
    const result = await runAgentLoop({
      history,
      systemPrompt: "sys",
      provider: "google",
      apiUrl: (p) => p,
      signal: new AbortController().signal,
      executeToolCall: async () => "",
      retrySleep: async () => { throw new Error("should not retry partial stream"); },
    });
    assert.equal(calls, 1);
    assert.equal(result.success, false);
    assert.equal(history.at(-1).content, "جزء");
  } finally {
    globalThis.fetch = original;
  }
});

test("cancels immediately when aborted during retry backoff", async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonRes({ error: "busy", transient: true, retryable: true }, 503);
  };
  try {
    const result = await runAgentLoop({
      history: [{ role: "user", content: "hi" }],
      systemPrompt: "sys",
      provider: "google",
      apiUrl: (p) => p,
      signal: controller.signal,
      executeToolCall: async () => "",
      retrySleep: async (_ms, sig) => {
        controller.abort();
        if (sig.aborted) throw new DOMException("Aborted", "AbortError");
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.aborted, true);
    assert.equal(result.success, false);
  } finally {
    globalThis.fetch = original;
  }
});
}

// ── ai-agent-retry-policy ──
{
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
}

// ── ai-agent-models-errors ──
{
test("platform keys only honor free-tier models; legacy ids are mapped", () => {
  assert.equal(resolvePlatformModelId("google", "gemini-helium"), "gemini-helium");
  assert.equal(resolvePlatformModelId("google", "gemini-4-hydrogen"), "gemini-helium");
  assert.equal(resolvePlatformModelId("google", "gemini-4-argon"), DEFAULT_MODELS.google);
  assert.equal(resolvePlatformModelId("google", "bogus"), DEFAULT_MODELS.google);
  assert.equal(getModelMeta("google", "gemini-3.8-flash").id, "gemini-helium");
  assert.equal(getModelMeta("google", "gemini-4-hydrogen").id, "gemini-helium");
  assert.equal(resolveModelId("google", "", OWN_KEY_DEFAULT_MODELS.google), "gemini-4-argon");
});

test("thinking level is only sent when the model supports it", () => {
  assert.equal(resolveEffort("google", "gemini-helium", "xhigh"), "xhigh");
  assert.equal(resolveEffort("google", "gemini-4-hydrogen", "xhigh"), "xhigh");
  assert.equal(resolveEffort("google", "gemini-4-argon", "xhigh"), "");
  assert.equal(resolveEffort("google", "gemini-flash-lite-latest", "high"), "");
});

test("a paid-only Gemini model on a free own key gets a plain explanation + debug text", () => {
  const body = { error: { code: 429, message: "Quota exceeded ... limit: 0, model: gemini-4-argon", status: "RESOURCE_EXHAUSTED" } };
  const err = Object.assign(new Error(`Google AI Studio error (429): ${JSON.stringify(body)}`), { upstreamStatus: 429 });
  const out = describeProviderError(err, { provider: "google", model: "gemini-4-argon", ownKey: true });
  assert.equal(out.code, "model_needs_paid_plan");
  assert.equal(out.retryable, false);
  assert.match(out.message, /الخطة المجانية/);
  assert.match(out.debug, /RESOURCE_EXHAUSTED/);
});

test("describeProviderError marks short-term 429 and 5xx as retryable, daily 429 as non-retryable", () => {
  const burstBody = { error: { code: 429, message: "Too many requests", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "3s" }] } };
  const burstErr = Object.assign(new Error(`Google AI Studio error (429): ${JSON.stringify(burstBody)}`), { upstreamStatus: 429 });
  const burstOut = describeProviderError(burstErr, { provider: "google", model: "gemini-helium", ownKey: true });
  assert.equal(burstOut.retryable, true);
  assert.equal(burstOut.retryAfterMs, 3000);

  const dailyErr = Object.assign(new Error('Google AI Studio error (429): {"error":{"message":"Quota exceeded PerDay"}}'), { upstreamStatus: 429 });
  const dailyOut = describeProviderError(dailyErr, { provider: "google", model: "gemini-helium", ownKey: true });
  assert.equal(dailyOut.retryable, false);
  assert.equal(dailyOut.retryAfterMs, undefined);

  const poolDailyOut = describeProviderError(dailyErr, { provider: "google", model: "gemini-flash-lite-latest", ownKey: false });
  assert.equal(poolDailyOut.retryable, false);

  for (const status of [500, 503, 529]) {
    const err = Object.assign(new Error(`Google AI Studio error (${status}): overloaded`), { upstreamStatus: status });
    const out = describeProviderError(err, { provider: "google", model: "gemini-helium", ownKey: true });
    assert.equal(out.retryable, true, `status ${status}`);
  }
});

test("keys are redacted from debug text and unknown errors are left alone", () => {
  const err = Object.assign(new Error('Google AI Studio error (400): {"error":{"message":"API key not valid key=AIzaSyA1234567890123456789012"}}'), { upstreamStatus: 400 });
  const out = describeProviderError(err, { provider: "google", model: "gemini-helium", ownKey: true });
  assert.ok(!out.debug.includes("AIzaSyA1234567890123456789012"));
  const weird = Object.assign(new Error("Claude error (400): {}"), { upstreamStatus: 400 });
  assert.equal(describeProviderError(weird, { provider: "claude", model: "x", ownKey: true }), null);
});
}

// ── gemini-retry ──
{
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
}
