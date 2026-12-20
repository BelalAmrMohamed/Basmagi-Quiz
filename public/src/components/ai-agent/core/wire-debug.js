// =============================================================================
// core/wire-debug.js
// PURE. Debug switch to inspect what the model really gets: `globalThis.__AI_AGENT_DEBUG_WIRE__ = true` logs the exact
// wire messages of each request and keeps the last one so it can be copied. Large blocks are shortened in the LOG
// only (the copy is the full, exact request). Off by default.
// =============================================================================

export const WIRE_DEBUG_FLAG = "__AI_AGENT_DEBUG_WIRE__";
export const WIRE_LOG_MAX_BLOCK = 2000;

export const isWireDebugEnabled = (scope = globalThis) => scope?.[WIRE_DEBUG_FLAG] === true;

/** Shortens one string for the log: head + "… [N more chars]". */
export function truncateForLog(text, max = WIRE_LOG_MAX_BLOCK) {
  const s = String(text ?? "");
  return s.length <= max ? s : `${s.slice(0, max)}… [${s.length - max} more chars]`;
}

const blockForLog = (block, max) => {
  if (typeof block === "string") return truncateForLog(block, max);
  if (!block || typeof block !== "object") return block;
  if (block.type === "text" || typeof block.text === "string") return { ...block, text: truncateForLog(block.text, max) };
  // images / documents carry base64: never dump it
  if (block.source?.data) return { ...block, source: { ...block.source, data: `[${String(block.source.data).length} chars of data]` } };
  if (block.image_url?.url) return { ...block, image_url: { ...block.image_url, url: truncateForLog(block.image_url.url, 80) } };
  return block;
};

/** The wire messages as a readable, size-limited array (does not touch the originals). */
export function formatWireForLog(messages, { maxBlock = WIRE_LOG_MAX_BLOCK } = {}) {
  return (Array.isArray(messages) ? messages : []).map((m, index) => ({
    index,
    role: m?.role,
    ...(m?.name || m?.toolName ? { tool: m.name || m.toolName } : {}),
    content: Array.isArray(m?.content) ? m.content.map((b) => blockForLog(b, maxBlock)) : blockForLog(m?.content ?? "", maxBlock),
    chars: typeof m?.content === "string" ? m.content.length : JSON.stringify(m?.content ?? "").length,
  }));
}

/** A one-line summary: "3 messages, 12,345 chars" (for console.groupCollapsed). */
export function wireSummary(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const chars = list.reduce((sum, m) => sum + (typeof m?.content === "string" ? m.content.length : JSON.stringify(m?.content ?? "").length), 0);
  return `${list.length} message${list.length === 1 ? "" : "s"}, ${chars.toLocaleString("en-US")} chars`;
}

/** Remembers the last request (exact) and logs it (shortened) when the flag is on. */
export function createWireRecorder({ scope = globalThis, log = (...a) => console.debug(...a) } = {}) {
  let last = null;
  return {
    record(request) {
      if (!isWireDebugEnabled(scope)) return false;
      last = request;
      log("[ai-agent] wire request —", wireSummary(request?.messages), formatWireForLog(request?.messages));
      return true;
    },
    get last() { return last; },
    /** The exact last request as JSON text for the clipboard, or "" when none was recorded. */
    copyText() { return last ? JSON.stringify(last, null, 2) : ""; },
    clear() { last = null; },
  };
}

/** The page-wide recorder the agent loop writes to. */
export const wireRecorder = createWireRecorder();

/**
 * Copies the exact last request (API key removed) to the clipboard: `await __aiAgentCopyLastRequest()` in the console.
 * Only installed when the debug flag is on.
 */
export function installWireDebugActions(scope = globalThis, recorder = wireRecorder) {
  if (!isWireDebugEnabled(scope) || scope.__aiAgentCopyLastRequest) return false;
  scope.__aiAgentCopyLastRequest = async () => {
    const text = recorder.copyText();
    if (!text) return false;
    await scope.navigator?.clipboard?.writeText(text);
    return true;
  };
  return true;
}
