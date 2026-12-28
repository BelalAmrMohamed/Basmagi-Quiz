// Local, user-controlled memory, Claude.ai style: one entry per topic with a summary and detail lines.
// Never leaves the device except as part of a request to the model. All storage access is guarded.
import { pick } from "./ui-strings.js";

export const MEMORY_KEY = "ai_agent_memory_v2";
const LEGACY_KEY = "ai_agent_memory_v1"; // flat {kind,text,date} entries
export const MEMORY_MAX_TOPICS = 24;
export const MEMORY_MAX_DETAILS = 30;
export const MEMORY_MAX_TEXT = 300;
export const MEMORY_MAX_TITLE = 60;
const PROFILE_MAX_CHARS = 4000;

const KIND_TITLES = {
  goal: { ar: "الأهداف", en: "Goals" },
  preference: { ar: "التفضيلات", en: "Preferences" },
  exam: { ar: "الامتحانات", en: "Exams" },
  weak_topic: { ar: "نقاط الضعف", en: "Weak topics" },
  note: { ar: "ملاحظات", en: "Notes" },
};

const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const newId = (now) => `m${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

function normalize(topic, now) {
  const title = clean(topic?.title, MEMORY_MAX_TITLE);
  if (!title) return null;
  const details = [...new Set((Array.isArray(topic.details) ? topic.details : []).map((d) => clean(d, MEMORY_MAX_TEXT)).filter(Boolean))];
  return {
    id: topic.id || newId(now),
    title,
    summary: clean(topic.summary, MEMORY_MAX_TEXT),
    details: details.slice(-MEMORY_MAX_DETAILS),
    updatedAt: topic.updatedAt || now,
  };
}

/** Old flat entries grouped into one topic per kind. */
function migrate(entries) {
  const topics = new Map();
  for (const e of entries) {
    const title = pick(KIND_TITLES[e?.kind] || KIND_TITLES.note);
    const topic = topics.get(title) || { id: `m-${KIND_TITLES[e?.kind] ? e.kind : "note"}`, title, summary: "", details: [], updatedAt: 0 };
    topic.details.push(`${e?.text || ""}${e?.date ? ` (${e.date})` : ""}`);
    topic.updatedAt = Math.max(topic.updatedAt, e?.updatedAt || 0);
    topics.set(title, topic);
  }
  return [...topics.values()].map((t) => normalize(t, Date.now())).filter(Boolean);
}

function read() {
  try {
    const data = JSON.parse(globalThis.localStorage?.getItem(MEMORY_KEY) || "null");
    if (data) return { enabled: data.enabled !== false, topics: Array.isArray(data.topics) ? data.topics : [] };
    const old = JSON.parse(globalThis.localStorage?.getItem(LEGACY_KEY) || "null");
    return { enabled: old?.enabled !== false, topics: migrate(Array.isArray(old?.entries) ? old.entries : []) };
  } catch {
    return { enabled: true, topics: [] };
  }
}

function write(data) {
  try {
    globalThis.localStorage.setItem(MEMORY_KEY, JSON.stringify(data));
    globalThis.localStorage.removeItem?.(LEGACY_KEY); // forgotten facts must not linger in the old copy
    return true;
  } catch {
    return false;
  }
}

export const isMemoryEnabled = () => read().enabled;
export const setMemoryEnabled = (enabled) => write({ ...read(), enabled: !!enabled });
/** Newest first. */
export const listTopics = () => [...read().topics].sort((a, b) => b.updatedAt - a.updatedAt);
export const getTopic = (id) => read().topics.find((t) => t.id === id) || null;
export const replaceTopics = (topics) => write({ ...read(), topics });
export const clearMemories = () => replaceTopics([]);

/** Creates or overwrites a topic (matched by id, else title). Returns it, or null when nothing was saved. */
export function saveTopic(input, now = Date.now()) {
  const data = read();
  const title = clean(input?.title, MEMORY_MAX_TITLE);
  const existing = data.topics.find((t) => t.id === input?.id) || data.topics.find((t) => same(t.title, title));
  const topic = normalize({ ...input, id: existing?.id, updatedAt: now }, now);
  if (!topic) return null;
  const topics = [...data.topics.filter((t) => t.id !== topic.id), topic];
  while (topics.length > MEMORY_MAX_TOPICS) {
    const oldest = topics.filter((t) => t !== topic).reduce((a, b) => (b.updatedAt < a.updatedAt ? b : a));
    topics.splice(topics.indexOf(oldest), 1);
  }
  return write({ ...data, topics }) ? topic : null;
}

export function deleteTopic(id) {
  const data = read();
  const topics = data.topics.filter((t) => t.id !== id);
  if (topics.length === data.topics.length) return false;
  return write({ ...data, topics });
}

/** Adds one fact to a topic; `replaces` swaps out an outdated line. */
export function rememberFact({ topic, fact, summary, replaces } = {}, now = Date.now()) {
  const title = clean(topic, MEMORY_MAX_TITLE);
  const line = clean(fact, MEMORY_MAX_TEXT);
  if (!title || !line) return null;
  const current = read().topics.find((t) => t.id === title || same(t.title, title));
  const old = clean(replaces, MEMORY_MAX_TEXT);
  const details = (current?.details || []).filter((d) => d !== line && !(old && same(d, old)));
  return saveTopic({
    id: current?.id,
    title: current?.title || title,
    summary: clean(summary, MEMORY_MAX_TEXT) || current?.summary || line,
    details: [...details, line],
  }, now);
}

/** Lines for <session_context>; "" when memory is off or empty. */
export function formatLearnerProfile() {
  if (!isMemoryEnabled()) return "";
  let out = "";
  for (const t of listTopics()) {
    const block = `[${t.id}] ${t.title}: ${t.summary}\n${t.details.map((d) => `  - ${d}\n`).join("")}`;
    if (out.length + block.length > PROFILE_MAX_CHARS) continue;
    out += block;
  }
  return out.trimEnd();
}

/** save_memory / delete_memory handler. */
export function handleMemoryToolCall(toolCall, ctx) {
  const input = toolCall?.input || {};
  const before = read().topics;
  const fail = (userMessage, agentMessage) => Object.assign(new Error(agentMessage), { userMessage, agentMessage });
  if (!isMemoryEnabled()) throw fail("الذاكرة متوقفة.", "Memory is turned off by the user.");
  let result;
  if (toolCall.name === "delete_memory") {
    const target = getTopic(input.id);
    const fact = clean(input.fact, MEMORY_MAX_TEXT);
    if (!target) throw fail("لم أجد هذه المعلومة.", `No memory topic with id "${input.id}".`);
    if (fact) {
      const details = target.details.filter((d) => !same(d, fact));
      if (details.length === target.details.length) throw fail("لم أجد هذه المعلومة.", "That line is not in the topic.");
      // The summary may repeat the forgotten fact, so it is rebuilt from what is left.
      if (details.length) saveTopic({ ...target, details, summary: details[details.length - 1] });
      else deleteTopic(target.id);
    } else deleteTopic(target.id);
    result = `Deleted from memory: ${fact || target.title}`;
  } else {
    const saved = rememberFact(input);
    if (!saved) throw fail("تعذر الحفظ في الذاكرة.", "Nothing was saved (empty topic or fact, or storage unavailable).");
    result = `Saved to memory [${saved.id}] ${saved.title}: ${clean(input.fact, MEMORY_MAX_TEXT)}`;
  }
  const after = JSON.stringify(read().topics);
  ctx?.registerUndo?.({
    label: "تراجع عن تعديل الذاكرة",
    isStale: () => JSON.stringify(read().topics) !== after,
    run: () => { replaceTopics(before); },
  });
  return result;
}

const EDIT_PROMPT = `You edit a user's saved memory about their studying. You get the current topics as JSON and one instruction from the user.
Reply with JSON only: {"save":[{"id":"existing id or omit for a new topic","title":"short","summary":"one sentence","details":["one fact per line"]}],"delete":["topic ids"]}
Include only topics that change, each with its full new details. Write in the user's language. Never add facts the user did not state, and never store passwords, keys, health or other sensitive data.`;

