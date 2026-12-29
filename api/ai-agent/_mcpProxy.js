// =============================================================================
// api/ai-agent/_mcpProxy.js
// SSRF-guarded proxy for remote Streamable HTTP MCP servers (called via
// POST /api/ai-agent/chat with { action: "mcpProxy", ... } so we do not add a
// new Vercel serverless function).
// =============================================================================

import { isRateLimitedAsync } from "../_rateLimit.js";

const MCP_PROXY_RATE_LIMIT = 40; // requests per minute per IP
const MCP_TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const PROTOCOL_VERSION = "2025-03-26";

/**
 * Validates that a user-supplied MCP URL is safe to fetch server-side (SSRF guard).
 * Allows HTTPS only (rejects loopback, private RFC1918, link-local, metadata IPs).
 * @param {string} rawUrl
 * @returns {{ ok: true, url: URL } | { ok: false, error: string }}
 */
export function validateMcpUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    return { ok: false, error: "رابط خادم MCP غير صالح." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "يُسمح فقط بروابط HTTPS لخوادم MCP." };
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^0\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^(?:fc|fd|fe80)/i.test(host)
  ) {
    return { ok: false, error: "غير مسموح بالاتصال بعناوين داخلية أو محلية." };
  }
  return { ok: true, url };
}

function buildSafeHeaders(userHeaders) {
  const out = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
  };
  if (userHeaders && typeof userHeaders === "object") {
    const blocked = new Set(["host", "content-length", "connection", "origin", "referer", "cookie"]);
    for (const [k, v] of Object.entries(userHeaders)) {
      const lk = String(k).toLowerCase().trim();
      if (!lk || blocked.has(lk) || typeof v !== "string" || !v.trim()) continue;
      out[k] = v.trim().slice(0, 8192); // OAuth access tokens are often longer than 1 KB
    }
  }
  return out;
}

/** Parses either a JSON body or an SSE stream containing a JSON-RPC message. */
async function parseMcpResponseBody(res) {
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const raw = await res.text();
  if (raw.length > MAX_RESPONSE_BYTES) {
    throw new Error("حجم استجابة خادم MCP كبير جداً.");
  }
  if (!raw.trim()) return null;

  if (contentType.includes("text/event-stream")) {
    const dataLines = [];
    let lastJson = null;
    for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      } else if (!line.trim() && dataLines.length) {
        const joined = dataLines.join("\n");
        dataLines.length = 0;
        try { lastJson = JSON.parse(joined); } catch { /* skip */ }
      }
    }
    if (dataLines.length) {
      try { lastJson = JSON.parse(dataLines.join("\n")); } catch { /* skip */ }
    }
    return lastJson;
  }

  return JSON.parse(raw);
}

async function fetchWithTimeout(url, options) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), MCP_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ac.signal, redirect: "manual" });
  } finally {
    clearTimeout(t);
  }
}

async function checkOAuthWellKnown(url) {
  // Path-specific metadata first: many servers publish only /.well-known/oauth-protected-resource/<path>.
  return firstJson(wellKnown(url, "oauth-protected-resource"), (meta) => meta.authorization_servers || meta.resource);
}

