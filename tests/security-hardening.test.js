import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

import { handleAuthError } from "../api/_middleware.js";
import { handleCronPurge } from "../api/_storageGuard.js";
import seoHandler from "../api/seo.js";
import botHandler from "../api/ai-agent/bot.js";
import userProfileHandler from "../api/user-profile.js";

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    getHeader(k) {
      return this.headers[k.toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
  return res;
}

async function withEnv(overrides, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("handleAuthError returns 403 for FORBIDDEN and 401 for UNAUTHORIZED", () => {
  const rForbidden = makeRes();
  assert.equal(handleAuthError(new Error("FORBIDDEN"), rForbidden), true);
  assert.equal(rForbidden.statusCode, 403);

  const rUnauth = makeRes();
  assert.equal(handleAuthError(new Error("UNAUTHORIZED"), rUnauth), true);
  assert.equal(rUnauth.statusCode, 401);
});

test("api/seo.js cron fails closed when CRON_SECRET is unset or wrong", async () => {
  await withEnv({ CRON_SECRET: undefined }, async () => {
    const res = makeRes();
    await seoHandler(
      { method: "GET", query: { type: "cron" }, headers: { "x-vercel-cron": "1" } },
      res,
    );
    assert.equal(res.statusCode, 403);
  });

  await withEnv({ CRON_SECRET: "super-secret-value" }, async () => {
    const resWrong = makeRes();
    await seoHandler(
      {
        method: "GET",
        query: { type: "cron" },
        headers: { authorization: "Bearer wrong", "x-vercel-cron": "1" },
      },
      resWrong,
    );
    assert.equal(resWrong.statusCode, 403);

    const resSameLenWrong = makeRes();
    await seoHandler(
      {
        method: "GET",
        query: { type: "cron" },
        headers: { authorization: "Bearer super-secret-valuX" },
      },
      resSameLenWrong,
    );
    assert.equal(resSameLenWrong.statusCode, 403);
  });
});

test("handleCronPurge fails closed when CRON_SECRET is unset or wrong", async () => {
  const neverCalledDb = {
    from() {
      throw new Error("DB should not be queried on unauthorized cron");
    },
  };
  await withEnv({ CRON_SECRET: undefined }, async () => {
    const res = makeRes();
    await handleCronPurge({ headers: {} }, res, neverCalledDb);
    assert.equal(res.statusCode, 401);
  });

  await withEnv({ CRON_SECRET: "cron-token-123" }, async () => {
    const res = makeRes();
    await handleCronPurge({ headers: { authorization: "Bearer cron-token-999" } }, res, neverCalledDb);
    assert.equal(res.statusCode, 401);
  });
});

test("bot.js GET verification rejects missing env token and mismatched tokens", async () => {
  await withEnv({ WHATSAPP_VERIFY_TOKEN: undefined }, async () => {
    const res = makeRes();
    await botHandler(
      { method: "GET", url: "/api/ai-agent/bot?hub.mode=subscribe&hub.challenge=abc", headers: { host: "example.com" } },
      res,
    );
    assert.equal(res.statusCode, 403);
  });

  await withEnv({ WHATSAPP_VERIFY_TOKEN: "verify-xyz" }, async () => {
    const bad = makeRes();
    await botHandler(
      {
        method: "GET",
        url: "/api/ai-agent/bot?hub.mode=subscribe&hub.verify_token=verify-abc&hub.challenge=abc",
        headers: { host: "example.com" },
      },
      bad,
    );
    assert.equal(bad.statusCode, 403);

    const ok = makeRes();
    await botHandler(
      {
        method: "GET",
        url: "/api/ai-agent/bot?hub.mode=subscribe&hub.verify_token=verify-xyz&hub.challenge=hello",
        headers: { host: "example.com" },
      },
      ok,
    );
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body, "hello");
  });
});

test("bot.js POST verifies Telegram secret token and WhatsApp HMAC-SHA256 when configured", async () => {
  await withEnv({ TELEGRAM_WEBHOOK_SECRET: "tg-secret-42" }, async () => {
    const bad = makeRes();
    await botHandler(
      {
        method: "POST",
        url: "/api/ai-agent/bot?platform=telegram",
        headers: { host: "example.com", "x-telegram-bot-api-secret-token": "wrong" },
        body: { update_id: 1 },
      },
      bad,
    );
    assert.equal(bad.statusCode, 403);

    const ok = makeRes();
    await botHandler(
      {
        method: "POST",
        url: "/api/ai-agent/bot?platform=telegram",
        headers: { host: "example.com", "x-telegram-bot-api-secret-token": "tg-secret-42" },
        body: { update_id: 1 },
      },
      ok,
    );
    assert.equal(ok.statusCode, 200);
  });

  await withEnv({ WHATSAPP_APP_SECRET: "wa-app-secret" }, async () => {
    const raw = JSON.stringify({ object: "ping" });
    const goodSig = `sha256=${createHmac("sha256", "wa-app-secret").update(raw).digest("hex")}`;

    const missing = makeRes();
    await botHandler(
      { method: "POST", url: "/api/ai-agent/bot", headers: { host: "example.com" }, rawBody: Buffer.from(raw) },
      missing,
    );
    assert.equal(missing.statusCode, 403);

    const tampered = makeRes();
    await botHandler(
      {
        method: "POST",
        url: "/api/ai-agent/bot",
        headers: { host: "example.com", "x-hub-signature-256": goodSig },
        rawBody: Buffer.from(JSON.stringify({ object: "tampered" })),
      },
      tampered,
    );
    assert.equal(tampered.statusCode, 403);

    const ok = makeRes();
    await botHandler(
      {
        method: "POST",
        url: "/api/ai-agent/bot",
        headers: { host: "example.com", "x-hub-signature-256": goodSig },
        rawBody: Buffer.from(raw),
      },
      ok,
    );
    assert.equal(ok.statusCode, 200);
  });
});

test("user-profile.js rate-limits identify and sync-progress per IP", async () => {
  await withEnv(
    {
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_KEY: "service-key",
      SUPABASE_ANON_KEY: "anon-key",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    },
    async () => {
      const identifyIp = "198.51.100.10";
      for (let i = 0; i < 20; i += 1) {
        const res = makeRes();
        await userProfileHandler(
          {
            method: "POST",
            query: { action: "identify" },
            headers: { "x-forwarded-for": identifyIp },
            body: { deviceId: "not-a-uuid" },
          },
          res,
        );
        assert.equal(res.statusCode, 400);
      }
      const blockedIdentify = makeRes();
      await userProfileHandler(
        {
          method: "POST",
          query: { action: "identify" },
          headers: { "x-forwarded-for": identifyIp },
          body: { deviceId: "not-a-uuid" },
        },
        blockedIdentify,
      );
      assert.equal(blockedIdentify.statusCode, 429);
      assert.equal(blockedIdentify.getHeader("retry-after"), "60");

      const syncIp = "198.51.100.20";
      for (let i = 0; i < 60; i += 1) {
        const res = makeRes();
        await userProfileHandler(
          {
            method: "POST",
            query: { action: "sync-progress" },
            headers: { "x-forwarded-for": syncIp },
            body: {},
          },
          res,
        );
        assert.equal(res.statusCode, 401);
      }
      const blockedSync = makeRes();
      await userProfileHandler(
        {
          method: "POST",
          query: { action: "sync-progress" },
          headers: { "x-forwarded-for": syncIp },
          body: {},
        },
        blockedSync,
      );
      assert.equal(blockedSync.statusCode, 429);
      assert.equal(blockedSync.getHeader("retry-after"), "60");
    },
  );
});

test("service-worker safeNotificationUrl restricts notification targets to same origin", () => {
  const swPath = join(import.meta.dirname, "..", "public", "service-worker.js");
  const swSrc = readFileSync(swPath, "utf8");
  const match = swSrc.match(/function safeNotificationUrl\(rawUrl\) \{[\s\S]*?\n\}/);
  assert.ok(match, "safeNotificationUrl must exist in public/service-worker.js");

  const context = {
    self: { location: { origin: "https://basmagi-quiz.vercel.app" } },
    URL,
  };
  vm.createContext(context);
  const safeNotificationUrl = vm.runInContext(`${match[0]}; safeNotificationUrl;`, context);

  assert.equal(safeNotificationUrl("/quiz/123?a=1"), "https://basmagi-quiz.vercel.app/quiz/123?a=1");
  assert.equal(safeNotificationUrl("https://basmagi-quiz.vercel.app/lesson/42"), "https://basmagi-quiz.vercel.app/lesson/42");
  assert.equal(safeNotificationUrl("https://evil.example/phish"), "/");
  assert.equal(safeNotificationUrl("//evil.example/phish"), "/");
  assert.equal(safeNotificationUrl("javascript:alert(1)"), "/");
  assert.equal(safeNotificationUrl(null), "/");
});

test("download-quiz-modal.css carries download-password dialog styles for result.html and lesson.html", () => {
  const css = readFileSync(
    join(import.meta.dirname, "..", "public", "src", "components", "download-quiz-modal", "download-quiz-modal.css"),
    "utf8",
  );
  for (const selector of [
    ".download-password-form",
    ".download-password-input",
    ".download-password-error",
    ".download-password-actions",
  ]) {
    assert.ok(css.includes(selector), `Missing ${selector} in download-quiz-modal.css`);
  }
});
