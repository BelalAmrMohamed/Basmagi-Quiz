// =============================================================================
// core/attachment-refs.js
// PURE (no DOM / network / storage). How a message's attachments survive a saved chat:
//
//   1. toPersistedAttachments()  — what goes into IndexedDB: a light REFERENCE per attachment
//      ({kind, itemType, id, dbId, title, source, summary}); never the payload (a folder tree, a
//      quiz, a lesson, a notebook, a transcript are large and go stale). Files keep only their
//      name/type/size — their bytes are never stored.
//   2. attachmentsFromPersisted() — the reverse, on load: a stub per reference, marked `pending`.
//      Chats saved before this change carry only the flat attachmentName/… fields of the FIRST
//      attachment (no id): they come back as `legacy` stubs.
//   3. createAttachmentHydrator() — turns pending stubs back into full attachments, best effort and
//      in place (the same object stays in history and behind its card), using resolvers the caller
//      supplies (local library, platform manifest, lazy content loader), so this file stays
//      testable in plain Node.
//
// `hydration`, `needsContent` and `changedSinceAttach` live only in memory (toAttachmentRef never copies them).
// =============================================================================

import {
  buildPlatformCourseAttachment,
  buildPlatformFolderAttachment,
  buildPlatformLessonAttachment,
  buildPlatformYoutubeAttachment,
} from "./platform-attachment.js";

/** Attachment kinds that come from the platform / the user's library (everything but plain files). */
export const PLATFORM_ATTACHMENT_KINDS = ["quiz", "lesson", "course", "folder", "youtube"];

/** Longest summary kept in a stored reference (summaries are one-liners; a lesson's description may not be). */
export const REF_SUMMARY_MAX = 600;

export const HYDRATION = Object.freeze({
  PENDING: "pending", // loaded from history, not resolved yet
  READY: "ready", // merged with the real item
  MISSING: "missing", // the id is known but the item no longer exists
  UNMATCHED: "unmatched", // old chat with no id and no unique kind+title match
  FAILED: "failed", // a lookup errored or timed out: try again later
});

const isDone = (state) => state === HYDRATION.READY || state === HYDRATION.MISSING || state === HYDRATION.UNMATCHED;

const clean = (obj) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ""),
);

const base64Bytes = (b64) => {
  if (typeof b64 !== "string" || !b64) return 0;
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
};

export const isPlatformAttachment = (att) => PLATFORM_ATTACHMENT_KINDS.includes(att?.kind);

const isContainer = (att) => att?.kind === "folder" || att?.kind === "course";

// ── has a restored folder/course changed since it was attached? ─────────────

/**
 * A short fingerprint (8 hex chars, FNV-1a) of a folder/course tree: kind, id and title of every node, in order.
 * Counts alone would miss a renamed or swapped item. Stored in the reference (`fp`), so references stay small.
 * @param {object[]} tree  payload.tree
 * @returns {string} "" for an empty or missing tree
 */
export function treeFingerprint(tree) {
  if (!Array.isArray(tree) || !tree.length) return "";
  let hash = 0x811c9dc5;
  const feed = (text) => {
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  };
  const walk = (nodes) => {
    for (const node of nodes || []) {
      feed(`${node?.kind || ""}|${node?.id ?? ""}|${node?.title ?? ""}|`);
      if (node?.children?.length) { feed("("); walk(node.children); feed(")"); }
    }
  };
  walk(tree);
  return hash.toString(16).padStart(8, "0");
}

const factsKey = (summary) => String(summary ?? "").replace(/\s+/g, " ").trim();

/**
 * Did a restored folder/course change since it was attached? `stub` is the reference as stored (its `fp` and
 * `summary`), `current` the item rebuilt from the manifest. The fingerprint decides when the reference has one;
 * chats saved before it existed fall back to the summary facts (the counts). Other kinds: always false.
 */
