// =============================================================================
// public/src/components/ai-agent/core/mcp-store.js
// Client-side Custom MCP Server store, auth-type auto-discovery, tool sorting
// (Read-only / Write / Destructive / Other), per-tool permissions, tool calls,
// and exposed Prompts helpers.
// All server configs & API keys live strictly in the user's browser storage.
// =============================================================================

import { apiUrl } from "../../../shared/api-base.js";
import { isTokenExpired, refreshTokens } from "./mcp-oauth.js";

const STORAGE_KEY = "ai_agent_mcp_servers_v1";
const TOOL_ACCESS_KEY = "ai_agent_mcp_tool_access_v1";

/** Returns `"lazy"` (load tools when needed) or `"eager"` (always loaded). */
export function getMcpToolAccessMode() {
  try {
    const v = globalThis.localStorage?.getItem(TOOL_ACCESS_KEY);
    return v === "lazy" ? "lazy" : "eager";
  } catch {
    return "eager";
  }
}

export function setMcpToolAccessMode(mode) {
  const next = mode === "lazy" ? "lazy" : "eager";
  try {
    globalThis.localStorage?.setItem(TOOL_ACCESS_KEY, next);
  } catch {
    // ignore storage errors
  }
  return next;
}

export const MCP_TOOL_CATEGORIES = [
  { id: "read", label: "قراءة فقط" },
  { id: "write", label: "تعديل وكتابة" },
  { id: "destructive", label: "حذف وإجراءات حساسة" },
  { id: "other", label: "أخرى" },
];

export const MCP_PERMISSION_MODES = [
  { id: "allow", label: "السماح دائمًا" },
  { id: "ask", label: "اسأل قبل التنفيذ" },
  { id: "disabled", label: "معطّل" },
];

const READ_NAME_RE = /^(?:get|list|search|find|fetch|read|query|view|show|check|describe|lookup|count|inspect|browse)[_-]/i;
const DESTRUCTIVE_NAME_RE = /^(?:delete|remove|drop|purge|wipe|reset|destroy|clear|erase|revoke|kill|terminate)[_-]/i;
const WRITE_NAME_RE = /^(?:create|update|edit|write|set|add|insert|append|post|put|patch|save|move|rename|upload|send|publish|deploy|run|exec|execute)[_-]/i;

/**
 * Classifies an MCP tool using MCP annotations first, then name heuristics.
 * @param {{ name: string, annotations?: object }} tool
 * @returns {"read"|"write"|"destructive"|"other"}
 */
export function classifyMcpTool(tool) {
  const ann = tool?.annotations || {};
  if (ann.destructiveHint === true) return "destructive";
  if (ann.readOnlyHint === true) return "read";
  const name = String(tool?.name || "");
  if (DESTRUCTIVE_NAME_RE.test(name)) return "destructive";
  if (READ_NAME_RE.test(name)) return "read";
  if (WRITE_NAME_RE.test(name)) return "write";
  return "other";
}

export function defaultPermissionForTool(tool) {
  return classifyMcpTool(tool) === "read" ? "allow" : "ask";
}

export function slugifyServerName(raw) {
  const s = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 18);
  return s || "server";
}

export function namespacedMcpToolName(server, toolName) {
  const srvSlug = slugifyServerName(server?.slug || server?.name || server?.id);
  const tSlug = String(toolName || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 38);
  return `mcp__${srvSlug}__${tSlug}`.slice(0, 64);
}

export function listMcpServers() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeMcpServers(servers) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(servers));
  } catch {
    // ignore storage errors
  }
}

export function saveMcpServer(server) {
  const list = listMcpServers();
  const idx = list.findIndex((s) => s.id === server.id);
  if (idx >= 0) list[idx] = server;
  else list.push(server);
  writeMcpServers(list);
  return server;
}

export function deleteMcpServer(id) {
  writeMcpServers(listMcpServers().filter((s) => s.id !== id));
}

