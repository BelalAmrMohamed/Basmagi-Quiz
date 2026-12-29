// =============================================================================
// core/mcp-oauth.js
// OAuth 2.1 + PKCE sign-in for custom MCP connectors. Tokens stay in the browser (with the connector config);
// every call to the authorization server goes through the app's MCP proxy.
// =============================================================================
import { apiUrl } from "../../../shared/api-base.js";

export const CALLBACK_PATH = "/mcp-oauth-callback";
const HANDOFF_PREFIX = "bq_mcp_oauth:";
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

async function proxy(body) {
  const res = await fetch(apiUrl("/api/ai-agent/chat"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "mcpProxy", ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

const base64Url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomString = () => base64Url(globalThis.crypto.getRandomValues(new Uint8Array(32)));

export async function pkcePair() {
  const verifier = randomString();
  const challenge = base64Url(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

/** Must be called straight from a click, or the browser blocks the window. */
export function openSignInWindow() {
  const popup = globalThis.window?.open?.("about:blank", "bq_mcp_oauth", "popup,width=520,height=680");
  if (popup) popup.opener = null; // the sign-in site cannot navigate this tab; the result comes back through storage
  return popup || null;
}

export function waitForCallback(state, { signal, timeoutMs = SIGN_IN_TIMEOUT_MS, pollMs = 400 } = {}) {
  return new Promise((resolve, reject) => {
    const key = HANDOFF_PREFIX + state;
    let channel = null;
    const finish = (fn, value) => {
      clearInterval(poll);
      clearTimeout(timer);
      channel?.close();
      signal?.removeEventListener("abort", abort);
      try { localStorage.removeItem(key); } catch { /* private mode */ }
      fn(value);
    };
    const settle = (result) => (result?.code ? finish(resolve, result.code) : finish(reject, new Error(result?.error || "لم يكتمل تسجيل الدخول.")));
    const abort = () => finish(reject, new Error("أُلغي تسجيل الدخول."));
    const poll = setInterval(() => {
      let raw = null;
      try { raw = localStorage.getItem(key); } catch { /* private mode */ }
      if (raw) settle(JSON.parse(raw));
    }, pollMs);
    const timer = setTimeout(() => finish(reject, new Error("انتهت مهلة تسجيل الدخول.")), timeoutMs);
    if (typeof BroadcastChannel === "function") {
      channel = new BroadcastChannel("bq_mcp_oauth");
      channel.onmessage = (event) => { if (event.data?.state === state) settle(event.data.result); };
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function tokensFrom(data, previous) {
  if (!data?.access_token) throw new Error("لم يُرجع خادم المصادقة رمز وصول.");
  return {
    ...previous,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || previous.refreshToken || "",
    expiresAt: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : 0,
  };
}

/**
 * Runs the whole sign-in in `popup` and returns the record to store as `server.oauth`.
 * Throws an error with `needsClientId` when the server cannot register apps by itself.
 */
export async function signIn(server, { popup, clientId = "", signal, origin = globalThis.location?.origin } = {}) {
  if (!popup) throw new Error("المتصفح منع نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى.");
  try {
    const meta = await proxy({ mode: "oauthDiscover", url: server.url });
    const redirectUri = `${origin}${CALLBACK_PATH}`;
    const saved = server.oauth?.tokenEndpoint === meta.tokenEndpoint && server.oauth?.redirectUri === redirectUri ? server.oauth : null;
    let client = { clientId: clientId || saved?.clientId || "", clientSecret: clientId ? "" : saved?.clientSecret || "" };
    if (!client.clientId) {
      const needsClientId = () => Object.assign(new Error(`هذا الخادم لا يدعم تسجيل التطبيقات تلقائيًا. أنشئ تطبيق OAuth لديه بعنوان الرجوع ${redirectUri} ثم أدخل Client ID.`), { needsClientId: true });
      if (!meta.registrationEndpoint) throw needsClientId();
      let registered;
      try {
        registered = await proxy({
          mode: "oauthRegister",
          url: meta.registrationEndpoint,
          metadata: { client_name: "Basmagi Quiz", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" },
        });
      } catch {
        throw needsClientId();
      }
      if (!registered.client_id) throw needsClientId();
      client = { clientId: registered.client_id, clientSecret: registered.client_secret || "" };
    }

    const { verifier, challenge } = await pkcePair();
    const state = randomString();
    const authorize = new URL(meta.authorizationEndpoint);
    if (authorize.protocol !== "https:") throw new Error("رابط تسجيل الدخول غير آمن.");
    const query = { response_type: "code", client_id: client.clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state, resource: server.url };
    if (meta.scopes?.length) query.scope = meta.scopes.join(" ");
    for (const [key, value] of Object.entries(query)) authorize.searchParams.set(key, value);
    popup.location.href = authorize.toString();

    const code = await waitForCallback(state, { signal });
    const params = { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: client.clientId, code_verifier: verifier, resource: server.url };
    if (client.clientSecret) params.client_secret = client.clientSecret;
    const data = await proxy({ mode: "oauthToken", url: meta.tokenEndpoint, params });
    return tokensFrom(data, { ...client, tokenEndpoint: meta.tokenEndpoint, redirectUri });
  } finally {
    popup.close?.();
  }
}

export const isTokenExpired = (oauth, marginMs = 60_000) => Boolean(oauth?.expiresAt) && oauth.expiresAt - marginMs < Date.now();

export async function refreshTokens(server) {
  const oauth = server.oauth;
  if (!oauth?.refreshToken) throw new Error("انتهت الجلسة. سجّل الدخول من جديد.");
  const params = { grant_type: "refresh_token", refresh_token: oauth.refreshToken, client_id: oauth.clientId, resource: server.url };
  if (oauth.clientSecret) params.client_secret = oauth.clientSecret;
  return tokensFrom(await proxy({ mode: "oauthToken", url: oauth.tokenEndpoint, params }), oauth);
}
