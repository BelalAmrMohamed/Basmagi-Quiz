// Local per-tool counters. Nothing is sent anywhere.
export const TOOL_STATS_KEY = "ai_agent_tool_stats_v1";

export function readToolStats() {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(TOOL_STATS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

/** @param {"ok"|"error"|"declined"} outcome */
export function recordToolStat(name, outcome, error) {
  try {
    const key = String(name || "").startsWith("mcp__") ? "mcp" : String(name || "unknown");
    const stats = readToolStats();
    const row = stats[key] || { calls: 0, errors: 0, declined: 0, lastError: "" };
    row.calls++;
    if (outcome === "error") {
      row.errors++;
      row.lastError = String(error || "").slice(0, 200);
    }
    if (outcome === "declined") row.declined++;
    stats[key] = row;
    globalThis.localStorage.setItem(TOOL_STATS_KEY, JSON.stringify(stats));
  } catch {
    // storage blocked or full
  }
}

export function resetToolStats() {
  try { globalThis.localStorage?.removeItem(TOOL_STATS_KEY); } catch { /* blocked */ }
}
