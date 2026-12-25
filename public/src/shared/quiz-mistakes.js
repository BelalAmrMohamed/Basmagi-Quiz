// Local log of wrongly answered questions, read by the AI agent's get_quiz_history.
export const MISTAKES_KEY = "quiz_mistakes_v1";
export const MAX_MISTAKES = 200;

export function listMistakes(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage?.getItem(MISTAKES_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Appends the wrong questions of one attempt. Never throws (it runs inside quiz submit). */
export function recordMistakes({ examId, title, category, questions }, { storage = globalThis.localStorage, now = new Date() } = {}) {
  try {
    const rows = (questions || []).map((q) => ({
      examId,
      title: title || null,
      category: category || null,
      q: String(q || "").slice(0, 160),
      date: now.toISOString(),
    })).filter((r) => r.q);
    if (!rows.length) return;
    storage.setItem(MISTAKES_KEY, JSON.stringify([...rows, ...listMistakes(storage)].slice(0, MAX_MISTAKES)));
  } catch {
    // storage full or blocked
  }
}
