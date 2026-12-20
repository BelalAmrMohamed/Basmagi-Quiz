// =============================================================================
// core/history-render.js
// PURE (no DOM). What a stored/branched conversation looks like when it is drawn: one entry per message saying
// WHAT to draw, so loadConversation and loadBranch share one renderer (ai-agent-chat.js::renderHistory) and
// cannot drift apart again (the branch path once drew no thinking blocks and no tool cards).
//
// Entry kinds:
//   "tool"      a tool result -> a tool card (`toolInput` found in the assistant message that made the call)
//   "tool-call" an assistant message that only triggers tools -> nothing, or the turn's thinking block
//   "message"   any other message -> a bubble; a user bubble first flushes the pending result cards
// `thinking` is set on the ONE entry of a turn where its single block is drawn (see groupTurnThinking).
// =============================================================================

import { groupTurnThinking } from "./thinking-turns.js";

const isTool = (m) => m?.role === "tool" || m?.type === "tool-result";
const isToolCallStep = (m) => m?.role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length > 0 && !m.content;
const isEmptyInput = (input) => !input || (typeof input === "object" && Object.keys(input).length === 0);

/** The input of the call a tool result answers: its own, else the matching toolCall of an earlier assistant message. */
export function findToolInput(messages, index) {
  const m = messages[index];
  if (!isEmptyInput(m?.input)) return m.input;
  for (let j = index - 1; j >= 0; j--) {
    const prev = messages[j];
    if (prev?.role === "assistant" && Array.isArray(prev.toolCalls)) {
      const match = prev.toolCalls.find((tc) => (m.toolCallId && tc.id === m.toolCallId) || tc.name === m.toolName);
      if (match?.input) return match.input;
    }
  }
  return m?.input || {};
}

/**
 * @param {object[]} messages
 * @returns {Array<{index: number, kind: "tool"|"tool-call"|"message", toolInput?: object,
 *   flushCardsFirst?: boolean, thinking?: {parts: string[], durationMs: number, directionText: string}|null}>}
 */
export function buildHistoryRenderPlan(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const groups = groupTurnThinking(list);
  const thinkingAt = (index) => {
    const group = groups.get(index);
    if (!group) return null;
    // The block's direction follows the turn's answer (the last assistant text of the turn), like a live one.
    let answer = "";
    for (let j = group.turnEnd; j >= group.indices[0] && !answer; j--) {
      if (list[j]?.role === "assistant" && typeof list[j].content === "string") answer = list[j].content;
    }
    return { parts: group.parts, durationMs: group.durationMs, directionText: answer || group.parts[0] };
  };
  return list.map((m, index) => {
    if (isTool(m)) return { index, kind: "tool", toolInput: findToolInput(list, index) };
    if (isToolCallStep(m)) return { index, kind: "tool-call", thinking: thinkingAt(index) };
    return { index, kind: "message", flushCardsFirst: m?.role === "user", thinking: m?.role === "assistant" ? thinkingAt(index) : null };
  });
}
