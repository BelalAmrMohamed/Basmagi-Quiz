// Install and enable a custom connector. Installing only finds out which sign-in the server wants; enabling signs
// in when needed, discovers the tools and makes them available to the agent.
import { listMcpServers, saveMcpServer, probeMcpServer, syncMcpServer, installMcpServer, setMcpServerEnabled, hasMcpSignIn } from "./mcp-store.js";
import { signIn, openSignInWindow, isTokenExpired } from "./mcp-oauth.js";

const find = (id) => listMcpServers().find((s) => s.id === id);
const hasUsableSignIn = (s) => Boolean(s.authValue || (s.oauth?.accessToken && (s.oauth.refreshToken || !isTokenExpired(s.oauth))));
/** True when enabling can be a plain switch: already connected, and the sign-in (if any) is still good. */
export const isConnected = (s) => (s.status === "connected" || Boolean(s.tools?.length)) && (s.authType !== "oauth" || hasUsableSignIn(s));

export async function installConnector(id) {
  const server = installMcpServer(id);
  if (!server) return null;
  const probe = await probeMcpServer({ url: server.url }).catch(() => null);
  return probe?.authType ? saveMcpServer({ ...find(id), authType: probe.authType }) : find(id);
}

/**
 * Call straight from a click: the sign-in window has to open before anything is awaited.
 * Throws with `needsKey` or `needsClientId` when the user has to type something first.
 */
export async function enableConnector(id, { authHeader, authValue, clientId, signal } = {}) {
  let server = find(id);
  if (!server) throw new Error("الموصّل غير موجود.");
  const typed = Boolean(authValue);
  if (!typed && isConnected(server)) return setMcpServerEnabled(id, true);

  const mayNeedSignIn = !typed && ["oauth", "unknown", undefined].includes(server.authType) && !hasUsableSignIn(server);
  const popup = mayNeedSignIn || (clientId && !typed) ? openSignInWindow() : null;
  try {
    if (typed) server = { ...server, oauth: undefined, authType: "api_key", authHeader: authHeader || "Authorization", authValue };
    const probe = await probeMcpServer(server);
    if (!probe.ok) {
      if (probe.authType === "oauth" && !typed) {
        server = { ...server, authType: "oauth", oauth: await signIn({ ...server, oauth: server.oauth }, { popup, clientId, signal }) };
      } else if (probe.authType === "api_key" || probe.authType === "oauth") {
        saveMcpServer({ ...find(id), authType: probe.authType });
        throw Object.assign(new Error(typed ? "رفض الخادم هذا المفتاح." : "يتطلب هذا الخادم مفتاح API أو ترويسة مصادقة."), { needsKey: true });
      } else {
        throw new Error(probe.error || "تعذر الاتصال بخادم MCP.");
      }
    }
    return await syncMcpServer({ ...server, installed: true, enabled: true });
  } finally {
    popup?.close?.();
  }
}

export { hasMcpSignIn };
