// =============================================================================
// core/tool-groups.js
// PURE (no DOM / storage). Deferred tool loading: rarely used tool schemas are only sent after the model
// calls activate_tools (or the conversation shows they are needed). State is derived from `history` alone.
// =============================================================================

import { CREATOR_TOOL_NAMES, READONLY_LIBRARY_TOOL_NAMES } from "../ai-agent-page-tools.js";

export const BUILTIN_TOOL_GROUPS = {
  library: { purpose: "search and inspect the user's library and activity", tools: READONLY_LIBRARY_TOOL_NAMES },
  youtube: { purpose: "search, save, list, read and remove YouTube videos/playlists", tools: ["search_youtube", "list_youtube", "add_youtube", "summarize_youtube", "remove_youtube"] },
  trash: { purpose: "list and restore deleted items", tools: ["list_trash", "restore_trash_item"] },
  creator: { purpose: "information about the platform's developer and their contact card", tools: CREATOR_TOOL_NAMES },
  skills_authoring: { purpose: "create or edit reusable skills", tools: ["create_skill", "edit_skill"] },
  files: { purpose: "create downloadable files and PDFs, edit a generated PDF", tools: ["create_file", "create_pdf", "edit_pdf"] },
};

const YOUTUBE_URL_RE = /(?:youtube\.com|youtu\.be)\//i;

function allGroups(toolNames, customTools, lazyMcp, serverOf, deferLibrary) {
  const groups = [];
  for (const [id, g] of Object.entries(BUILTIN_TOOL_GROUPS)) {
    if (id === "library" && !deferLibrary) continue; // loaded up front on the home and editor pages
    const tools = g.tools.filter((n) => toolNames.includes(n));
    if (tools.length) groups.push({ id, purpose: g.purpose, tools, builtin: true });
  }
  if (lazyMcp) {
    const byServer = new Map();
    for (const t of customTools) {
      const server = serverOf?.(t.name);
      if (!server) continue;
      if (!byServer.has(server)) byServer.set(server, []);
      byServer.get(server).push(t.name);
    }
    for (const [server, tools] of byServer) {
      groups.push({ id: `mcp:${server}`, purpose: `tools of the connected server "${server}" (${tools.length})`, tools, builtin: false });
    }
  }
  return groups;
}

function isActive(group, history) {
  for (const m of history) {
    if (m?.role === "assistant") {
      for (const tc of m.toolCalls || []) {
        if (group.tools.includes(tc.name)) return true;
        if (tc.name === "activate_tools" && [].concat(tc.input?.groups || []).includes(group.id)) return true;
      }
    } else if (m?.role === "tool" && group.tools.includes(m.toolName)) {
      return true;
    } else if (m?.role === "user" && group.id === "youtube" && YOUTUBE_URL_RE.test(String(m.content || ""))) {
      return true;
    }
  }
  if (!group.builtin) return false;
  const lastUser = [...history].reverse().find((m) => m?.role === "user" && !m.hidden);
  return !!(lastUser?.isSlashCommand || String(lastUser?.content || "").trim().startsWith("/"));
}

/**
 * @returns {{toolNames: string[]|undefined, customTools: object[], deferred: Array<{id: string, purpose: string, tools: string[]}>}}
 */
export function resolveActiveTools({ toolNames, customTools = [], history = [], lazyMcp = false, serverOf, deferLibrary = false } = {}) {
  const names = toolNames || [];
  const deferred = allGroups(names, customTools, lazyMcp, serverOf, deferLibrary).filter((g) => !isActive(g, history));
  const hidden = new Set(deferred.flatMap((g) => g.tools));
  const active = names.filter((n) => !hidden.has(n));
  if (deferred.length) active.push("activate_tools");
  return {
    toolNames: toolNames || deferred.length ? active : undefined,
    customTools: customTools.filter((t) => !hidden.has(t.name)),
    deferred,
  };
}

/** Result text of an activate_tools call. */
export function describeActivation(input, { toolNames, customTools = [], lazyMcp = false, serverOf, deferLibrary = false } = {}) {
  const groups = allGroups(toolNames || [], customTools, lazyMcp, serverOf, deferLibrary);
  const wanted = [].concat(input?.groups || []).map(String);
  const found = groups.filter((g) => wanted.includes(g.id));
  if (!found.length) return `Unknown tool group. Valid ids: ${groups.map((g) => g.id).join(", ") || "none"}.`;
  return `Loaded, available from your next step: ${found.flatMap((g) => g.tools).join(", ")}.`;
}
