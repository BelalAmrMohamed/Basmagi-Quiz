// =============================================================================
// core/turn-runner.js
// Runs ONE user turn end to end: resolves context and auth, drives the agent
// loop, executes tool calls (with undo support) and reports everything back
// through callbacks. It has NO DOM access, so ai-agent-chat.js only supplies
// the UI pieces (see `ui` below) and this file can be tested in plain Node.
//
// Extracted from resendLastUserTurn() in ai-agent-chat.js with no behaviour
// change (Phase 6a of docs/plans/ai-agent-improvements-plan.md).
// =============================================================================

import { runAgentLoop, newTurnId, getToolCallSignature } from "./agent-loop.js";
import { createToolContext } from "./undo.js";
import { askHelper } from "./helper-llm.js";
import { maybeCompact, selectCompacted, validCompaction } from "./compaction.js";
import { recordToolStat } from "./tool-stats.js";
import { pick } from "./ui-strings.js";
import { lastUserMessage, replyLanguageLine, wrapLibraryContext, wrapSessionContext, formatSessionContext } from "./model-context.js";

export const ATTACHMENT_TOOLS = ["fetch_attached_quiz", "fetch_attached_lesson", "search_attached_content"];

/** Every platform attachment sent anywhere in the conversation (tools may read any of them). */
export function collectConversationAttachments(history) {
  return (history || []).flatMap((m) => (m?.attachments || []).filter((a) => ["quiz", "lesson", "course", "folder", "youtube"].includes(a?.kind)));
}

/**
 * Folder/course attachments that appear again in a later message: the older copies are sent in compact
 * form (the tree travels once, in the latest message that carries it).
 */
export function findSupersededTreeAttachments(history) {
  const latestById = new Map();
  const all = [];
  for (const m of history || []) {
    for (const a of m?.attachments || []) {
      if ((a?.kind === "folder" || a?.kind === "course") && Array.isArray(a.payload?.tree) && a.id != null) {
        latestById.set(String(a.id), a);
        all.push(a);
      }
    }
  }
  return new Set(all.filter((a) => latestById.get(String(a.id)) !== a));
}

/**
 * @param {object} deps
 * @param {object[]} deps.history  live conversation (mutated by the loop)
 * @param {AbortSignal} deps.signal
 * @param {Set<string>} deps.sessionExecutedTools
 * @param {string[]} deps.pendingUndoNotes  labels of undone changes; pushed to by undo
 * @param {object} deps.settings
 * @param {string} deps.settings.provider
 * @param {string} [deps.settings.model]
 * @param {string} [deps.settings.effort]
 * @param {string} [deps.settings.ownKey]
 * @param {boolean} deps.settings.hasOwnKey
 * @param {string} deps.settings.systemPrompt
 * @param {string} [deps.settings.replyLanguage]  the reply-language setting: "auto" (default) or a language name
 * @param {boolean} [deps.settings.enableTools]
 * @param {string[]} [deps.settings.toolNames]
 * @param {string|Function|null} [deps.settings.contextPrompt]
 * @param {object[]|Function|null} [deps.settings.contextSummary]
 * @param {object} deps.auth  { isAdminAuthenticated, getAdminToken, isJwtExpired, getUserToken }
 * @param {(url: string) => string} deps.apiUrl
 * @param {(m: object) => object} deps.serializeWireMessage
 * @param {Function} [deps.onToolCall]
 * @param {() => Function|null} [deps.getAttachmentToolHandler]
 * @param {(text: string) => (HTMLElement|null)} deps.renderResultCard
 * @param {(text: string) => (HTMLElement|null)} deps.renderCreatorCard
 * @param {() => Promise<void>} deps.persist  saves the conversation
 * @param {() => void} [deps.onLibraryChanged]  called after a tool that changed the library (drops cached lookups)
 * @param {() => Promise<unknown>} [deps.beforeTurn]  awaited before the first model call (best effort, errors are
 *   ignored): the chat panel uses it to finish restoring the attachments of a reopened chat, so the model gets
 *   the real folder trees and not just their titles
 * @param {object} deps.ui  DOM-side callbacks:
 *   onThinking(thinking), onAssistantMessage(text, thinking), setStep({label,kind,step}),
 *   resetToolGroup(), addToolCard(tc) -> card, flushResultCards(cards), showError(msg, debug?), finish()
 */
/** Tools that create / change / remove / restore library items: restored attachments must be looked up again afterwards. */
export const LIBRARY_MUTATING_TOOL = /^(?:create_quiz|create_lesson|create_notebook|create_folder|create_course|edit_quiz|edit_item|delete_quiz|delete_item|move_item|add_youtube|remove_youtube|add_lesson_section|add_lesson_question|restore_trash_item)$/;

