import test from "node:test";
import assert from "node:assert/strict";
import { runAgentLoop } from "../public/src/components/ai-agent/core/agent-loop.js";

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
    assert.deepEqual(retrySteps.map((s) => s.step), ["1/3", "2/3", "3/3"]);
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

test("does not auto-retry non-Google providers", async () => {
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
      retrySleep: async () => { throw new Error("should not retry claude"); },
    });
    assert.equal(calls, 1);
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
