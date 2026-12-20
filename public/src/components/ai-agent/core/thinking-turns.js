// =============================================================================
// core/thinking-turns.js
// PURE (no DOM). One reply can take many agent steps (think -> tool -> think -> … -> answer), and every step
// may carry its own thinking text. The chat shows ONE thinking block per user turn: this file groups the stored
// steps of a reopened chat into those blocks and adds up their durations.
// =============================================================================

/** Sum of the finite, positive durations (ms) in a list; anything else counts as 0. */
export function sumThinkingMs(durations) {
  return (durations || []).reduce((total, ms) => total + (Number.isFinite(ms) && ms > 0 ? ms : 0), 0);
}

/**
 * Groups the thinking of a conversation by turn. A turn runs from a (non-hidden) user message to the next one;
 * every assistant message in it that carries `thinking` — tool-call steps included — joins one group, in order.
 * @param {Array<{role: string, hidden?: boolean, thinking?: string, thinkingMs?: number}>} messages
 * @returns {Map<number, {indices: number[], parts: string[], durationMs: number, turnEnd: number}>}
 *   keyed by the index of the FIRST message of the turn that carries thinking (where the block is drawn);
 *   `turnEnd` is the index of the turn's last message.
 */
export function groupTurnThinking(messages) {
  const groups = new Map();
  let current = null;
  (messages || []).forEach((m, i) => {
    if (m?.role === "user" && !m.hidden) { current = null; return; }
    if (current) current.turnEnd = i;
    if (m?.role !== "assistant" || typeof m.thinking !== "string" || !m.thinking.trim()) return;
    if (!current) {
      current = { indices: [], parts: [], durations: [], turnEnd: i };
      groups.set(i, current);
    }
    current.indices.push(i);
    current.parts.push(m.thinking.trim());
    current.durations.push(m.thinkingMs);
  });
  for (const [key, g] of groups) {
    groups.set(key, { indices: g.indices, parts: g.parts, durationMs: sumThinkingMs(g.durations), turnEnd: g.turnEnd });
  }
  return groups;
}
