// =============================================================================
// core/stored-results.js
// PURE (no DOM / network / storage). Keeps big tool results out of the saved chat.
//
// A full fetch_attached_quiz / fetch_attached_lesson JSON, a search_attached_content listing or a parse_item_info
// dump can be tens of KB, and every one of them is persisted in IndexedDB as a tool message. When saving we keep
// the header line + the first characters + a note; the model can call the tool again. The LIVE history (what the
// current session sends to the model) is never touched: callers pass the persisted copy.
// =============================================================================

/** Tools whose results are shortened in the saved chat. */
export const PRUNABLE_TOOL_RESULTS = ["fetch_attached_quiz", "fetch_attached_lesson", "search_attached_content", "parse_item_info"];

/** A result longer than this is shortened when saved. */
export const STORED_RESULT_LIMIT = 2000;
/** Characters kept after the header line. */
export const STORED_RESULT_KEEP = 1000;
export const STORED_RESULT_NOTE = "… truncated in saved chat; re-read with the tool";

const isToolMessage = (m) => m && (m.role === "tool" || m.type === "tool-result");

/** Shortens one result text: header line + first `keep` chars + note. Short or already-shortened text is returned as is. */
export function truncateStoredResult(text, { limit = STORED_RESULT_LIMIT, keep = STORED_RESULT_KEEP } = {}) {
  if (typeof text !== "string" || text.length <= limit || text.endsWith(STORED_RESULT_NOTE)) return text;
  const nl = text.indexOf("\n");
  const headerEnd = nl >= 0 && nl <= 300 ? nl : 0;
  const header = text.slice(0, headerEnd);
  const body = text.slice(headerEnd ? headerEnd + 1 : 0, (headerEnd ? headerEnd + 1 : 0) + keep);
  return `${header ? `${header}\n` : ""}${body}\n${STORED_RESULT_NOTE}`;
}

/** Returns a copy of `messages` with the big results of PRUNABLE_TOOL_RESULTS shortened (nothing is mutated). */
export function pruneToolResults(messages, options = {}) {
  return (messages || []).map((m) => {
    if (!isToolMessage(m) || !PRUNABLE_TOOL_RESULTS.includes(m.toolName)) return m;
    const content = truncateStoredResult(m.content, options);
    return content === m.content ? m : { ...m, content };
  });
}