/** `Tokens: 41K in · 410 out · 2 tools · 14.2s` (tools and time are omitted when zero/unknown). */
export function formatUsageLine({ input = 0, output = 0, tools = 0, durationMs = 0 } = {}) {
  const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
  const parts = [`Tokens: ${short.format(input)} in`, `${short.format(output)} out`];
  if (tools) parts.push(`${tools} ${tools === 1 ? "tool" : "tools"}`);
  if (durationMs) {
    const seconds = durationMs / 1000;
    parts.push(seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`);
  }
  return parts.join(" · ");
}

export async function runTurn(deps) {
  const startedAt = Date.now();
  let toolCount = 0;
  const total = { input: 0, output: 0 };
  const {
    history, signal, sessionExecutedTools, pendingUndoNotes, settings, auth, apiUrl, serializeWireMessage,
    onToolCall, getAttachmentToolHandler, renderResultCard, renderCreatorCard, persist, ui, beforeTurn, onLibraryChanged,
  } = deps;

  // One id per user message: the server charges the daily quota once per turnId
  // (every model round-trip of this message reuses it, so extra steps are free).
  const turnId = newTurnId();
  // Tool cards of this turn by call id, so a handler's registerUndo() can reach its card.
  const cardsByCallId = new Map();
  // Result cards produced by this turn's tools; flushed below the response in `finally`.
  const pendingResultCards = [];

  const hasOwnKey = !!settings.hasOwnKey;

  const resolvedContextPrompt =
    typeof settings.contextPrompt === "function" ? settings.contextPrompt() : settings.contextPrompt;
  const resolvedContextSummary =
    typeof settings.contextSummary === "function" ? settings.contextSummary() : settings.contextSummary;
  const summaryText =
    Array.isArray(resolvedContextSummary) && resolvedContextSummary.length
      ? `The user's current quizzes:\n${resolvedContextSummary
        .map((q) => `- ${q.title} (${q.questionCount} questions, ${q.types || "unspecified"})`)
        .join("\n")}`
      : "";
  const combinedContext = [resolvedContextPrompt, summaryText].filter(Boolean).join("\n\n");

  const resolvedSessionRaw =
    typeof settings.sessionContext === "function" ? settings.sessionContext() : settings.sessionContext;
  const sessionContextText = formatSessionContext(resolvedSessionRaw);

  const lastUser = lastUserMessage(history);

  try {
    let authToken = null;
    if (!hasOwnKey) {
      const adminToken = auth.isAdminAuthenticated() ? auth.getAdminToken() : null;
      const adminUsable = !!adminToken && !auth.isJwtExpired(adminToken);
      authToken = adminUsable ? adminToken : await auth.getUserToken();
    }
    const useOwnKeyNow = hasOwnKey && !authToken;

    if (typeof beforeTurn === "function") {
      try { await beforeTurn(); } catch (prepError) { console.warn("[ai-agent-chat] beforeTurn failed:", prepError); }
      if (signal?.aborted) return { success: false, aborted: true };
    }

    const ask = (systemPrompt, text) => askHelper({
      apiUrl,
      provider: settings.provider,
      useOwnKey: useOwnKeyNow,
      ownKey: settings.ownKey,
      authToken,
      turnId,
      systemPrompt,
      text,
      signal,
    });

    let compaction = null;
    if (deps.compaction) {
      compaction = deps.compaction.get();
      if (!validCompaction(history, compaction)) compaction = null;
      const next = await maybeCompact({
        history,
        compaction,
        serialize: (m) => serializeWireMessage(m),
        ask,
        onStart: () => ui.setStep({ label: pick({ ar: "جاري تلخيص الرسائل الأقدم…", en: "Summarizing older messages…" }), kind: "thinking" }),
      });
      if (signal?.aborted) return { success: false, aborted: true };
      compaction = next || compaction;
      deps.compaction.set(compaction);
    }
    const firstKept = compaction ? selectCompacted(history, compaction)[0] : history[0];
    const summaryBlock = compaction ? `<conversation_summary>\n${compaction.text.replace(/<\/?conversation_summary>/g, "")}\n</conversation_summary>` : "";

    const loopResult = await runAgentLoop({
      selectMessages: (all) => selectCompacted(all, compaction),
      history,
      systemPrompt: settings.systemPrompt,
      provider: settings.provider,
      model: settings.model,
      effort: settings.effort || undefined,
      useOwnKey: useOwnKeyNow,
      ownKey: useOwnKeyNow ? settings.ownKey : undefined,
      authToken,
      enableTools: settings.enableTools,
      toolNames: settings.toolNames || undefined,
      customTools: settings.customTools || undefined,
      turnId,
      signal,
      apiUrl,
      toWireMessage: (m) => {
        const wire = serializeWireMessage(m, { compactAttachmentIds: findSupersededTreeAttachments(history) });
        if (wire.role !== "user") return wire;
        const prefix = [];
        if (m === firstKept && combinedContext) prefix.push(wrapLibraryContext(combinedContext));
        if (m === firstKept && summaryBlock) prefix.push(summaryBlock);
        if (m === lastUser && sessionContextText) prefix.push(wrapSessionContext(sessionContextText));
        if (prefix.length) wire.content = [...prefix, wire.content].filter(Boolean).join("\n\n");
        // The turn being answered ends with one English line pointing at <user_message> (language-free in Auto; names the language only when the user chose one), so Arabic
        // context, attachments and tool results above it cannot decide the reply language. Also on attachment-only turns.
        if (m === lastUser) {
          wire.content = [wire.content, replyLanguageLine(settings.replyLanguage)].filter(Boolean).join("\n\n");
        }
        return wire;
      },
      sessionExecutedTools,
      onUsage: (usage) => {
        total.input += usage.input;
        total.output += usage.output;
      },
      onThinking: (thinking) => ui.onThinking(thinking),
      onAssistantMessage: (text, thinking) => ui.onAssistantMessage(text, thinking),
      onAssistantStream: ui.onAssistantStream,
      onStepChange: (info) => {
        // A new thinking phase = new agent step: reset group so next batch gets its own wrapper.
        if (info?.kind === "thinking") ui.resetToolGroup();
        ui.setStep(info);
      },
      onToolCallStart: (tc) => {
        const card = ui.addToolCard(tc);
        if (tc.id) cardsByCallId.set(tc.id, card);
        return card;
      },
      confirmToolCall: typeof ui.confirmToolCall === "function"
        ? async (tc, card, sig) => {
          const approved = await ui.confirmToolCall(tc, card, sig);
          if (!approved) recordToolStat(tc.name, "declined");
          return approved;
        }
        : undefined,
      executeToolCall: async (toolCall) => {
        toolCount += 1;
        const attachmentHandler = getAttachmentToolHandler ? getAttachmentToolHandler() : null;
        const handler = ATTACHMENT_TOOLS.includes(toolCall?.name) && attachmentHandler ? attachmentHandler : onToolCall;
        if (typeof handler !== "function") {
          throw new Error(`لا يوجد معالج متاح للأداة: ${toolCall?.name}`);
        }
        // Second argument: handlers may call ctx.registerUndo(...) (see core/undo.js).
        const sig = getToolCallSignature(toolCall);
        const card = cardsByCallId.get(toolCall?.id);
        const ctx = createToolContext(
          card,
          (label) => {
            sessionExecutedTools?.delete?.(sig);
            pendingUndoNotes.push(label);
          },
          { attachments: collectConversationAttachments(history), history, askHelper: ask, turnId },
        );
        // Attach single-card manual retry for retryable failures.
        card?.setRetry?.(async () => {
          card.updateStatus?.("running");
          try {
            const retried = await handler(toolCall, ctx);
            if (LIBRARY_MUTATING_TOOL.test(String(toolCall?.name || ""))) onLibraryChanged?.();
            card.updateStatus?.("success", { result: typeof retried === "string" ? retried : JSON.stringify(retried ?? "") });
            if (retried) {
              const rc = renderResultCard(retried) || renderCreatorCard(retried);
              if (rc) ui.flushResultCards([rc]);
            }
          } catch (retryErr) {
            card.updateStatus?.("error", {
              error: retryErr?.userMessage || retryErr?.message || "فشل تنفيذ الأداة.",
              canRetry: !retryErr?.nonRetryable,
            });
          }
        });
        let resultText;
        try {
          resultText = await handler(toolCall, ctx);
        } catch (toolErr) {
          recordToolStat(toolCall?.name, "error", toolErr?.agentMessage || toolErr?.message);
          throw toolErr;
        }
        recordToolStat(toolCall?.name, "ok");
        if (LIBRARY_MUTATING_TOOL.test(String(toolCall?.name || ""))) onLibraryChanged?.();
        if (resultText) {
          const resultCard = renderResultCard(resultText);
          const creatorCard = resultCard ? null : renderCreatorCard(resultText);
          if (resultCard || creatorCard) {
            pendingResultCards.push(resultCard || creatorCard);
          }
        }
        return resultText;
      },
      onHistoryPersist: async () => {
        try {
          await persist();
        } catch (histErr) {
          console.error("[ai-agent-chat] failed to save conversation:", histErr);
        }
      },
    });

    if (loopResult?.error) {
      if (loopResult.suggestModel) ui.showError(loopResult.error, loopResult.debug, false, true);
      else if (loopResult.transient) ui.showError(loopResult.error, loopResult.debug, true);
      else ui.showError(loopResult.error, loopResult.debug);
    }
    return loopResult;
  } catch (err) {
    if (err?.name === "AbortError" || signal?.aborted) {
      return { success: false, aborted: true };
    }
    console.error("[ai-agent-chat] request failed:", err);
    ui.showError("تعذر الاتصال بالخادم. حاول مرة أخرى.");
    return { success: false, error: "request failed" };
  } finally {
    // Cards go at the very bottom of this response (after the final text),
    // also when the turn errored or was stopped after items were created.
    ui.flushResultCards(pendingResultCards);
    if (total.input || total.output) ui.showUsage?.({ ...total, tools: toolCount, durationMs: Date.now() - startedAt });
    ui.finish();
  }
}