/**
 * "Tell the assistant what to change": applies a free-text instruction with a model call.
 * @param {(systemPrompt: string, text: string) => Promise<string|null>} ask
 * @param {{topicId?: string}} [opts] limits the edit to one topic
 * @returns {Promise<boolean>} false when the model failed or changed nothing
 */
export async function editMemoryWithInstruction(instruction, ask, { topicId } = {}) {
  const text = String(instruction || "").trim().slice(0, 1000);
  if (!text) return false;
  const visible = listTopics().filter((t) => !topicId || t.id === topicId);
  const reply = await ask(EDIT_PROMPT, JSON.stringify({ topics: visible.map(({ updatedAt, ...t }) => t), instruction: text }));
  let plan;
  try {
    plan = JSON.parse(String(reply || "").replace(/^[^{]*|[^}]*$/g, ""));
  } catch {
    return false;
  }
  const allowed = new Set(visible.map((t) => t.id));
  let changed = false;
  for (const id of Array.isArray(plan.delete) ? plan.delete : []) {
    if (allowed.has(id)) changed = deleteTopic(id) || changed;
  }
  for (const topic of Array.isArray(plan.save) ? plan.save : []) {
    if (topicId && topic?.id !== topicId) continue;
    changed = Boolean(saveTopic({ ...topic, id: allowed.has(topic?.id) ? topic.id : undefined })) || changed;
  }
  return changed;
}