// Three states: not installed -> installed -> enabled. Connectors saved before this existed count as installed.
export const isMcpInstalled = (server) => Boolean(server) && server.installed !== false;
export const isMcpEnabled = (server) => isMcpInstalled(server) && server.enabled !== false;

export function installMcpServer(id) {
  const server = listMcpServers().find((s) => s.id === id);
  return server ? saveMcpServer({ ...server, installed: true, enabled: false }) : null;
}

/** Forgets the sign-in (tokens and pasted key) and turns the connector off. */
export function signOutMcpServer(id) {
  const server = listMcpServers().find((s) => s.id === id);
  if (!server) return null;
  const { oauth, sessionId, ...rest } = server;
  return saveMcpServer({ ...rest, authValue: "", enabled: false, status: "" });
}

export function uninstallMcpServer(id) {
  const server = signOutMcpServer(id);
  return server ? saveMcpServer({ ...server, installed: false, tools: [], prompts: [] }) : null;
}

export const hasMcpSignIn = (server) => Boolean(server?.oauth?.accessToken || server?.authValue);

export function setMcpServerEnabled(id, enabled) {
  const list = listMcpServers();
  const target = list.find((s) => s.id === id);
  if (!target) return null;
  target.enabled = !!enabled;
  if (enabled) target.installed = true;
  writeMcpServers(list);
  return target;
}

export function setMcpToolPermission(serverId, toolName, mode) {
  if (!["allow", "ask", "disabled"].includes(mode)) return null;
  const list = listMcpServers();
  const target = list.find((s) => s.id === serverId);
  if (!target) return null;
  target.toolPermissions = { ...(target.toolPermissions || {}), [toolName]: mode };
  writeMcpServers(list);
  return target;
}

export function setBulkMcpCategoryPermission(serverId, category, mode) {
  if (!["allow", "ask", "disabled"].includes(mode)) return null;
  const list = listMcpServers();
  const target = list.find((s) => s.id === serverId);
  if (!target) return null;
  const perms = { ...(target.toolPermissions || {}) };
  for (const t of target.tools || []) {
    if (classifyMcpTool(t) === category) perms[t.name] = mode;
  }
  target.toolPermissions = perms;
  writeMcpServers(list);
  return target;
}

export function getMcpToolPermission(server, tool) {
  const explicit = server?.toolPermissions?.[tool?.name];
  if (["allow", "ask", "disabled"].includes(explicit)) return explicit;
  return defaultPermissionForTool(tool);
}

function buildAuthHeaders(server) {
  const headers = {};
  if (server?.authHeader && server?.authValue) {
    headers[server.authHeader] = server.authValue;
  }
  if (server?.oauth?.accessToken) headers.Authorization = `Bearer ${server.oauth.accessToken}`;
  return headers;
}

async function mcpProxyPost(body) {
  const res = await fetch(apiUrl("/api/ai-agent/chat"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "mcpProxy", ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status });
  }
  return data;
}

/**
 * Probes an MCP server URL to auto-discover its auth requirement (none / api_key / oauth).
 */
export async function probeMcpServer({ url, authHeader = "", authValue = "", oauth = null }) {
  const built = buildAuthHeaders({ authHeader, authValue, oauth });
  const headers = Object.keys(built).length ? built : undefined;
  return mcpProxyPost({ mode: "probe", url, headers });
}

/** Renews the access token in place and in storage. */
async function renewToken(server) {
  server.oauth = await refreshTokens(server);
  const stored = listMcpServers().find((s) => s.id === server.id);
  if (stored) saveMcpServer({ ...stored, oauth: server.oauth });
}

