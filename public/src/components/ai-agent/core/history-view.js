import { createCodeRunCard } from "../components/code-run-card.js";
import { createPluginSuggestionCard } from "../components/code-plugin-view.js";
// =============================================================================
// core/history-view.js
// Draws a whole conversation (stored or branched) into the message area, from the pure plan in history-render.js.
// Every DOM helper is injected, so the same code runs in the page and against a fake DOM in tests.
// =============================================================================

import { buildHistoryRenderPlan } from "./history-render.js";
import { toolErrorMessage } from "./model-context.js";
import { createAskSummary, buildAskRecord, collapseOlderAskSummaries } from "../components/ask-summary.js";
import { createSubagentCard } from "../components/subagent-card.js";
import { createImageReadCard } from "../components/image-read-card.js";
import { createPlanCard } from "../components/plan-card.js";

export function createHistoryView({
  document, messagesEl, appendMessage, buildThinkingBlock, updateThinkingBlock, createToolCallCard, renderResultCard, renderCreatorCard,
  appendResultCardsGroup, detectDirection, addToolToBlock,
}) {
  // Questions or sub-agents whose turn was stopped (or the page reloaded) have no stored result.
  function drawUnanswered(history, index) {
    for (const tc of history[index]?.toolCalls || []) {
      if (tc.name !== "ask_user" && tc.name !== "run_subagent") continue;
      if (history.some((x, i) => i > index && x.role === "tool" && x.toolCallId === tc.id)) continue;
      messagesEl.appendChild(tc.name === "ask_user"
        ? createAskSummary(buildAskRecord(tc.input, [], "cancelled"), { document })
        : createSubagentCard(tc.progress ? { ...tc.progress, status: "failed", endedAt: tc.progress.startedAt, error: "Interrupted before it finished." } : {
          title: tc.input?.title || tc.input?.task || "Sub-agent", task: tc.input?.task || "", status: "failed",
          startedAt: 0, endedAt: 0, calls: [], usage: {}, result: "", error: "Interrupted before it finished.",
        }, { document }));
    }
  }

  function render(history) {
    // Same placement as live turns: a response's result cards are shown as one group after its last message
    // (i.e. right before the next user message, or at the end of the conversation).
    const pendingCards = [];
    const flushPendingCards = () => appendResultCardsGroup(pendingCards.splice(0));
    // The open block: thinking and tool cards collect in it until a visible answer or the next user message.
    let block = null;
    const blockFor = (dir, before) => {
      if (block) return block;
      block = buildThinkingBlock(undefined, { dir });
      const wrap = document.createElement("div");
      wrap.className = "ai-agent-msg-wrap ai-agent-msg-wrap--assistant";
      wrap.appendChild(block);
      if (before) before.parentElement.insertBefore(wrap, before);
      else messagesEl.appendChild(wrap);
      return block;
    };
    const addThinking = (m, before) => {
      if (!m.thinking) return;
      const dir = detectDirection(m.content || m.thinking);
      const target = blockFor(dir, before);
      const step = [...target.querySelector(".ai-agent-thinking-body").children].filter((c) => !c.dataset?.toolName).length;
      updateThinkingBlock(target, { text: m.thinking, step, dir, addDurationMs: m.thinkingMs || 0 });
    };
    let planCard = null; // one per turn
    for (const entry of buildHistoryRenderPlan(history)) {
      const m = history[entry.index];
      if (m.role === "user") planCard = null;
      if (entry.kind === "tool" && m.toolName === "update_plan" && !m.isError) {
        if (planCard) planCard.update(entry.toolInput);
        else messagesEl.appendChild((planCard = createPlanCard(entry.toolInput, document)));
      } else if (entry.kind === "tool" && m.subagent) {
        messagesEl.appendChild(createSubagentCard(m.subagent, { document }));
      } else if (entry.kind === "tool" && m.codeRun) {
        messagesEl.appendChild(createCodeRunCard(m.codeRun));
      } else if (entry.kind === "tool" && m.imageView) {
        messagesEl.appendChild(createImageReadCard(m.imageView, { document }));
      } else if (entry.kind === "tool" && m.askRecord) {
        messagesEl.appendChild(createAskSummary(m.askRecord, { document }));
      } else if (entry.kind === "tool") {
        const card = createToolCallCard({
          id: m.toolCallId,
          name: m.toolName || "tool",
          input: entry.toolInput || {},
          status: m.isError ? "error" : "success",
          result: !m.isError ? m.content : "",
          error: m.isError ? toolErrorMessage(m.content) : "",
        });
        addToolToBlock(blockFor("rtl"), card, m.toolName || "tool");
        const resultCard = renderResultCard(m.content);
        const creatorCard = resultCard ? null : renderCreatorCard(m.content);
        if (resultCard || creatorCard) pendingCards.push(resultCard || creatorCard);
        const suggestion = m.toolName === "suggest_plugin" && !m.isError && createPluginSuggestionCard(entry.toolInput);
        if (suggestion) messagesEl.appendChild(suggestion);
      } else if (entry.kind === "tool-call") {
        // Empty assistant message that only triggers tools: its thinking joins the block its tool cards go into.
        addThinking(m);
      } else {
        if (entry.flushCardsFirst) flushPendingCards();
        if (m.role === "user") block = null;
        const msgEl = appendMessage(m.role, m.content, m.attachments, entry.index);
        if (m.role === "assistant") {
          addThinking(m, msgEl);
          block = null;
        }
      }
      drawUnanswered(history, entry.index);
    }
    flushPendingCards();
    collapseOlderAskSummaries(messagesEl);
  }
  return { render };
}