export function attachmentChangedSinceAttach(stub, current) {
  if (!isContainer(stub) || !isContainer(current)) return false;
  const now = treeFingerprint(current.payload?.tree);
  if (stub.fp && now) return stub.fp !== now;
  const before = factsKey(stub.summary);
  const after = factsKey(current.summary);
  return Boolean(before && after && before !== after);
}

/** The note the preview shows for a restored item whose content changed since it was attached. */
export const CHANGED_SINCE_ATTACH_NOTE = "تم تحديث محتوى هذا العنصر منذ إرفاقه";

/** The line the model reads in the `<attachment>` block when the tree it gets is the current one, not the attached one. */
export const CHANGED_SINCE_ATTACH_HINT = "(Note: this folder/course changed after the user attached it. The tree above is the CURRENT one; earlier messages or summaries may describe an older state.)";

/**
 * One attachment -> its stored reference, or null when there is nothing worth storing.
 * @param {object} att
 */
export function toAttachmentRef(att) {
  if (!att || typeof att !== "object") return null;
  if (isPlatformAttachment(att)) {
    const title = att.title || att.name || (att.id != null ? String(att.id) : "");
    if (!title) return null;
    return clean({
      kind: att.kind,
      itemType: att.itemType,
      id: att.id != null ? String(att.id) : undefined,
      dbId: att.dbId != null ? String(att.dbId) : undefined,
      title,
      source: att.source,
      summary: att.summary ? String(att.summary).slice(0, REF_SUMMARY_MAX) : undefined,
      // folder/course only: the tree as attached (kept from the stored reference when there is one, so a later save
      // cannot hide a change), as an 8-char fingerprint.
      fp: isContainer(att) ? (att.fp || treeFingerprint(att.payload?.tree) || undefined) : undefined,
    });
  }
  if (att.kind === "file" || (!att.kind && (att.name || att.base64))) {
    const name = att.name || att.title;
    if (!name) return null;
    const size = att.sizeBytes || base64Bytes(att.base64);
    return clean({ kind: "file", name, mimeType: att.mimeType, sizeBytes: size || undefined });
  }
  return null;
}

/** Every attachment of a message -> stored references (order kept, nothing dropped but the unstorable). */
export function toPersistedAttachments(attachments) {
  return (Array.isArray(attachments) ? attachments : []).map(toAttachmentRef).filter(Boolean);
}

function refToAttachment(ref) {
  const kind = ref.kind || "file";
  if (kind === "file") return clean({ kind: "file", name: ref.name || ref.title, mimeType: ref.mimeType, sizeBytes: ref.sizeBytes });
  const att = clean({
    kind,
    itemType: ref.itemType,
    id: ref.id != null ? String(ref.id) : undefined,
    dbId: ref.dbId != null ? String(ref.dbId) : undefined,
    title: ref.title || ref.name,
    source: ref.source,
    summary: ref.summary,
    fp: ref.fp,
  });
  att.hydration = HYDRATION.PENDING;
  if (att.id == null) att.legacy = true; // saved before references carried an id
  return att;
}

/**
 * The live attachments of a stored message: from `attachments` (new format) or, for chats saved
 * before it existed, from the flat attachmentName/Kind/ItemType/Summary fields (first attachment only).
 * @param {{attachments?: object[], attachmentName?: string, attachmentKind?: string, attachmentItemType?: string, attachmentSummary?: string}} stored
 * @returns {object[]}
 */
export function attachmentsFromPersisted(stored) {
  if (Array.isArray(stored?.attachments) && stored.attachments.length) {
    return stored.attachments.filter((r) => r && (r.title || r.name)).map(refToAttachment);
  }
  if (stored?.attachmentName) {
    const kind = stored.attachmentKind || "file";
    return [refToAttachment({
      kind,
      itemType: stored.attachmentItemType,
      ...(kind === "file" ? { name: stored.attachmentName } : { title: stored.attachmentName }),
      summary: stored.attachmentSummary,
    })];
  }
  return [];
}

