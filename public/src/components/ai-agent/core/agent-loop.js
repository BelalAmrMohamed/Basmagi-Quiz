// =============================================================================
// public/src/components/ai-agent/core/agent-loop.js
// Agentic Multi-Step Loop Orchestrator:
// - Manages multi-turn reasoning and tool invocation cycles.
// - Routes tool execution errors back to the model as role="tool" error results
//   with self-correction guidance. There is NO cap on how many times a tool may
//   be used or retried in a turn: the model decides when it is done.
// - Dispatches parallel tool calls and notifies UI listeners of status changes.
// - Supports clean abort/cancellation at any point in the cycle.
// =============================================================================

// Runaway-loop safety ceiling only (model round-trips in ONE user turn). It is
// deliberately far above any real workflow; pass `maxDepth: Infinity` to lift it.
import { toWireWithImages } from "./image-view.js";
import { trimContext } from "./context-trim.js";
import { readSse } from "./sse.js";
import { TOOL_ERROR_HEADER } from "./model-context.js";
import { getToolStatusLabel, DESTRUCTIVE_TOOLS } from "./tool-meta.js";
import { installWireDebugActions, isWireDebugEnabled, wireRecorder } from "./wire-debug.js";
import { pick } from "./ui-strings.js";
import { canAutoRetryError, autoRetryDelayMs, retryCountdownLabel, retryingNowLabel, startRetryCountdown } from "./retry-policy.js";
import {
  GEMINI_MAX_RETRIES,
  parseRetryAfterHeaderMs,
  sleepWithAbort,
} from "../../../shared/gemini-retry.js";

export const DEFAULT_MAX_DEPTH = 50;
// If the model stops sending any bytes for this long, cancel the stalled request
// so the UI never hangs indefinitely (e.g. 10m+ on an upstream stall).
export const DEFAULT_STEP_TIMEOUT_MS = 90_000;
// If the model keeps re-issuing calls that were all already executed, stop after
// this many consecutive steps instead of looping forever.
const MAX_CONSECUTIVE_DUPLICATE_STEPS = 3;

// Read-only tools: they never change the library, so consecutive calls to them
// in one step may run in parallel. Any other tool is a barrier: it runs alone,
// in its original position, after everything before it has finished.
// Pass `parallelSafeTools: new Set()` to run everything strictly in sequence.
export const PARALLEL_SAFE_TOOLS = new Set([
  "search_library",
  "search_youtube",
  "list_youtube",
  "summarize_youtube",
  "parse_item_info",
  "get_user_activity",
  "get_quiz_history",
  "digest_source",
  "run_subagent",
  "view_image",
  "ocr_image",
  "check_usage",
  "list_trash",
  "get_creator_info",
  "get_authoring_guide",
  "load_skill",
  "read_skill_resource",
  "fetch_attached_quiz",
  "fetch_attached_lesson",
  "search_attached_content",
]);

export async function readChatResponse(response, { signal, onAssistantStream } = {}) {
  const contentType = response.headers?.get?.("content-type") || "";
  if (!contentType.toLowerCase().includes("text/event-stream")) return response.json().catch(() => ({}));
  let text = "";
  let thinking = "";
  let result = null;
  try {
    await readSse(response.body, { signal, onEvent: ({ event, data }) => {
    let payload = {};
    try { payload = JSON.parse(data); } catch { payload = { text: data }; }
    if (event === "text") text += payload.delta || "";
    else if (event === "thinking") thinking += payload.delta || "";
    else if (event === "done") result = payload;
    else if (event === "error") {
      const e = new Error(payload.error || "تعذر إكمال الطلب");
      if (payload.debug) e.debug = payload.debug; // technical text for the "copy details" button
      if (payload.transient) e.transient = true;
      if (typeof payload.retryable === "boolean") e.retryable = payload.retryable;
      if (Number.isFinite(payload.retryAfterMs)) e.retryAfterMs = payload.retryAfterMs;
      if (payload.reason) e.reason = payload.reason;
      if (payload.code) e.code = payload.code;
      if (payload.suggestModel) e.suggestModel = true;
      e.fromServer = true;
      throw e;
    }
    if ((event === "text" || event === "thinking") && typeof onAssistantStream === "function") {
      onAssistantStream({ text, thinking });
    }
    }});
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") {
      return { text, ...(thinking ? { thinking } : {}), _streamAborted: true };
    }
    // The connection broke mid-stream (not an error the server described).
    if (!error.fromServer) Object.assign(error, { retryable: true, reason: "network" });
    error.partial = { text, thinking };
    throw error;
  }
  if (result) return result;
  if (signal?.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
  if (!text && !thinking) {
    throw Object.assign(new Error("انتهى تدفق الإجابة قبل اكتماله"), { retryable: true, reason: "network" });
  }
  return { text, ...(thinking ? { thinking } : {}) };
}

