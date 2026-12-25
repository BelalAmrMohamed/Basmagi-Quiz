// Local, user-editable learner memory (goals, preferences, exam dates, weak topics). Never leaves the device
// except as part of the chat request. All storage access is guarded.
export const MEMORY_KEY = "ai_agent_memory_v1";
export const MEMORY_KINDS = ["goal", "preference", "exam", "weak_topic", "note"];
export const MEMORY_MAX_ENTRIES = 40;
export const MEMORY_MAX_TEXT = 200;
const PROFILE_MAX_CHARS = 1500;
const EXAM_GRACE_MS = 7 * 24 * 3600 * 1000;

function read() {
  try {
    const data = JSON.parse(globalThis.localStorage?.getItem(MEMORY_KEY) || "null");
    return { enabled: data?.enabled !== false, entries: Array.isArray(data?.entries) ? data.entries : [] };
  } catch {
    return { enabled: true, entries: [] };
  }
}

function write(data) {
  try {
    globalThis.localStorage.setItem(MEMORY_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export const isMemoryEnabled = () => read().enabled;
export const setMemoryEnabled = (enabled) => write({ ...read(), enabled: !!enabled });
export const listMemories = () => read().entries;
export const replaceMemories = (entries) => write({ ...read(), entries });
export const clearMemories = () => replaceMemories([]);

const validDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) ? String(d) : undefined);

/** Adds or updates an entry (by replaceId, else by identical text). Returns it, or null when nothing was saved. */
export function saveMemory({ kind, text, date, replaceId } = {}, now = Date.now()) {
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, MEMORY_MAX_TEXT);
  if (!clean) return null;
  const data = read();
  const existing = data.entries.find((e) => e.id === replaceId) || data.entries.find((e) => e.text === clean);
  const entry = {
    id: existing?.id || `m${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    kind: MEMORY_KINDS.includes(kind) ? kind : "note",
    text: clean,
    ...(validDate(date) ? { date: validDate(date) } : {}),
    updatedAt: now,
  };
  const entries = existing ? data.entries.map((e) => (e.id === existing.id ? entry : e)) : [...data.entries, entry];
  while (entries.length > MEMORY_MAX_ENTRIES) {
    const notes = entries.filter((e) => e.kind === "note" && e !== entry);
    const pool = notes.length ? notes : entries.filter((e) => e !== entry);
    const oldest = pool.reduce((a, b) => (b.updatedAt < a.updatedAt ? b : a));
    entries.splice(entries.indexOf(oldest), 1);
  }
  return write({ ...data, entries }) ? entry : null;
}

export function deleteMemory(id) {
  const data = read();
  const entries = data.entries.filter((e) => e.id !== id);
  if (entries.length === data.entries.length) return false;
  return write({ ...data, entries });
}

/** Lines for <session_context>; "" when memory is off or empty. */
export function formatLearnerProfile(now = Date.now()) {
  if (!isMemoryEnabled()) return "";
  let out = "";
  for (const e of [...listMemories()].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (e.kind === "exam" && e.date && now - Date.parse(e.date) > EXAM_GRACE_MS) continue;
    const line = `[${e.id}] ${e.kind}: ${e.text}${e.date ? ` (${e.date})` : ""}\n`;
    if (out.length + line.length > PROFILE_MAX_CHARS) break;
    out += line;
  }
  return out.trimEnd();
}

/** save_memory / delete_memory handler. */
export function handleMemoryToolCall(toolCall, ctx) {
  const input = toolCall?.input || {};
  const before = listMemories();
  const fail = (userMessage, agentMessage) => Object.assign(new Error(agentMessage), { userMessage, agentMessage });
  if (!isMemoryEnabled()) throw fail("الذاكرة متوقفة.", "Memory is turned off by the user.");
  let result;
  if (toolCall.name === "delete_memory") {
    const target = before.find((e) => e.id === input.id);
    if (!target || !deleteMemory(input.id)) throw fail("لم أجد هذه المعلومة.", `No memory with id "${input.id}".`);
    result = `Deleted from memory: ${target.text}`;
  } else {
    const entry = saveMemory(input);
    if (!entry) throw fail("تعذر الحفظ في الذاكرة.", "Nothing was saved (empty text or storage unavailable).");
    result = `Saved to memory [${entry.id}] ${entry.kind}: ${entry.text}${entry.date ? ` (${entry.date})` : ""}`;
  }
  const after = JSON.stringify(listMemories());
  ctx?.registerUndo?.({
    label: "تراجع عن تعديل الذاكرة",
    isStale: () => JSON.stringify(listMemories()) !== after,
    run: () => { replaceMemories(before); },
  });
  return result;
}