/** True for a stub that still has to be resolved (also retried after a transient failure). */
export const needsHydration = (att) => att?.hydration === HYDRATION.PENDING || att?.hydration === HYDRATION.FAILED;

/** The note the preview shows when the real content could not be restored; "" when there is nothing to say. */
export function hydrationNote(att) {
  if (att?.hydration === HYDRATION.READY && att.changedSinceAttach) return CHANGED_SINCE_ATTACH_NOTE;
  if (att?.hydration === HYDRATION.MISSING) return "المحتوى لم يعد متاحًا";
  if (att?.hydration === HYDRATION.UNMATCHED) return "أعد إرفاق العنصر لعرض محتواه";
  if (att?.hydration === HYDRATION.FAILED) return "تعذّر تحميل المحتوى حاليًا";
  return "";
}

// ── matching a chat saved before ids were stored ────────────────────────────

/** Title comparison key: NFKC, no tatweel/diacritics, collapsed spaces, lower case. */
export function normalizeTitle(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\u0640\u064B-\u065F\u0670]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const typeKey = (x) => String(x?.itemType || "");

/**
 * The ONE candidate with the ref's kind (+ itemType) and title; null when there is none or when several
 * match (guessing the wrong folder is worse than asking the user to attach it again).
 * @param {Array<{kind: string, itemType?: string, id: string, title: string}>} candidates
 * @param {{kind: string, itemType?: string, title: string}} ref
 */
export function matchRefByKindAndTitle(candidates, ref) {
  const want = normalizeTitle(ref?.title);
  if (!want) return null;
  const hits = (candidates || []).filter((c) => c.kind === ref.kind && typeKey(c) === typeKey(ref) && normalizeTitle(c.title) === want);
  return hits.length === 1 ? hits[0] : null;
}

// ── platform manifest (the shape quizManifest.js returns: {categoryTree, examList}) ──

const sameId = (it, want) => [it?.id, it?.dbId, it?.slug].some((v) => v != null && String(v) === String(want));

/**
 * Light references to everything in the platform manifest (courses, folders, quizzes, lessons,
 * notebooks, YouTube items) for kind+title matching.
 */
export function listPlatformRefs({ categoryTree = {}, examList = [] } = {}) {
  const out = [];
  for (const node of Object.values(categoryTree)) {
    out.push({ kind: node.parent ? "folder" : "course", id: node.key, title: node.name });
    for (const l of node.lessons || []) out.push({ kind: "lesson", id: l.id, title: l.title });
    for (const nb of node.notebooks || []) out.push({ kind: "lesson", itemType: "notebook", id: nb.id, title: nb.title });
    for (const y of node.youtube || []) out.push({ kind: "youtube", itemType: y.itemType, id: y.id, title: y.title });
  }
  for (const e of examList) out.push({ kind: "quiz", id: e.id, title: e.title });
  return out;
}

/**
 * Rebuilds the attachment of a platform reference from the manifest alone (no network): a folder or
 * course gets its whole tree; a quiz, lesson or notebook gets its metadata and `needsContent: true`
 * (the questions / body load when the preview opens, or through the fetch_attached_* tools).
 * @returns {object|null} null when the item is no longer in the manifest
 */