// ── OAuth (MCP authorization spec): the browser cannot reach these endpoints (CSP, CORS), so they go through here ──
async function getJson(rawUrl) {
  const check = validateMcpUrl(rawUrl);
  if (!check.ok) return null;
  try {
    const r = await fetchWithTimeout(check.url.toString(), { method: "GET", headers: { Accept: "application/json", "MCP-Protocol-Version": PROTOCOL_VERSION } });
    if (!r.ok) return null;
    const text = await r.text();
    return text.length > MAX_RESPONSE_BYTES ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

async function firstJson(urls, accept) {
  for (const u of [...new Set(urls)]) {
    const data = await getJson(u);
    if (data && accept(data)) return data;
  }
  return null;
}

/** RFC 8414 / 9728: the well-known segment goes between the host and the path. */
const wellKnown = (base, name) => {
  const path = base.pathname.replace(/\/+$/, "");
  return [`${base.origin}/.well-known/${name}${path}`, `${base.origin}/.well-known/${name}`];
};

export async function discoverOAuth(serverUrl) {
  let resource = await firstJson(wellKnown(serverUrl, "oauth-protected-resource"), (d) => d.authorization_servers || d.resource);
  if (!resource) {
    // The server may point to its metadata from the 401 challenge instead.
    try {
      const r = await fetchWithTimeout(serverUrl.toString(), { method: "POST", headers: buildSafeHeaders(), body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
      const hint = /resource_metadata="([^"]+)"/i.exec(r.headers.get("www-authenticate") || "")?.[1];
      if (hint) resource = await getJson(hint);
    } catch { /* fall back to the server's own origin */ }
  }
  let issuer = serverUrl;
  const listed = resource?.authorization_servers?.[0];
  if (listed) {
    const check = validateMcpUrl(listed);
    if (!check.ok) return { error: check.error };
    issuer = check.url;
  }
  const meta = await firstJson(
    [...wellKnown(issuer, "oauth-authorization-server"), ...wellKnown(issuer, "openid-configuration"), `${issuer.toString().replace(/\/+$/, "")}/.well-known/openid-configuration`],
    (d) => d.authorization_endpoint && d.token_endpoint,
  ) || { authorization_endpoint: `${issuer.origin}/authorize`, token_endpoint: `${issuer.origin}/token`, registration_endpoint: `${issuer.origin}/register` };
  for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint"]) {
    if (meta[key] && !validateMcpUrl(meta[key]).ok) return { error: "خادم المصادقة يستخدم رابطًا غير مسموح." };
  }
  return {
    issuer: issuer.toString(),
    authorizationEndpoint: meta.authorization_endpoint,
    tokenEndpoint: meta.token_endpoint,
    registrationEndpoint: meta.registration_endpoint || null,
    scopes: Array.isArray(resource?.scopes_supported) ? resource.scopes_supported : [],
  };
}

async function handleOAuth(mode, url, body, res) {
  if (mode === "oauthDiscover") {
    const found = await discoverOAuth(url);
    return found.error ? res.status(400).json(found) : res.status(200).json(found);
  }
  const isToken = mode === "oauthToken";
  const fields = isToken ? body.params : body.metadata;
  if (!fields || typeof fields !== "object") return res.status(400).json({ error: "بيانات OAuth مطلوبة." });
  const r = await fetchWithTimeout(url.toString(), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": isToken ? "application/x-www-form-urlencoded" : "application/json" },
    body: isToken ? new URLSearchParams(Object.entries(fields).filter(([, v]) => typeof v === "string")).toString() : JSON.stringify(fields),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data || data.error) {
    return res.status(400).json({ error: `رفض خادم المصادقة الطلب (${data?.error_description || data?.error || `HTTP ${r.status}`}).`.slice(0, 300) });
  }
  return res.status(200).json(data);
}

/**
 * Handles `action: "mcpProxy"` requests on /api/ai-agent/chat.
 */
export async function handleMcpProxyRequest(req, res) {
  const ip =
    req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    "unknown";
  if (await isRateLimitedAsync(`mcp-proxy:${ip}`, MCP_PROXY_RATE_LIMIT)) {
    return res.status(429).json({ error: "طلبات كثيرة جداً لخادم MCP، حاول لاحقاً." });
  }

  const { mode = "rpc", url: rawUrl, headers: userHeaders, sessionId, payload } = req.body || {};
  const check = validateMcpUrl(rawUrl);
  if (!check.ok) {
    return res.status(400).json({ error: check.error });
  }

  const headers = buildSafeHeaders(userHeaders);
  if (sessionId && typeof sessionId === "string") {
    headers["mcp-session-id"] = sessionId.slice(0, 256);
  }

  try {
    if (mode === "oauthDiscover" || mode === "oauthRegister" || mode === "oauthToken") {
      return await handleOAuth(mode, check.url, req.body, res);
    }
    if (mode === "probe") {
      const initBody = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "basmagi-ai-agent", version: "1.0.0" },
        },
      });
      const r = await fetchWithTimeout(check.url.toString(), {
        method: "POST",
        headers,
        body: initBody,
      });

      const returnedSessionId = r.headers.get("mcp-session-id") || null;

      if (r.status === 401 || r.status === 403) {
        const wwwAuth = r.headers.get("www-authenticate") || "";
        const oauthMeta = await checkOAuthWellKnown(check.url);
        const isOAuth = Boolean(oauthMeta) || /resource_metadata|authorization_uri|oauth/i.test(wwwAuth);
        return res.status(200).json({
          ok: false,
          status: r.status,
          authType: isOAuth ? "oauth" : "api_key",
          oauthMeta: oauthMeta || undefined,
          wwwAuthenticate: wwwAuth || undefined,
          error: isOAuth
            ? "يتطلب هذا الخادم تسجيل دخول عبر OAuth."
            : "يتطلب هذا الخادم مفتاح API أو ترويسة مصادقة (Authorization).",
        });
      }

      if (!r.ok) {
        const text = await r.text().catch(() => "");
        return res.status(200).json({
          ok: false,
          status: r.status,
          authType: "unknown",
          error: `أعاد الخادم حالة HTTP ${r.status}${text ? `: ${text.slice(0, 180)}` : ""}`,
        });
      }

      const data = await parseMcpResponseBody(r);
      return res.status(200).json({
        ok: true,
        status: r.status,
        authType: userHeaders && Object.keys(userHeaders).length ? "api_key" : "none",
        sessionId: returnedSessionId,
        serverInfo: data?.result?.serverInfo || null,
        capabilities: data?.result?.capabilities || null,
        result: data?.result || data,
      });
    }

    // Standard JSON-RPC forward (tools/list, tools/call, prompts/list, prompts/get, etc.)
    if (!payload || typeof payload !== "object") {
      return res.status(400).json({ error: "حمولة JSON-RPC مطلوبة." });
    }
    const r = await fetchWithTimeout(check.url.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    const returnedSessionId = r.headers.get("mcp-session-id") || sessionId || null;

    if (r.status === 401 || r.status === 403) {
      return res.status(r.status).json({
        error: "فشل التحقق من صلاحية الوصول لخادم MCP (تحقق من مفتاح API أو الصلاحيات).",
        authError: true,
      });
    }
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      return res.status(502).json({
        error: `خطأ من خادم MCP (${r.status})${text ? `: ${text.slice(0, 180)}` : ""}`,
      });
    }

    const data = await parseMcpResponseBody(r);
    return res.status(200).json({
      ok: true,
      sessionId: returnedSessionId,
      data,
    });
  } catch (err) {
    const isTimeout = err?.name === "AbortError";
    return res.status(502).json({
      error: isTimeout
        ? "انتهت مهلة الاتصال بخادم MCP."
        : `تعذر الاتصال بخادم MCP: ${err?.message || "network error"}`,
    });
  }
}
