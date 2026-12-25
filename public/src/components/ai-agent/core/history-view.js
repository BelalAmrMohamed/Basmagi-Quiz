// =============================================================================
// core/history-view.js
// Draws a whole conversation (stored or branched) into the message area, from the pure plan in history-render.js.
// Every DOM helper is injected, so the same code runs in the page and against a fake DOM in tests.
// =============================================================================

import { buildHistoryRenderPlan } from "./history-render.js";
import { toolErrorMessage } from "./model-context.js";
import { createToolGroupAccordion } from "../components/tool-group.js";
import { createPlanCard } from "../components/plan-card.js";

export function createHistoryView({
  document, messagesEl, appendMessage, buildThinkingBlock, createToolCallCard, renderResultCard, renderCreatorCard,
  appendResultCardsGroup, detectDirection,
}) {
  function render(history) {
    // Same placement as live turns: a response's result cards are shown as one group after its last message
    // (i.e. right before the next user message, or at the end of the conversation).
    const pendingCards = [];
    const flushPendingCards = () => appendResultCardsGroup(pendingCards.splice(0));
    const thinkingBlockFor = (thinking) => buildThinkingBlock(thinking.parts, { dir: detectDirection(thinking.directionText), durationMs: thinking.durationMs });
    let planCard = null; // one per turn
    for (const entry of buildHistoryRenderPlan(history)) {
      const m = history[entry.index];
      if (m.role === "user") planCard = null;
      if (entry.kind === "tool" && m.toolName === "update_plan" && !m.isError) {
        if (planCard) planCard.update(entry.toolInput);
        else messagesEl.appendChild((planCard = createPlanCard(entry.toolInput, document)));
      } else if (entry.kind === "tool") {
        const card = createToolCallCard({
          id: m.toolCallId,
          name: m.toolName || "tool",
          input: entry.toolInput || {},
          status: m.isError ? "error" : "success",
          result: !m.isError ? m.content : "",
          error: m.isError ? toolErrorMessage(m.content) : "",
        });
        // Group consecutive tool cards into a collapsible accordion (matches live rendering)
        const prevGroup = messagesEl.lastElementChild;
        if (prevGroup && prevGroup.classList.contains("ai-agent-tool-group") && typeof prevGroup.addCard === "function") {
          prevGroup.addCard(card);
        } else {
          const group = createToolGroupAccordion(document);
          group.addCard(card);
          messagesEl.appendChild(group);
        }
        const resultCard = renderResultCard(m.content);
        const creatorCard = resultCard ? null : renderCreatorCard(m.content);
        if (resultCard || creatorCard) pendingCards.push(resultCard || creatorCard);
      } else if (entry.kind === "tool-call") {
        // Empty assistant message that only triggers tools: drawn by its tool cards. When it starts the turn's
        // thinking, the turn's single block is drawn here.
        if (entry.thinking) {
          const wrap = document.createElement("div");
          wrap.className = "ai-agent-msg-wrap ai-agent-msg-wrap--assistant";
          wrap.appendChild(thinkingBlockFor(entry.thinking));
          messagesEl.appendChild(wrap);
        }
      } else {
        if (entry.flushCardsFirst) flushPendingCards();
        const msgEl = appendMessage(m.role, m.content, m.attachments, entry.index);
        if (entry.thinking) msgEl.parentElement.insertBefore(thinkingBlockFor(entry.thinking), msgEl);
      }
    }
    flushPendingCards();
  }
  return { render };
}
