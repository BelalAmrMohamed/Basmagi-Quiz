// =============================================================================
// public/src/shared/attemptQueue.js
// Quiz attempts reach the server through this queue, never through a one-shot
// fetch: the quiz page navigates away the moment a result is stored, the student
// may be offline, and the server may answer 5xx.
//
//   enqueueAttempt(attempt)  persists the attempt (localStorage) at once
//   flushAttempts()          sends what is due, with exponential backoff + jitter
//
// IDEMPOTENCY: every attempt carries a stable id (see gameEngine.processResult).
// A retry after an unknown outcome (the request timed out but the server applied
// it) re-sends the same ids, and record_profile_attempts ignores ids it has
// already stored, so points are never counted twice.
//
// OWNERSHIP: each queued item remembers whose it is ("student:<uuid>" or
// "admin:<email>"). A flush only sends the CURRENT owner's items, so signing out
// and in as someone else can never move attempts into the wrong account.
// =============================================================================

export const QUEUE_KEY = "bq_attempt_queue_v1";
export const OWNER_KEY = "bq_profile_owner";

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_QUEUE = 300; // the server accepts at most 200 per request, 200 per day
const BATCH = 100;
const BASE_DELAY_MS = 2000;
const MAX_DELAY_MS = 5 * 60 * 1000;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

export const isValidAttemptId = (id) => ID_RE.test(String(id || ""));

/** New random attempt id (matches the server's /^[A-Za-z0-9_-]{8,64}$/). */
export function newAttemptId(random = Math.random, now = Date.now) {
  const r = () => Math.floor(random() * 36 ** 6).toString(36).padStart(6, "0");
  return `a${now().toString(36)}${r()}${r()}`;
}

/**
 * Deterministic id for a history entry that never had one (written before ids
 * existed). The same entry gives the same id on every device, so importing a
 * local history twice, or from two browsers, cannot double count it.
 */
export function legacyAttemptId(entry) {
  const text = [entry?.examId, entry?.date, entry?.score, entry?.total, entry?.pointsEarned, entry?.timeElapsed, entry?.mode].join("|");
  const hash = (seed) => {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(36).padStart(7, "0");
  };
  return `L${hash(2166136261)}${hash(0x9747b28c)}`;
}

/** Only the fields the server reads, with a guaranteed valid id. */
export function toAttemptPayload(entry) {
  const id = isValidAttemptId(entry?.id) ? entry.id : legacyAttemptId(entry);
  return {
    id,
    examId: String(entry.examId ?? ""),
    title: entry.title ? String(entry.title).slice(0, 200) : null,
    score: entry.score,
    total: entry.total,
    pointsEarned: entry.pointsEarned,
    date: entry.date,
    timeElapsed: entry.timeElapsed,
    mode: entry.mode || null,
  };
}

/** Delay before retry number `tries` (1-based): 2s, 4s, 8s ... capped at 5 min, +-25% jitter. */
export function backoffDelay(tries, random = Math.random) {
  const base = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, tries - 1));
  return Math.round(base * (0.75 + random() * 0.5));
}

/** Who owns the live local data right now ("student:<uuid>" | "admin:<email>"), or null when signed out. */
export function currentOwnerKey(storage = globalThis.localStorage, session = globalThis.sessionStorage) {
  try {
    const owner = storage?.getItem(OWNER_KEY);
    if (owner) return owner;
  } catch (_) { /* storage blocked */ }
  try {
    const raw = session?.getItem("__bq_adm");
    if (raw) {
      const part = raw.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const email = JSON.parse(atob(part)).email;
      if (email) return `admin:${String(email).toLowerCase()}`;
    }
  } catch (_) { /* not an admin token */ }
  return null;
}

/**
 * @param {object} deps injectable for tests
 * @param {Storage} [deps.storage]
 * @param {() => number} [deps.now]
 * @param {() => number} [deps.random]
 * @param {(fn: Function, ms: number) => any} [deps.setTimer]
 * @param {(t: any) => void} [deps.clearTimer]
 * @param {() => string|null} [deps.getOwner]
 */
