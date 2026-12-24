import test from "node:test";
import assert from "node:assert/strict";
import { resolvePlatformModelId, resolveModelId, resolveEffort, getModelMeta, DEFAULT_MODELS, OWN_KEY_DEFAULT_MODELS } from "../public/src/shared/ai-models.js";
import { describeProviderError } from "../api/ai-agent/_providerErrors.js";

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
