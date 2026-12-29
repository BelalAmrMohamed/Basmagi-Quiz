import test from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
globalThis.self = { location: { origin: "http://localhost" } };

const P = await import("../public/src/components/ai-agent/core/code-plugins.js");
const M = await import("../public/src/components/ai-agent/core/mcp-store.js");
const O = await import("../public/src/components/ai-agent/core/mcp-oauth.js");
const L = await import("../public/src/components/ai-agent/core/connector-lifecycle.js");
const { discoverOAuth, handleMcpProxyRequest } = await import("../api/ai-agent/_mcpProxy.js");

test("code plugins: not installed -> installed -> enabled, and back", () => {
  store.clear();
  assert.equal(P.isPluginInstalled("rust"), false);
  P.setPluginInstalled("rust", true);
  assert.deepEqual([P.isPluginInstalled("rust"), P.isPluginEnabled("rust")], [true, false]);
  P.setPluginEnabled("rust", true);
  P.setPluginEnabled("rust", false);
  assert.equal(P.isPluginInstalled("rust"), true, "turning off keeps it installed");
  P.setPluginEnabled("rust", true);
  P.setPluginInstalled("rust", false);
  assert.deepEqual([P.isPluginInstalled("rust"), P.isPluginEnabled("rust")], [false, false]);
});

test("a plugin enabled before the states existed counts as installed, also after turning it off", () => {
  store.clear();
  store.set("basmagi:ai:code-plugins", '["python"]');
  assert.equal(P.isPluginInstalled("python"), true);
  P.setPluginEnabled("python", false);
  assert.equal(P.isPluginInstalled("python"), true);
});

test("connectors: only installed and enabled ones reach the agent; uninstall forgets the sign-in", () => {
  store.clear();
  M.saveMcpServer({ id: "a", name: "Docs", url: "https://x.example/mcp", tools: [{ name: "search_docs" }], oauth: { accessToken: "t" } });
  assert.equal(M.getEnabledMcpToolSchemas().length, 1, "saved before the states: installed and enabled");
  M.installMcpServer("a");
  assert.equal(M.getEnabledMcpToolSchemas().length, 0);
  M.setMcpServerEnabled("a", true);
  M.uninstallMcpServer("a");
  const [server] = M.listMcpServers();
  assert.equal(M.isMcpInstalled(server), false);
  assert.equal(server.oauth, undefined);
  assert.equal(M.getEnabledMcpToolSchemas().length, 0);
});

// A fake internet: one MCP server protected by one authorization server.
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
let tokenCalls = [];
function fakeInternet(url, options = {}) {
  const u = new URL(url);
  if (u.host === "auth.example") {
    if (u.pathname === "/.well-known/oauth-authorization-server") return json({ authorization_endpoint: "https://auth.example/authorize", token_endpoint: "https://auth.example/token", registration_endpoint: "https://auth.example/register" });
    if (u.pathname === "/register") return json({ client_id: "client-1" }, 201);
    if (u.pathname === "/token") {
      const form = Object.fromEntries(new URLSearchParams(options.body));
      tokenCalls.push(form);
      return json({ access_token: form.grant_type === "refresh_token" ? "fresh" : "a".repeat(2000), refresh_token: "r1", expires_in: 3600 });
    }
    return json({}, 404);
  }
  if (u.pathname === "/.well-known/oauth-protected-resource/mcp") return json({ authorization_servers: ["https://auth.example"] });
  if (u.pathname !== "/mcp") return json({}, 404);
  const auth = options.headers?.Authorization || "";
  if (!auth || auth === "Bearer stale") return json({ error: "unauthorized" }, 401);
  const { id, method } = JSON.parse(options.body);
  const result = method === "tools/list" ? { tools: [{ name: "search_docs", inputSchema: { type: "object", properties: {} } }] } : method === "tools/call" ? { content: [{ type: "text", text: auth }] } : { serverInfo: { name: "fake" } };
  return json({ jsonrpc: "2.0", id, result });
}

/** The app's proxy runs for real; only the internet behind it is faked. */
async function appFetch(url, options) {
  if (!String(url).startsWith("/api/")) return fakeInternet(url, options);
  let status = 200;
  let body = null;
  const res = { status(code) { status = code; return this; }, json(data) { body = data; return this; } };
  await handleMcpProxyRequest({ headers: { "x-forwarded-for": `10.1.${Math.random()}` }, socket: {}, body: JSON.parse(options.body) }, res);
  return json(body, status);
}

test("discovery follows the resource metadata and refuses internal authorization servers", async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => fakeInternet(url, options);
    const found = await discoverOAuth(new URL("https://x.example/mcp"));
    assert.equal(found.tokenEndpoint, "https://auth.example/token");
    globalThis.fetch = async () => json({ authorization_servers: ["https://127.0.0.1"] });
    assert.ok((await discoverOAuth(new URL("https://x.example/mcp"))).error);
  } finally {
    globalThis.fetch = real;
  }
});

test("enabling a protected connector signs in, sends the long token, and renews a rejected one", async () => {
  store.clear();
  tokenCalls = [];
  const real = globalThis.fetch;
  globalThis.fetch = appFetch;
  globalThis.location = { origin: "https://basmagi.example" };
  const popup = {
    location: {
      set href(value) {
        const url = new URL(value);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        assert.equal(url.searchParams.get("redirect_uri"), `https://basmagi.example${O.CALLBACK_PATH}`);
        store.set(`bq_mcp_oauth:${url.searchParams.get("state")}`, JSON.stringify({ code: "code-1" }));
      },
    },
    close() {},
  };
  globalThis.window = { open: () => popup };
  try {
    M.saveMcpServer({ id: "p", name: "Fake", url: "https://x.example/mcp", installed: false, enabled: false });
    assert.equal((await L.installConnector("p")).authType, "oauth");
    const saved = await L.enableConnector("p");
    assert.equal(saved.enabled, true);
    assert.equal(saved.tools.length, 1);
    assert.equal(saved.oauth.accessToken.length, 2000, "the proxy must not cut long tokens");
    assert.equal(tokenCalls[0].grant_type, "authorization_code");
    assert.ok(tokenCalls[0].code_verifier);
    assert.equal([...store.keys()].some((k) => k.startsWith("bq_mcp_oauth:")), false, "the code is removed after use");

    M.saveMcpServer({ ...saved, oauth: { ...saved.oauth, accessToken: "stale" } });
    const result = await M.callMcpTool(M.getEnabledMcpToolSchemas()[0].name, {});
    assert.match(JSON.stringify(result), /Bearer fresh/);
    assert.equal(M.listMcpServers()[0].oauth.accessToken, "fresh");
  } finally {
    globalThis.fetch = real;
    delete globalThis.window;
    delete globalThis.location;
  }
});

test("a server that wants an API key asks for it", async () => {
  store.clear();
  const real = globalThis.fetch;
  globalThis.fetch = async () => json({ ok: false, authType: "api_key" });
  try {
    M.saveMcpServer({ id: "k", name: "Keyed", url: "https://k.example/mcp", installed: true, enabled: false, authType: "api_key" });
    await assert.rejects(L.enableConnector("k"), (error) => error.needsKey === true);
    assert.equal(M.listMcpServers()[0].enabled, false);
  } finally {
    globalThis.fetch = real;
  }
});