// One id per USER message: every model round-trip of that message carries the
// same id, so the server charges the daily quota once per message, not once per
// step (see api/ai-agent/_quota.js).
export function newTurnId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// The loop's result for a failed request; turn-runner picks the error buttons from these fields.
function failure(info, message) {
  return {
    success: false,
    error: message || "تعذر إكمال الطلب",
    ...(info.debug || info.detail ? { debug: info.debug || String(info.detail) } : {}),
    ...(info.transient || info.retryable ? { transient: true } : {}),
    ...(info.reason ? { reason: info.reason } : {}),
    ...(info.suggestModel ? { suggestModel: true } : {}),
  };
}

function sanitizeToolOutput(val) {
  if (val == null) return "";
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

// Key-order-independent JSON, so {a:1,b:2} and {b:2,a:1} are the same call.
function stableStringify(val) {
  if (val === null || typeof val !== "object") return JSON.stringify(val) ?? "null";
  if (Array.isArray(val)) return `[${val.map(stableStringify).join(",")}]`;
  return `{${Object.keys(val)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(val[k])}`)
    .join(",")}}`;
}

// Stateful or re-runnable tools: never skip them as duplicates across steps,
// because workspace files, cells, or user activity may have changed since the last call.
export const RE_RUNNABLE_TOOLS = new Set([
  "update_plan",
  "notebook_run_cell",
  "notebook_run_all",
  "get_user_activity",
]);

// A call is a duplicate ONLY if its name AND its complete input are identical.
// (The old signature looked at just a title/name field, so e.g. every
// search_library call, which has none, shared one signature and the second
// search was silently skipped as a "duplicate".)
export function getToolCallSignature(toolCall) {
  const name = toolCall?.name || "";
  let input = "";
  try {
    input = stableStringify(toolCall?.input || {});
  } catch {
    input = String(Math.random());
  }
  return `${name}::${input}`;
}

// Marks the cards of every call from `fromIndex` on as aborted (the call at
// `fromIndex` itself is the one that was running when the user stopped).
function markAborted(queue, fromIndex) {
  for (let j = fromIndex; j < queue.length; j++) {
    const card = queue[j].card;
    if (card?.updateStatus) card.updateStatus("aborted");
  }
}

/**
 * Executes a full agent turn, handling recursive model calls and tool executions.
 *
 * @param {object} params
 * @param {Array<object>} params.history - Live conversation history array
 * @param {string} params.systemPrompt
 * @param {string} params.provider
 * @param {string} [params.model]
 * @param {string} [params.effort]
 * @param {boolean} [params.useOwnKey]
 * @param {string} [params.ownKey]
 * @param {string} [params.authToken]
 * @param {boolean} [params.enableTools=true]
 * @param {string[]} [params.toolNames]
 * @param {AbortSignal} params.signal
 * @param {(url: string) => string} params.apiUrl
 * @param {(toolCall: object, signal: AbortSignal) => Promise<string>} params.executeToolCall
 * @param {(toolCall: object) => object} [params.onToolCallStart] - Returns tool card instance
 * @param {(text: string, thinking?: string) => void} [params.onAssistantMessage]
 * @param {(partial: {text: string, thinking: string}) => void} [params.onAssistantStream]
 * @param {(thinking: string) => void} [params.onThinking]
 * @param {(info: { label: string, kind: string, step?: string }) => void} [params.onStepChange]
 * @param {() => Promise<void>} [params.onHistoryPersist]
 * @param {Set<string>} [params.sessionExecutedTools]
 * @param {number} [params.maxDepth=50] - runaway-loop safety ceiling only
 * @param {Set<string>} [params.parallelSafeTools] - read-only tool names whose
 *   consecutive calls in one step run in parallel (default PARALLEL_SAFE_TOOLS).
 * @param {string} [params.turnId] - one uuid per user message, sent on every step
 *   (the server charges the daily quota once per turnId). Generated when omitted.
 * @returns {Promise<{ success: boolean, aborted?: boolean, error?: string }>}
 */
export async function runAgentLoop(params) {
  const {
    history,
    systemPrompt,
    provider,
    model,
    effort,
    useOwnKey,
    ownKey,
    authToken,
    enableTools = true,
    toolNames,
    customTools,
    signal,
    apiUrl,
    executeToolCall,
    onToolCallStart,
    confirmToolCall,
    onAssistantMessage,
    onAssistantStream,
    onUsage,
    onThinking,
    onStepChange,
    onHistoryPersist,
    sessionExecutedTools = new Set(),
    maxDepth = DEFAULT_MAX_DEPTH,
    toWireMessage,
    turnId = newTurnId(),
    parallelSafeTools = PARALLEL_SAFE_TOOLS,
    retrySleep = sleepWithAbort,
    retryRandom = Math.random,
    stepTimeoutMs = DEFAULT_STEP_TIMEOUT_MS,
  } = params;

  const toolErrorCounts = new Map(); // informational only: never blocks a retry
  const activeToolCards = new Map();
  let consecutiveDuplicateSteps = 0;
  let ranAnyToolInTurn = false;
  let emittedTextInTurn = false;
  let emptyReplyNudged = false;

  for (let depth = 0; depth < maxDepth; depth++) {
    if (signal?.aborted) {
      return { success: false, aborted: true };
    }

    // Update status
    if (typeof onStepChange === "function") {
      const stepText = depth === 0 ? "" : `Step ${depth + 1}`;
      onStepChange({
        label: depth === 0 ? "Endeavoring…" : "Striving…",
        kind: "thinking",
        step: stepText,
      });
    }

    // Deferred tool loading: both lists may be functions, re-read on every step.
    const stepToolNames = typeof toolNames === "function" ? toolNames() : toolNames;
    const stepCustomTools = typeof customTools === "function" ? customTools() : customTools;

    // Build wire messages
    // Wire copy only: old tool results / attachments / heavy tool inputs are trimmed, `history` is untouched.
    const wireMessages = trimContext(
      toWireWithImages(params.selectMessages ? params.selectMessages(history) : history, toWireMessage || undefined),
      { trimOldToolInputs: true, debug: !!globalThis.__AI_AGENT_DEBUG_CONTEXT__ },
    );

    // Request from backend
    const headers = { "Content-Type": "application/json" };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;

    // How long this step thought: from its first thinking delta to its first answer delta (or the end of the
    // stream). Stored as `thinkingMs` so a reopened chat can show "Thought for Ns" (see core/thinking-turns.js).
    let thinkFrom = 0;
    let thinkTo = 0;
    const trackStream = (partial) => {
      const now = Date.now();
      if (partial.thinking && !thinkFrom) thinkFrom = now;
      if (partial.text && thinkFrom && !thinkTo) thinkTo = now;
      if (typeof onAssistantStream === "function") onAssistantStream(partial);
    };
    const thinkingFields = (thinking) => {
      if (!thinking) return {};
      const ms = thinkFrom ? Math.max(0, (thinkTo || Date.now()) - thinkFrom) : 0;
      return { thinking, ...(ms ? { thinkingMs: ms } : {}) };
    };

    // Auto retry for temporary errors (overload, 5xx, network, short rate limits), same turnId so the daily
    // quota is charged once. It only re-sends this step's request: tools from earlier steps are not re-run.
    /** Waits before the next attempt; false when the user stopped. */
    const waitForRetry = async (attempt, retryAfterMs) => {
      const delayMs = autoRetryDelayMs(attempt, { retryAfterMs, random: retryRandom });
      // The countdown ends with the wait: on the retry, or at once on Stop / chat switch (both abort the signal).
      const stopCountdown = startRetryCountdown(delayMs, (seconds) => {
        onStepChange?.({ label: retryCountdownLabel(seconds), kind: "retrying", step: `${attempt + 1}/${GEMINI_MAX_RETRIES}` });
      });
      try { await retrySleep(delayMs, signal); } catch { return false; } finally { stopCountdown(); }
      if (signal?.aborted) return false;
      onStepChange?.({ label: retryingNowLabel(), kind: "retrying", step: `${attempt + 1}/${GEMINI_MAX_RETRIES}` });
      return true;
    };

    let response;
    let data;
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) {
        return { success: false, aborted: true };
      }

      // Per-request idle timeout: aborts only this request if no bytes arrive
      // within `stepTimeoutMs`, resetting whenever stream chunks arrive.
      const stepController = new AbortController();
      let timedOut = false;
      let idleTimer = null;
      const clearIdleTimer = () => {
        if (idleTimer != null) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      };
      const bumpIdleTimer = () => {
        if (!Number.isFinite(stepTimeoutMs) || stepTimeoutMs <= 0) return;
        clearIdleTimer();
        idleTimer = setTimeout(() => {
          timedOut = true;
          try {
            stepController.abort(new DOMException("Request timed out", "TimeoutError"));
          } catch {
            stepController.abort();
          }
        }, stepTimeoutMs);
      };
      const onCallerAbort = () => {
        clearIdleTimer();
        try { stepController.abort(signal.reason); } catch { stepController.abort(); }
      };
      signal?.addEventListener?.("abort", onCallerAbort, { once: true });
      const trackStreamWithTimeout = (partial) => {
        bumpIdleTimer();
        trackStream(partial);
      };
      const cleanupAttemptSignal = () => {
        clearIdleTimer();
        signal?.removeEventListener?.("abort", onCallerAbort);
      };

      try {
        const requestBody = {
          provider,
          model: model || undefined,
          effort: effort || undefined,
          messages: wireMessages,
          useOwnKey: !!useOwnKey,
          ownKey: useOwnKey ? ownKey : undefined,
          systemPrompt,
          enableTools,
          toolNames: stepToolNames || undefined,
          customTools: Array.isArray(stepCustomTools) && stepCustomTools.length ? stepCustomTools : undefined,
          turnId,
          stream: true,
        };
        // Debug switch (off by default): remembers / logs exactly what the model gets, never the API key.
        if (isWireDebugEnabled() && attempt === 0) {
          installWireDebugActions();
          wireRecorder.record({ ...requestBody, ownKey: undefined });
        }
        bumpIdleTimer();
        response = await fetch(apiUrl("/api/ai-agent/chat"), {
          method: "POST",
          headers,
          signal: stepController.signal,
          body: JSON.stringify(requestBody),
        });
      } catch (fetchErr) {
        cleanupAttemptSignal();
        if (signal?.aborted) {
          return { success: false, aborted: true };
        }
        if (timedOut) {
          return {
            success: false,
            error: "انتهت مهلة انتظار رد النموذج (لم تصل بيانات لفترة طويلة). أعد المحاولة.",
            transient: true,
          };
        }
        if (fetchErr?.name === "AbortError") {
          return { success: false, aborted: true };
        }
        if (attempt < GEMINI_MAX_RETRIES) {
          if (!(await waitForRetry(attempt))) return { success: false, aborted: true };
          continue;
        }
        console.error("[agent-loop] request failed:", fetchErr);
        return failure({ reason: "network", retryable: true }, "تعذر الاتصال بالخادم. حاول مرة أخرى.");
      }

      try {
        data = await readChatResponse(response, { signal: stepController.signal, onAssistantStream: trackStreamWithTimeout });
      } catch (streamErr) {
        cleanupAttemptSignal();
        // Thinking alone can be retried (the next attempt redraws it); answer text cannot, it would repeat.
        const retry = !signal?.aborted && !timedOut && !streamErr.partial?.text && attempt < GEMINI_MAX_RETRIES
          && streamErr.retryable === true && canAutoRetryError(streamErr);
        if (retry) {
          thinkFrom = 0;
          thinkTo = 0;
          if (!(await waitForRetry(attempt, streamErr.retryAfterMs))) return { success: false, aborted: true };
          continue;
        }
        if (streamErr.partial?.text || streamErr.partial?.thinking) {
          history.push({ role: "assistant", content: streamErr.partial.text || "", ...thinkingFields(streamErr.partial.thinking) });
          if (typeof onHistoryPersist === "function") await onHistoryPersist().catch(() => { });
        }
        if (signal?.aborted) return { success: false, aborted: true };
        if (timedOut) {
          return {
            success: false,
            error: "انتهت مهلة انتظار رد النموذج أثناء التدفق. يمكنك إعادة المحاولة.",
            transient: true,
          };
        }
        if (streamErr?.name === "AbortError") return { success: false, aborted: true };
        return failure(streamErr, streamErr.message);
      }

      cleanupAttemptSignal();

      if (signal?.aborted) {
        if (data.text || data.thinking) {
          history.push({ role: "assistant", content: data.text || "", ...thinkingFields(data.thinking) });
          if (typeof onHistoryPersist === "function") await onHistoryPersist().catch(() => { });
        }
        return { success: false, aborted: true };
      }

      if (timedOut) {
        if (data.text || data.thinking) {
          history.push({ role: "assistant", content: data.text || "", ...thinkingFields(data.thinking) });
          if (typeof onHistoryPersist === "function") await onHistoryPersist().catch(() => { });
        }
        return {
          success: false,
          error: "انتهت مهلة انتظار رد النموذج (لم تصل بيانات لفترة طويلة). أعد المحاولة.",
          transient: true,
        };
      }

      if (data._streamAborted) {
        if (data.text || data.thinking) {
          history.push({ role: "assistant", content: data.text || "", ...thinkingFields(data.thinking) });
          if (typeof onHistoryPersist === "function") await onHistoryPersist().catch(() => { });
        }
        return { success: false, aborted: true };
      }

      if (!response.ok) {
        const headerRetryMs = parseRetryAfterHeaderMs(response.headers?.get?.("retry-after"));
        const retryAfterMs = Number.isFinite(data?.retryAfterMs) ? data.retryAfterMs : headerRetryMs;
        if (attempt < GEMINI_MAX_RETRIES && canAutoRetryError(data, { status: response.status, retryAfterMs })) {
          if (!(await waitForRetry(attempt, retryAfterMs))) return { success: false, aborted: true };
          continue;
        }
        // `debug` (full raw provider error) is shown behind a copy button, not inline.
        return failure(data, data.error);
      }

      break;
    }

    if (data.usage) onUsage?.(data.usage);

    // Thinking
    if (data.thinking && typeof onThinking === "function") {
      onThinking(data.thinking);
    }

    // Assistant text
    if (data.text) {
      emittedTextInTurn = true;
      if (typeof onAssistantMessage === "function") {
        onAssistantMessage(data.text, data.thinking);
      }
      history.push({
        role: "assistant",
        content: data.text,
        ...thinkingFields(data.thinking),
      });
      if (typeof onHistoryPersist === "function") {
        await onHistoryPersist().catch(() => { });
      }
    }

    // Tool calls to run
    const toolCallsToRun = Array.isArray(data.toolCalls)
      ? data.toolCalls
      : data.toolCall?.name
        ? [data.toolCall]
        : [];

    // If no tools requested, guard against silent empty stop right after tool execution.
    if (!toolCallsToRun.length) {
      if (ranAnyToolInTurn && !emittedTextInTurn && !data.text) {
        if (!emptyReplyNudged && depth + 1 < maxDepth) {
          emptyReplyNudged = true;
          history.push({
            role: "user",
            content: "Please continue and provide your final response (or apply the requested edits) based on the tool results above.",
          });
          continue;
        }
        const fallbackText = pick({
          ar: "انتهت خطوات الأدوات، لكن لم يُرجع النموذج ردًا نهائيًا. أعد المحاولة أو اطلب مني إكمال الخطوة التالية.",
          en: "Tool calls finished, but the model stopped before sending a final reply. Please try again or ask me to continue.",
        });
        if (typeof onAssistantMessage === "function") {
          onAssistantMessage(fallbackText, data.thinking);
        }
        history.push({
          role: "assistant",
          content: fallbackText,
          ...thinkingFields(data.thinking),
        });
        if (typeof onHistoryPersist === "function") {
          await onHistoryPersist().catch(() => { });
        }
      }
      return { success: true };
    }

    ranAnyToolInTurn = true;

    // If assistant had tools but no text, record assistant message in history
    if (!data.text) {
      history.push({
        role: "assistant",
        content: "",
        toolCalls: toolCallsToRun,
        ...thinkingFields(data.thinking),
      });
      if (typeof onHistoryPersist === "function") {
        await onHistoryPersist().catch(() => { });
      }
    } else {
      // Attach toolCalls metadata to the last assistant message
      const lastMsg = history[history.length - 1];
      if (lastMsg && lastMsg.role === "assistant") {
        lastMsg.toolCalls = toolCallsToRun;
      }
    }

    // Initialize UI cards for all parallel tool calls
    const toolExecutionQueue = [];
    const totalTools = toolCallsToRun.length;

    for (let i = 0; i < totalTools; i++) {
      const tc = toolCallsToRun[i];
      const callId = tc.id || `call_${Date.now()}_${i}_${tc.name}`;
      tc.id = callId;

      let card = null;
      if (typeof onToolCallStart === "function") {
        card = onToolCallStart(tc);
        if (card) {
          activeToolCards.set(callId, card);
        }
      }

      toolExecutionQueue.push({ tc, card, index: i });
    }

    let executedToolsCount = 0;

    // Split the calls into segments: a run of consecutive read-only calls is one
    // parallel batch; every other call is a barrier segment of its own.
    const segments = [];
    for (const entry of toolExecutionQueue) {
      const safe = parallelSafeTools.has(entry.tc.name);
      const last = segments[segments.length - 1];
      if (safe && last && last.parallel) last.entries.push(entry);
      else segments.push({ parallel: safe, entries: [entry] });
    }

    // Runs one call; never throws (errors come back as { ok: false }), and never
    // touches history or cards, so a batch can run it concurrently.
    const runOne = async (entry) => {
      try {
        const isMcp = typeof entry.tc?.name === "string" && entry.tc.name.startsWith("mcp__");
        if ((DESTRUCTIVE_TOOLS.has(entry.tc?.name) || isMcp) && typeof confirmToolCall === "function") {
          const approved = await confirmToolCall(entry.tc, entry.card, signal);
          if (!approved) {
            return { ok: false, declined: true };
          }
        }
        return { ok: true, resultText: await executeToolCall(entry.tc, signal) };
      } catch (err) {
        return { ok: false, err };
      }
    };

    for (const segment of segments) {
      const startIdx = segment.entries[0].index;
      if (signal?.aborted) {
        markAborted(toolExecutionQueue, startIdx);
        return { success: false, aborted: true };
      }

      // Decide duplicates BEFORE anything runs, so two identical calls in one
      // batch do not both execute. Re-runnable tools are never skipped.
      const plan = segment.entries.map((entry) => {
        const sig = getToolCallSignature(entry.tc);
        const reRunnable = RE_RUNNABLE_TOOLS.has(entry.tc?.name);
        if (!reRunnable && sessionExecutedTools.has(sig)) return { entry, sig, duplicate: true };
        if (!reRunnable) sessionExecutedTools.add(sig);
        return { entry, sig, duplicate: false };
      });
      const toRun = plan.filter((p) => !p.duplicate);
      executedToolsCount += toRun.length;

      if (toRun.length && typeof onStepChange === "function") {
        const first = toRun[0].entry.index + 1;
        const lastNo = toRun[toRun.length - 1].entry.index + 1;
        const primaryTool = toRun[0].entry.tc?.name;
        const label = getToolStatusLabel(primaryTool);
        let stepLabel = "";
        if (totalTools > 1) stepLabel = toRun.length > 1 ? `أدوات ${first}–${lastNo}/${totalTools}` : `أداة ${first}/${totalTools}`;
        onStepChange({ label, kind: "tool", step: stepLabel });
      }

      const outcomes = new Map();
      if (toRun.length) {
        const results = await Promise.all(toRun.map((p) => runOne(p.entry)));
        toRun.forEach((p, k) => outcomes.set(p, results[k]));
      }

      if (signal?.aborted) {
        markAborted(toolExecutionQueue, startIdx);
        return { success: false, aborted: true };
      }

      // Apply the results to history and cards SEQUENTIALLY, in the original call
      // order: tool replies must stay paired with, and ordered like, the calls.
      for (const p of plan) {
        const { tc, card } = p.entry;

        if (p.duplicate) {
          console.warn("[agent-loop] Skipping exact duplicate tool execution:", p.sig);
          if (card?.updateStatus) {
            card.updateStatus("success", { result: "تم تنفيذ هذا الإجراء مسبقاً بنجاح." });
          }
          history.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            input: tc.input || {},
            content: "This exact action (same arguments) already ran successfully earlier in this request, so it was not repeated. Continue with the rest of the request or answer the user.",
          });
          continue;
        }

        const outcome = outcomes.get(p);
        // Extra fields a handler stores with its result (sub-agent record, image, answered questions).
        const meta = tc.resultMeta || {};
        delete tc.resultMeta;
        if (outcome.declined) {
          sessionExecutedTools.delete(p.sig);
          if (card?.updateStatus) {
            card.updateStatus("aborted", { reason: "تم إلغاء العملية الحساسة من قِبل المستخدم." });
          }
          history.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            input: tc.input || {},
            content: `${TOOL_ERROR_HEADER} The user explicitly declined this destructive action.\nGuidance: do NOT retry this tool call unless the user asks again.`,
            isError: true,
          });
          continue;
        }
        if (outcome.ok) {
          const safeResult = sanitizeToolOutput(outcome.resultText);
          if (card?.updateStatus) {
            card.updateStatus("success", { result: safeResult || "تم تنفيذ العملية بنجاح." });
          }
          history.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            input: tc.input || {},
            content: safeResult || "The operation completed successfully.",
            ...meta,
          });
          continue;
        }

        const err = outcome.err;
        console.error(`[agent-loop] Tool "${tc.name}" failed:`, err);

        const nextRetryNum = (toolErrorCounts.get(tc.name) || 0) + 1;
        toolErrorCounts.set(tc.name, nextRetryNum);

        // Remove from sessionExecutedTools so the model is allowed to retry with fixed args
        sessionExecutedTools.delete(p.sig);

        // The card shows the user-facing text: userMessage, else message (often Arabic), else the model-facing agentMessage.
        const errorMsg = err?.userMessage || err?.message || err?.agentMessage || "فشل تنفيذ الأداة.";
        // An error that changing arguments cannot fix (nonRetryable) must not show the
        // auto-correct badge nor invite the model to retry.
        const canRetry = !err?.nonRetryable;
        if (card?.updateStatus) {
          card.updateStatus("error", {
            error: errorMsg,
            retrying: canRetry,
            canRetry,
            retryNum: nextRetryNum,
          });
        }

        // Return error back to the model as a tool result so it can fix arguments
        const agentFeedback = canRetry
          ? `${TOOL_ERROR_HEADER} ${err?.agentMessage || err?.message || errorMsg}\nGuidance: check the arguments, fix them and retry; if it cannot be fixed, tell the user what happened and ask for the missing details.`
          : `${TOOL_ERROR_HEADER} ${err?.agentMessage || err?.message || errorMsg}\nGuidance: changing the arguments will not fix this error, so do not retry and do not call it a temporary technical fault. Tell the user clearly what failed and why.`;

        history.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          input: tc.input || {},
          content: agentFeedback,
          isError: true,
          ...meta,
        });
      }

      // Persist once per segment (not once per call).
      if (typeof onHistoryPersist === "function") {
        await onHistoryPersist().catch(() => { });
      }
    }

    if (signal?.aborted) {
      return { success: false, aborted: true };
    }

    // Duplicates no longer end the turn on their own (the model gets a "already
    // done" tool result and can finish or continue). Only a model stuck
    // re-issuing the same finished calls several steps in a row is stopped.
    if (executedToolsCount === 0 && toolCallsToRun.length > 0) {
      consecutiveDuplicateSteps++;
      if (consecutiveDuplicateSteps >= MAX_CONSECUTIVE_DUPLICATE_STEPS) {
        console.warn("[agent-loop] Model kept repeating already-executed tools. Halting agent loop.");
        return { success: true };
      }
    } else {
      consecutiveDuplicateSteps = 0;
    }

    // Continue loop: the model will see the tool results on the next iteration
  }

  // Max depth exceeded
  return {
    success: false,
    error: "توقف الباشــمبصمج بعد عدد كبير من خطوات الأدوات المتتالية في نفس الطلب. أعد صياغة طلبك أو قسّمه إلى خطوات أصغر.",
  };
}
