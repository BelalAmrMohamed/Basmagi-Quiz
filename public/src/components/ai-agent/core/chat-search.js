// =============================================================================
// core/chat-search.js
// PURE. Client-side search over saved chats (title, user text, assistant text) for the History tab.
// Works on the conversations the tab already loaded, so IndexedDB is read once, never twice. Arabic-aware
// normalization (diacritics, tatweel, alef/yeh/teh-marbuta variants), AND over the words of the query, ranking by
// where each word matches (title > user text > assistant text) plus a phrase bonus and recency, and highlight
// ranges that point into the ORIGINAL text.
// =============================================================================

const DROP = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069]/;
const FOLD = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ئ": "ي", "ة": "ه", "ؤ": "و", "ک": "ك", "ی": "ي" };

/** Normalizes text and keeps `map[i]` = index in the original of normalized char i. */
export function normalizeWithMap(text) {
  const src = String(text ?? "");
  let norm = "";
  const map = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (DROP.test(ch)) continue;
    let out = FOLD[ch] ?? ch.toLowerCase();
    if (/\s/.test(out)) out = " ";
    for (const c of out) { norm += c; map.push(i); }
  }
  return { norm, map };
}

export const normalizeForSearch = (text) => normalizeWithMap(text).norm.replace(/\s+/g, " ").trim();

/** Words of a query (normalized, unique, at most 6). */
export function tokenize(query) {
  const words = normalizeForSearch(query).split(" ").filter(Boolean);
  return [...new Set(words)].slice(0, 6);
}

const textOf = (content) => (typeof content === "string" ? content : "");

/** The searchable texts of one saved conversation. Tool results and hidden prompts are not searched. */
export function buildSearchDoc(conv) {
  const messages = Array.isArray(conv?.messages) ? conv.messages : [];
  const title = String(conv?.manualTitle || conv?.title || "");
  const user = messages.filter((m) => m?.role === "user" && !m.hidden).map((m) => textOf(m.content)).filter(Boolean).join("\n");
  const assistant = messages.filter((m) => m?.role === "assistant").map((m) => textOf(m.content)).filter(Boolean).join("\n");
  return { id: conv?.id, title, user, assistant };
}

/** Caches the normalized texts per conversation (id + updatedAt + message count), so each keystroke is cheap. */
export function createSearchIndex() {
  const cache = new Map();
  return {
    get size() { return cache.size; },
    get(conv) {
      const stamp = `${conv?.updatedAt || 0}|${conv?.messages?.length || 0}|${conv?.manualTitle || conv?.title || ""}`;
      const hit = cache.get(conv?.id);
      if (hit && hit.stamp === stamp) return hit.entry;
      const doc = buildSearchDoc(conv);
      const entry = { doc, title: normalizeWithMap(doc.title), user: normalizeWithMap(doc.user), assistant: normalizeWithMap(doc.assistant) };
      cache.set(conv?.id, { stamp, entry });
      return entry;
    },
    prune(conversations) {
      const ids = new Set((conversations || []).map((c) => c?.id));
      for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
    },
  };
}

/** Merged [start, end) ranges of every token occurrence in the ORIGINAL text. */
export function findRanges(normalized, tokens) {
  const { norm, map } = normalized;
  const raw = [];
  for (const token of tokens) {
    if (!token) continue;
    let from = 0;
    for (;;) {
      const at = norm.indexOf(token, from);
      if (at < 0) break;
      raw.push([map[at], map[at + token.length - 1] + 1]);
      from = at + token.length;
    }
  }
  raw.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of raw) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** A short excerpt around the first match: { text, ranges } with ranges relative to `text`. */
export function makeSnippet(originalText, normalized, tokens, { radius = 40 } = {}) {
  const ranges = findRanges(normalized, tokens);
  if (!ranges.length) return null;
  const text = String(originalText);
  const start = Math.max(0, ranges[0][0] - radius);
  const end = Math.min(text.length, ranges[0][1] + radius);
  const lead = start > 0 ? "… " : "";
  const tail = end < text.length ? " …" : "";
  const body = text.slice(start, end).replace(/\s+/g, " ");
  // collapsing whitespace could shift offsets, so recompute the ranges on the excerpt itself
  const excerpt = `${lead}${body}${tail}`;
  const ex = normalizeWithMap(excerpt);
  return { text: excerpt, ranges: findRanges(ex, tokens) };
}

/** Splits text into [{text, match}] by ranges, for rendering with textContent / <mark>. */
export function highlightSegments(text, ranges) {
  const src = String(text ?? "");
  const out = [];
  let at = 0;
  for (const [s, e] of ranges || []) {
    if (s > at) out.push({ text: src.slice(at, s), match: false });
    out.push({ text: src.slice(s, e), match: true });
    at = e;
  }
  if (at < src.length) out.push({ text: src.slice(at), match: false });
  return out.length ? out : [{ text: src, match: false }];
}

const WEIGHTS = { title: 10, user: 4, assistant: 2 };

/**
 * @param {object[]} conversations
 * @param {string} query
 * @returns {Array<{conv: object, score: number, in: string[], titleRanges: number[][], snippet: {text: string, ranges: number[][]}|null}>}
 *   empty array for an empty query (the caller shows the normal list)
 */
export function searchConversations(conversations, query, { index = createSearchIndex(), limit = 50 } = {}) {
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  const phrase = normalizeForSearch(query);
  const results = [];
  for (const conv of conversations || []) {
    const entry = index.get(conv);
    const fields = { title: entry.title, user: entry.user, assistant: entry.assistant };
    let score = 0;
    const where = new Set();
    let allFound = true;
    for (const token of tokens) {
      let found = false;
      for (const [name, f] of Object.entries(fields)) {
        if (f.norm.includes(token)) {
          found = true;
          where.add(name);
          score += WEIGHTS[name];
          if (name === "title" && (f.norm.startsWith(token) || f.norm.includes(` ${token}`))) score += 3; // a word start
        }
      }
      if (!found) { allFound = false; break; }
    }
    if (!allFound) continue;
    if (tokens.length > 1) {
      if (fields.title.norm.includes(phrase)) score += 8;
      else if (fields.user.norm.includes(phrase)) score += 4;
    }
    const inOrder = ["title", "user", "assistant"].filter((n) => where.has(n));
    const snippetField = inOrder.find((n) => n !== "title") || null;
    results.push({
      conv,
      score,
      in: inOrder,
      titleRanges: where.has("title") ? findRanges(fields.title, tokens) : [],
      snippet: snippetField ? makeSnippet(entry.doc[snippetField], fields[snippetField], tokens) : null,
    });
  }
  results.sort((a, b) => b.score - a.score || (b.conv.updatedAt || 0) - (a.conv.updatedAt || 0));
  return results.slice(0, limit);
}

/** Trailing-edge debounce with an injectable timer, so it can be tested without waiting. */
export function createDebouncer(fn, ms = 200, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer = null;
  const run = (...args) => {
    if (timer != null) clearTimer(timer);
    timer = setTimer(() => { timer = null; fn(...args); }, ms);
  };
  run.cancel = () => { if (timer != null) clearTimer(timer); timer = null; };
  run.flush = (...args) => { run.cancel(); fn(...args); };
  return run;
}
