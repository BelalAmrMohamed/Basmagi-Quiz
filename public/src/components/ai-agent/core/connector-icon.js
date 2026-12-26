// The one connector (MCP server) icon: first letter of its name on a colour derived from the name.
import { listMcpServers, slugifyServerName } from "./mcp-store.js";

const TONES = ["slate", "emerald", "indigo", "sky", "amber", "violet"];

export function connectorTone(name) {
  let h = 0;
  for (const c of String(name || "")) h = ((h << 5) - h + c.charCodeAt(0)) | 0;
  return TONES[Math.abs(h) % TONES.length];
}

export function connectorMonogram(name) {
  return (String(name || "").match(/[A-Za-z0-9\u0600-\u06FF]/)?.[0] || "M").toUpperCase();
}

/** size: "" (menu rows), "sm" (chips) or "lg" (slash menu and cards). */
export function createConnectorBadge(name, size = "") {
  const badge = document.createElement("span");
  badge.className = `ai-plug-badge ai-plug-badge--${connectorTone(name)}${size ? ` ai-plug-badge--${size}` : ""}`;
  badge.textContent = connectorMonogram(name);
  badge.setAttribute("aria-hidden", "true");
  return badge;
}

/** Connector name behind an `mcp__<slug>__<tool>` call, or "" for built-in tools. */
export function connectorNameForTool(toolName, servers) {
  const [prefix, slug] = String(toolName || "").split("__");
  if (prefix !== "mcp" || !slug) return "";
  const server = (servers || listMcpServers()).find((s) => slugifyServerName(s.slug || s.name || s.id) === slug);
  return server?.name || slug;
}