async function sendMcpRpc(server, method, params = {}) {
  if (server.oauth?.refreshToken && isTokenExpired(server.oauth)) await renewToken(server).catch(() => {});
  const send = () => mcpProxyPost({
    mode: "rpc",
    url: server.url,
    headers: buildAuthHeaders(server),
    sessionId: server.sessionId || undefined,
    payload: { jsonrpc: "2.0", id: Date.now(), method, params },
  });
  let res;
  try {
    res = await send();
  } catch (error) {
    // A rejected token means the server did nothing, so one retry with a fresh token is safe.
    if (error.status !== 401 || !server.oauth?.refreshToken) throw error;
    await renewToken(server);
    res = await send();
  }
  if (res.sessionId) server.sessionId = res.sessionId;
  if (res.data?.error) {
    throw new Error(res.data.error.message || JSON.stringify(res.data.error));
  }
  return res.data?.result ?? res.data;
}

/**
 * Connects to an MCP server and syncs its tools, prompts, and server info.
 */
export async function syncMcpServer(server) {
  const probe = await probeMcpServer({
    url: server.url,
    authHeader: server.authHeader,
    authValue: server.authValue,
    oauth: server.oauth,
  });
  if (!probe.ok) {
    const err = new Error(probe.error || "تعذر الاتصال بخادم MCP.");
    err.authType = probe.authType;
    throw err;
  }

  const next = {
    ...server,
    sessionId: probe.sessionId || server.sessionId || null,
    serverInfo: probe.serverInfo || server.serverInfo || null,
    authType: server.oauth ? "oauth" : probe.authType || server.authType || "none",
    status: "connected",
    lastSyncedAt: Date.now(),
  };

  // Discover tools
  try {
    const toolsRes = await sendMcpRpc(next, "tools/list", {});
    next.tools = Array.isArray(toolsRes?.tools) ? toolsRes.tools : [];
  } catch {
    next.tools = [];
  }

  // Discover exposed prompts (optional capability on MCP servers)
  try {
    const promptsRes = await sendMcpRpc(next, "prompts/list", {});
    next.prompts = Array.isArray(promptsRes?.prompts) ? promptsRes.prompts : [];
  } catch {
    next.prompts = [];
  }

  // Seed default permissions for newly discovered tools without overwriting user choices
  const perms = { ...(next.toolPermissions || {}) };
  for (const t of next.tools) {
    if (!perms[t.name]) perms[t.name] = defaultPermissionForTool(t);
  }
  next.toolPermissions = perms;

  return saveMcpServer(next);
}

/**
 * Returns sanitized tool schemas for all enabled MCP servers & non-disabled tools.
 */
export function getEnabledMcpToolSchemas() {
  const schemas = [];
  for (const server of listMcpServers()) {
    if (!isMcpEnabled(server)) continue;
    for (const tool of server.tools || []) {
      if (getMcpToolPermission(server, tool) === "disabled") continue;
      schemas.push({
        name: namespacedMcpToolName(server, tool.name),
        description: `[MCP: ${server.name}] ${tool.description || tool.name}`.slice(0, 950),
        input_schema: tool.inputSchema && typeof tool.inputSchema === "object" && tool.inputSchema.type === "object"
          ? tool.inputSchema
          : { type: "object", properties: {} },
      });
    }
  }
  return schemas;
}

/** Resolves a namespaced `mcp__...` tool call back to `{ server, tool }`. */
export function resolveMcpToolCall(namespacedName) {
  if (typeof namespacedName !== "string" || !namespacedName.startsWith("mcp__")) return null;
  for (const server of listMcpServers()) {
    if (!isMcpEnabled(server)) continue;
    for (const tool of server.tools || []) {
      if (namespacedMcpToolName(server, tool.name) === namespacedName) {
        return { server, tool };
      }
    }
  }
  return null;
}