export function createAttemptQueue({
  storage = globalThis.localStorage,
  now = () => Date.now(),
  random = Math.random,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
  getOwner = () => currentOwnerKey(storage),
} = {}) {
  let items = load();
  let sender = null; // async (attempts[]) => { ok, status, data }
  let inflight = null;
  let timer = null;
  const listeners = new Set();
  let lastError = null;
  let persistFailed = false;

  function load() {
    try {
      const parsed = JSON.parse(storage.getItem(QUEUE_KEY) || "null");
      if (parsed && parsed.v === 1 && Array.isArray(parsed.items)) {
        const cutoff = now() - MAX_AGE_MS;
        return parsed.items.filter((i) => i && isValidAttemptId(i.id) && i.attempt && (i.addedAt || 0) > cutoff);
      }
    } catch (_) { /* corrupt: start empty */ }
    return [];
  }

  function persist() {
    try {
      storage.setItem(QUEUE_KEY, JSON.stringify({ v: 1, items }));
      persistFailed = false;
    } catch (_) {
      // Storage full / blocked: the in-memory queue still sends this session. status() says so, so
      // the UI can warn that closing the tab now could lose what is waiting.
      persistFailed = true;
    }
  }

  function emit() {
    const snap = status();
    listeners.forEach((fn) => {
      try { fn(snap); } catch (_) { /* a bad listener must not break the queue */ }
    });
  }

  function mine() {
    const owner = getOwner();
    return owner ? items.filter((i) => i.owner === owner) : [];
  }

  function status() {
    const m = mine();
    return {
      pending: m.length,
      pendingPoints: m.reduce((s, i) => s + (Number(i.attempt.pointsEarned) || 0), 0),
      flushing: !!inflight,
      lastError,
      persistFailed,
      nextRetryAt: m.length ? Math.min(...m.map((i) => i.nextAt || 0)) : null,
    };
  }

  function schedule() {
    if (timer) { clearTimer(timer); timer = null; }
    const m = mine().filter((i) => (i.nextAt || 0) > now());
    if (!m.length || !sender) return;
    const wait = Math.max(500, Math.min(...m.map((i) => i.nextAt)) - now());
    timer = setTimer(() => { timer = null; flush(); }, wait);
  }

  /** Persists one attempt for the current owner. Returns the queued item, or null (no owner / bad id / duplicate). */
  function enqueue(attempt, owner = getOwner()) {
    if (!owner) return null;
    const payload = toAttemptPayload(attempt);
    if (!isValidAttemptId(payload.id)) return null;
    if (items.some((i) => i.id === payload.id && i.owner === owner)) return null;
    const item = { id: payload.id, owner, attempt: payload, tries: 0, nextAt: 0, addedAt: now() };
    items.push(item);
    if (items.length > MAX_QUEUE) items = items.slice(items.length - MAX_QUEUE);
    persist();
    emit();
    return item;
  }

  function remove(ids) {
    const gone = new Set(ids);
    items = items.filter((i) => !gone.has(i.id));
    persist();
  }

  /**
   * Sends every due item of the current owner. Never throws.
   * @returns {Promise<{status: string, sent: number, dropped: number, pending: number, data?: any}>}
   */
  function flush({ force = false } = {}) {
    if (inflight) return inflight;
    if (!sender) return Promise.resolve({ status: "no-session", sent: 0, dropped: 0, pending: mine().length });
    inflight = (async () => {
      let sent = 0;
      let dropped = 0;
      let data = null;
      let outcome = "idle";
      // Without this tick an empty queue would finish synchronously and its `finally` would clear
      // `inflight` BEFORE the assignment below, leaving a finished promise stuck there forever.
      await Promise.resolve();
      try {
        for (;;) {
          const t = now();
          const due = mine().filter((i) => force || (i.nextAt || 0) <= t).slice(0, BATCH);
          if (!due.length) break;
          let res;
          try {
            res = await sender(due.map((i) => i.attempt));
          } catch (_) {
            res = { ok: false, status: 0 };
          }
          if (res && res.ok) {
            remove(due.map((i) => i.id));
            sent += due.length;
            data = res.data ?? data;
            lastError = null;
            outcome = "sent";
            emit();
            continue;
          }
          const code = Number(res?.status) || 0;
          // 401/403: the session is not usable right now (expired, wrong account type).
          // Keep everything, retry after the next sign-in / reload instead of looping.
          if (code === 401 || code === 403) { outcome = "auth"; lastError = code; break; }
          const permanent = code >= 400 && code < 500 && ![408, 409, 425, 429].includes(code);
          if (permanent) {
            remove(due.map((i) => i.id));
            dropped += due.length;
            lastError = code;
            outcome = "dropped";
            continue;
          }
          // Network error / 5xx / 429: back off and try again later.
          due.forEach((i) => {
            i.tries = (i.tries || 0) + 1;
            i.nextAt = now() + backoffDelay(i.tries, random);
          });
          persist();
          lastError = code || "network";
          outcome = "retry";
          break;
        }
      } finally {
        inflight = null;
        schedule();
        emit();
      }
      return { status: outcome, sent, dropped, pending: mine().length, data };
    })();
    return inflight;
  }

  /** Updates one not-yet-sent attempt in place (e.g. after AI re-grading on /result). */
  function updateById(id, patch) {
    const owner = getOwner();
    const item = items.find((i) => i.id === id && (!owner || i.owner === owner));
    if (!item) return false;
    item.attempt = toAttemptPayload({ ...item.attempt, ...patch, id: item.id });
    persist();
    emit();
    return true;
  }

  return {
    enqueue,
    flush,
    status,
    /** Installs the function that talks to the server for the signed-in account (null = signed out). */
    setSender(fn) { sender = typeof fn === "function" ? fn : null; schedule(); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getPending: () => mine().map((i) => ({ ...i.attempt })),
    /** Unsent attempts of one specific account (used to keep a cache whose session has expired). */
    pendingCountFor: (owner) => items.filter((i) => i.owner === owner).length,
    pendingIds: () => new Set(mine().map((i) => i.id)),
    /** Updates one not-yet-sent attempt in place. */
    updateById,
    /** Drops one not-yet-sent attempt (the student deleted it before it was counted). */
    removeById(id) { remove([id]); emit(); },
    /** Drops the items of one owner (account deleted / explicit reset). */
    clearOwner(owner) { items = items.filter((i) => i.owner !== owner); persist(); emit(); },
    _items: () => items,
  };
}

// ── Default singleton used by the app ───────────────────────────────────────
export const attemptQueue = createAttemptQueue();
export const enqueueAttempt = (attempt, owner) => attemptQueue.enqueue(attempt, owner);
export const flushAttempts = (options) => attemptQueue.flush(options);