export function resolvePlatformRefFromManifest(ref, { categoryTree = {}, examList = [] } = {}) {
  const id = ref?.id;
  if (id == null) return null;
  const nodes = Object.values(categoryTree);
  const findIn = (key, matcher = sameId) => {
    for (const node of nodes) {
      const item = (node[key] || []).find((it) => matcher(it, id));
      if (item) return item;
    }
    return null;
  };

  if (ref.kind === "course" || ref.kind === "folder") {
    const node = categoryTree[id];
    if (!node) return null;
    return ref.kind === "course" ? buildPlatformCourseAttachment(node, categoryTree) : buildPlatformFolderAttachment(node, categoryTree);
  }
  if (ref.kind === "quiz") {
    const exam = examList.find((e) => sameId(e, id));
    if (!exam) return null;
    return clean({
      kind: "quiz", id: exam.id, dbId: exam.dbId, title: exam.title || ref.title, source: "platform",
      summary: `عدد الأسئلة: ${exam.questionCount || 0}`, needsContent: true,
    });
  }
  if (ref.kind === "lesson" && ref.itemType === "notebook") {
    const nb = findIn("notebooks");
    if (!nb) return null;
    return clean({
      kind: "lesson", itemType: "notebook", id: nb.id, title: nb.title || ref.title, source: "platform",
      summary: ref.summary || (nb.cellCount ? `عدد الخلايا: ${nb.cellCount}` : ""), needsContent: true,
    });
  }
  if (ref.kind === "lesson") {
    const lesson = findIn("lessons");
    if (!lesson) return null;
    return { ...buildPlatformLessonAttachment(lesson), needsContent: !lesson.passwordProtected };
  }
  if (ref.kind === "youtube") {
    const item = findIn("youtube");
    return item ? buildPlatformYoutubeAttachment(item) : null;
  }
  return null;
}

// ── hydrator ────────────────────────────────────────────────────────────────

const withTimeout = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("attachment lookup timed out")), ms);
  Promise.resolve(promise).then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

/**
 * @param {object} resolvers  every one optional, sync or async; `null`/`undefined` = "not found"
 * @param {(ref: object) => object|null} [resolvers.resolveLocal]        item of the user's library by id
 * @param {(ref: object) => object|null} [resolvers.resolvePlatform]     platform item by id (manifest only)
 * @param {(ref: object) => object|null} [resolvers.findLocalByTitle]    legacy: unique kind+title match in the library
 * @param {(ref: object) => object|null} [resolvers.findPlatformByTitle] legacy: unique kind+title match on the platform
 * @param {(att: object) => object|null} [resolvers.loadContent]         lazy body of a ready stub (`needsContent`)
 * @param {{timeoutMs?: number, contentTimeoutMs?: number, concurrency?: number}} [options]
 */