/** Executes a remote MCP tool call via the proxy. */
export async function callMcpTool(namespacedName, args = {}) {
  const match = resolveMcpToolCall(namespacedName);
  if (!match) {
    const err = new Error(`أداة MCP غير متاحة: ${namespacedName}`);
    err.agentMessage = `MCP tool "${namespacedName}" not found or server is disabled.`;
    err.nonRetryable = true;
    throw err;
  }
  const { server, tool } = match;
  if (getMcpToolPermission(server, tool) === "disabled") {
    const err = new Error(`تم تعطيل الأداة «${tool.name}» من إعدادات الصلاحيات.`);
    err.agentMessage = `MCP tool "${tool.name}" is disabled by the user.`;
    err.nonRetryable = true;
    throw err;
  }
  const result = await sendMcpRpc(server, "tools/call", {
    name: tool.name,
    arguments: args || {},
  });
  saveMcpServer(server); // persist refreshed sessionId if any
  if (Array.isArray(result?.content)) {
    const text = result.content
      .map((part) => (part?.type === "text" ? part.text : JSON.stringify(part)))
      .join("\n");
    if (result.isError) {
      const err = new Error(text || "أعاد خادم MCP خطأ أثناء التنفيذ.");
      err.agentMessage = text || "MCP tool returned isError: true";
      throw err;
    }
    return text || "(empty MCP result)";
  }
  return typeof result === "string" ? result : JSON.stringify(result ?? {});
}

/** Fetches an exposed MCP Prompt with user-supplied arguments. */
export async function getMcpPrompt(serverId, promptName, args = {}) {
  const server = listMcpServers().find((s) => s.id === serverId);
  if (!server) throw new Error("لم يتم العثور على خادم MCP.");
  const result = await sendMcpRpc(server, "prompts/get", { name: promptName, arguments: args });
  const msgs = Array.isArray(result?.messages) ? result.messages : [];
  const text = msgs
    .map((m) => (typeof m?.content === "string" ? m.content : m?.content?.text || JSON.stringify(m?.content || "")))
    .filter(Boolean)
    .join("\n\n");
  return text || result?.description || "";
}

/** Lists one server's resources (follows pagination, capped). Servers without the capability have none. */
export async function listMcpResources(server) {
  const out = [];
  let cursor;
  try {
    for (let page = 0; page < 5; page += 1) {
      const res = await sendMcpRpc(server, "resources/list", cursor ? { cursor } : {});
      if (Array.isArray(res?.resources)) out.push(...res.resources.filter((r) => r?.uri));
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
  } catch (error) {
    if (/method not found|-32601/i.test(error?.message || "")) return out;
    throw error;
  }
  return out;
}

const utf8ToBase64 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

/** Reads a resource and turns it into a composer file attachment. */
export async function readMcpResource(server, resource) {
  const result = await sendMcpRpc(server, "resources/read", { uri: resource.uri });
  const contents = Array.isArray(result?.contents) ? result.contents : [];
  const name = String(resource.title || resource.name || resource.uri);
  const texts = contents.filter((c) => typeof c?.text === "string").map((c) => c.text);
  const blob = contents.find((c) => typeof c?.blob === "string");
  if (!texts.length && !blob) throw new Error("المورد فارغ. · The resource is empty.");
  return {
    kind: "file",
    name,
    mimeType: texts.length ? "text/plain" : blob.mimeType || resource.mimeType || "application/octet-stream",
    base64: texts.length ? utf8ToBase64(texts.join("\n\n")) : blob.blob,
    mcpServer: server.name,
  };
}

/** Returns enabled MCP exposed Prompts formatted as slash-menu actions. */
export function getMcpPromptActions() {
  const out = [];
  for (const server of listMcpServers()) {
    if (!isMcpEnabled(server)) continue;
    const slug = slugifyServerName(server.slug || server.name);
    for (const p of server.prompts || []) {
      if (!p?.name) continue;
      const cmd = `${slug}-${String(p.name).replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      out.push({
        id: `mcp-prompt:${server.id}:${p.name}`,
        command: cmd,
        label: p.title || p.name,
        description: p.description || `Prompt من ${server.name}`,
        isMcpPrompt: true,
        badge: server.name,
        serverId: server.id,
        promptName: p.name,
        promptArgs: Array.isArray(p.arguments) ? p.arguments : [],
        systemDirective: `The user invoked MCP prompt "${p.name}" from server "${server.name}".`,
      });
    }
  }
  return out;
}