export function createAttachmentHydrator(resolvers = {}, { timeoutMs = 10000, contentTimeoutMs = 25000, concurrency = 3 } = {}) {
  const inflight = new WeakMap();
  const contentInflight = new WeakMap();
  let batchCache = null; // shares one lookup between identical references of a single hydrateAll()

  // `opts.force` reaches the resolvers, so a cached lookup is skipped (see ai-agent-library-search.js).
  const lookup = async (att, opts = {}) => {
    const ref = att;
    if (att.id != null) {
      if (att.source === "local") return (await resolvers.resolveLocal?.(ref, opts)) || null;
      if (att.source === "platform") return (await resolvers.resolvePlatform?.(ref, opts)) || null;
      return (await resolvers.resolveLocal?.(ref, opts)) || (await resolvers.resolvePlatform?.(ref, opts)) || null;
    }
    return (await resolvers.findLocalByTitle?.(ref, opts)) || (await resolvers.findPlatformByTitle?.(ref, opts)) || null;
  };

  const cacheKey = (att) => (att.id != null
    ? `id|${att.source || ""}|${att.kind}|${att.itemType || ""}|${att.id}`
    : `title|${att.kind}|${att.itemType || ""}|${normalizeTitle(att.title)}`);

  const lookupShared = (att) => {
    if (!batchCache) return lookup(att);
    const key = cacheKey(att);
    if (!batchCache.has(key)) batchCache.set(key, lookup(att));
    return batchCache.get(key);
  };

  /**
   * Resolves one stub in place. Never throws. `force` resolves it again even when it is already done, and skips
   * every cache (used by "Refresh attachment").
   */
  function hydrate(att, { force = false } = {}) {
    if (!att || (!force && isDone(att.hydration)) || !isPlatformAttachment(att)) return Promise.resolve(att);
    if (inflight.has(att)) return inflight.get(att);
    const run = (async () => {
      try {
        const found = await withTimeout(force ? lookup(att, { force: true }) : lookupShared(att), timeoutMs);
        if (found) {
          const { hydration: _h, legacy: _l, ...real } = found;
          const changed = attachmentChangedSinceAttach(att, real); // compare BEFORE the stored summary/fp are overwritten
          Object.assign(att, real);
          if (changed) att.changedSinceAttach = true;
          delete att.legacy;
          att.hydration = HYDRATION.READY;
        } else {
          att.hydration = att.id != null ? HYDRATION.MISSING : HYDRATION.UNMATCHED;
        }
      } catch {
        att.hydration = HYDRATION.FAILED;
      } finally {
        inflight.delete(att);
      }
      return att;
    })();
    inflight.set(att, run);
    return run;
  }

  /** Resolves every unresolved platform stub in the conversation, a few at a time. */
  async function hydrateAll(history) {
    const list = (history || []).flatMap((m) => (m?.attachments || []).filter((a) => isPlatformAttachment(a) && needsHydration(a)));
    if (!list.length) return 0;
    const ownsCache = !batchCache;
    if (ownsCache) batchCache = new Map();
    try {
      let cursor = 0;
      const worker = async () => { while (cursor < list.length) await hydrate(list[cursor++]); };
      await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
    } finally {
      if (ownsCache) batchCache = null;
    }
    return list.length;
  }

  /** Makes sure a stub is resolved AND its lazy content (lesson body, notebook cells, quiz questions) is loaded. */
  async function ensureContent(att) {
    await hydrate(att);
    if (!att || att.hydration !== HYDRATION.READY || !att.needsContent || !resolvers.loadContent) return att;
    if (contentInflight.has(att)) return contentInflight.get(att);
    const run = (async () => {
      try {
        const full = await withTimeout(resolvers.loadContent(att), contentTimeoutMs);
        if (full) {
          const { hydration: _h, legacy: _l, needsContent: _n, ...real } = full;
          Object.assign(att, real);
        }
        att.needsContent = false; // loaded, or nothing to load (e.g. password-protected): do not ask again
      } catch {
        // keep needsContent: the next preview open or tool call tries again
      } finally {
        contentInflight.delete(att);
      }
      return att;
    })();
    contentInflight.set(att, run);
    return run;
  }

  return { hydrate, hydrateAll, ensureContent };
}

// ── refresh a restored folder/course ─────────────────────────────────────────

/** Folders and courses that came from the platform or the user's library can be refreshed. */
export const canRefreshAttachment = (att) => isContainer(att) && att.id != null;

/**
 * Re-resolves a folder/course from the library NOW (no cache) and replaces its tree/summary in place, so the next
 * turn carries the current tree. The stored fingerprint moves to the current tree and the "changed since attached"
 * flag is cleared (the model gets the current tree from now on).
 * @returns {Promise<{status: "updated"|"unchanged"|"missing"|"failed"|"unsupported"}>}
 */
export async function refreshAttachment(att, hydrator) {
  if (!canRefreshAttachment(att) || !hydrator?.hydrate) return { status: "unsupported" };
  const before = treeFingerprint(att.payload?.tree) || att.fp || "";
  await hydrator.hydrate(att, { force: true });
  if (att.hydration === HYDRATION.MISSING || att.hydration === HYDRATION.UNMATCHED) return { status: "missing" };
  if (att.hydration !== HYDRATION.READY) return { status: "failed" };
  const now = treeFingerprint(att.payload?.tree);
  att.fp = now || att.fp;
  const wasStale = att.changedSinceAttach === true;
  delete att.changedSinceAttach;
  return { status: (before && now && before !== now) || wasStale ? "updated" : "unchanged" };
}
