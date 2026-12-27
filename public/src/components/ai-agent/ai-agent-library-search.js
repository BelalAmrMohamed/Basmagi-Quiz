// =============================================================================
// public/src/components/ai-agent/ai-agent-library-search.js
// Headless (no DOM) keyword search across BOTH data sources the AI Agent's
// `@` mention menu and `search_library`/`parse_item_info` tools need:
//   - the user's own library (`basmagi_library` in localStorage — via
//     ai-agent-item-lookup.js, already pure/DOM-free)
//   - the platform's main-page content (Supabase courses, folders, quizzes,
//     lessons, notebooks and YouTube items, via the client-side manifest — see quizManifest.js's own
//     header comment: this project moved manifest loading off a serverless
//     function specifically because of Vercel Hobby's 12-function cap, so
//     there is already a fully client-resolvable path to this data with NO
//     new API route needed here either).
//
// Deliberately NOT reusing search-manager.js's SearchManager class: that
// class is DOM-bound (constructor does `document.querySelector`, binds
// radio/input listeners, reads `this.container`) and stateful in ways that
// assume it's driving the home page's own search bar. Instantiating it here
// just to call one filter method would mean faking out a DOM it doesn't
// need to touch. Its multi-term "every term must match, AND logic" substring
// algorithm is deliberately mirrored below (see matchesQuery()) so results
// feel consistent with the platform's existing search bar, without the
// coupling.
// =============================================================================

import { getManifest } from "../../shared/quizManifest.js";
import { createTtlCache } from "./core/manifest-cache.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { listRecentUserItems, resolveUserItemById, readUserContent, listUserItemRefs, buildUserRootAttachment, USER_ROOT_ID } from "./ai-agent-item-lookup.js";
import { loadFullQuizData } from "../../features/home/quiz-data-loader.js";
import { listPlatformRefs, matchRefByKindAndTitle, resolvePlatformRefFromManifest } from "./core/attachment-refs.js";
import {
    buildPlatformCourseAttachment,
    buildPlatformFolderAttachment,
    buildPlatformLessonAttachment,
    buildPlatformNotebookAttachment,
    buildPlatformYoutubeAttachment,
} from "./core/platform-attachment.js";

/**
 * Same substring/AND-across-terms matching search-manager.js's own
 * filterQuizzesBySearchQuery/filterCoursesBySearchQuery use, extracted as a
 * standalone function so both this module and (indirectly) the mention menu
 * apply one consistent definition of "matches".
 * @param {string} query
 * @param {string[]} fields - searchable text fields for one item
 * @returns {boolean}
 */
function matchesQuery(query, fields) {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const terms = q.split(/\s+/);
    const haystack = fields.filter(Boolean).join(" ").toLowerCase();
    return terms.every((term) => haystack.includes(term));
}

const sameId = (value, want) => value != null && String(value) === want;

/** Round-robin over per-kind result lists so one kind (usually quizzes) cannot crowd out the others. */
function interleave(buckets, limit) {
    const out = [];
    for (let round = 0; out.length < limit; round++) {
        let added = false;
        for (const bucket of buckets) {
            if (round < bucket.length && out.length < limit) {
                out.push(bucket[round]);
                added = true;
            }
        }
        if (!added) break;
    }
    return out;
}

/**
 * Searches the platform's main-page content by keyword: courses, folders,
 * quizzes, lessons, notebooks and published YouTube videos/playlists.
 * Folders are keyed by their "Course/Sub/Sub" path (that path IS their id here,
 * the same one buildPlatformFolderAttachment uses).
 * @param {string} query
 * @param {number} [limit=8]
 * @returns {Promise<Array<{kind: "course"|"folder"|"quiz"|"lesson"|"notebook"|"youtube", itemType?: string, id: string, dbId?: string, title: string, location?: string, source: "platform"}>>}
 */
export async function searchPlatformLibrary(query, limit = 8) {
    const { categoryTree, examList } = await getManifest();
    const nodes = Object.values(categoryTree);
    const where = (node) => (node?.path || []).join(" / ");

    const courses = nodes
        .filter((node) => !node.parent) // top-level nodes only == courses
        .filter((course) => matchesQuery(query, [course.name, course.faculty, course.education_type]))
        .map((course) => ({ kind: "course", id: course.key, title: course.name, source: "platform" }));

    const folders = nodes
        .filter((node) => node.parent)
        .filter((folder) => matchesQuery(query, [folder.name, where(folder)]))
        .map((folder) => ({ kind: "folder", id: folder.key, title: folder.name, location: where(folder), source: "platform" }));

    const quizzes = examList
        .filter((exam) => matchesQuery(query, [exam.title, exam.description, exam.category]))
        .map((exam) => ({ kind: "quiz", id: exam.id, dbId: exam.dbId, title: exam.title, location: exam.category, source: "platform" }));

    const lessons = [];
    const notebooks = [];
    const youtube = [];
    for (const node of nodes) {
        for (const l of node.lessons || []) {
            if (matchesQuery(query, [l.title, l.description])) lessons.push({ kind: "lesson", id: l.id, title: l.title, location: where(node), source: "platform" });
        }
        for (const nb of node.notebooks || []) {
            if (matchesQuery(query, [nb.title, nb.description, nb.runtime])) notebooks.push({ kind: "notebook", itemType: "notebook", id: nb.id, title: nb.title, location: where(node), source: "platform" });
        }
        for (const y of node.youtube || []) {
            if (matchesQuery(query, [y.title, y.channelTitle, y.description])) youtube.push({ kind: "youtube", itemType: y.itemType, id: y.id, title: y.title, location: where(node), source: "platform" });
        }
    }

    // Courses and folders first inside each round — a matching subject is usually what the user
    // means — but every kind gets a slot before any kind gets a second one.
    return interleave([courses, folders, quizzes, lessons, notebooks, youtube], limit);
}

/**
 * Searches the user's own library by keyword. Thin wrapper around
 * listRecentUserItems (already does substring-on-title filtering) kept
 * here so callers needing BOTH sources have one entry point instead of
 * importing from two modules with different call shapes.
 * @param {string} query
 * @param {number} [limit=8]
 */
export function searchMyLibrary(query, limit = 8) {
    return listRecentUserItems(query, limit);
}

/**
 * Combined search across both sources — the shape `search_library`'s
 * client-side tool handler and the `@` menu both want. Runs the (instant,
 * synchronous) local search and the (async, network) platform search in
 * parallel rather than sequencing them, so a slow platform fetch never
 * delays local results from being usable.
 * @param {string} query
 * @param {{scope?: "mine"|"platform"|"both", limit?: number}} [options]
 * @returns {Promise<{mine: Array<object>, platform: Array<object>}>}
 */
export async function searchLibrary(query, options = {}) {
    const { scope = "both", limit = 12 } = options;

    const mine = scope === "platform" ? [] : searchMyLibrary(query, limit);
    const platform = scope === "mine" ? [] : await searchPlatformLibrary(query, limit);

    return { mine, platform };
}

/**
 * Finds one published quiz / lesson / notebook / YouTube item by id (or dbId / slug).
 * @param {string} id
 * @param {Array<"quiz"|"lesson"|"notebook"|"youtube">} [kinds]
 * @returns {Promise<{type: string, item: object, node?: object}|null>}
 */
export async function findPlatformItemById(id, kinds = ["quiz", "lesson", "notebook", "youtube"]) {
    const want = String(id ?? "");
    if (!want) return null;
    const { categoryTree, examList } = await getManifest();
    const same = (it) => [it?.id, it?.dbId, it?.slug].some((v) => sameId(v, want));

    if (kinds.includes("quiz")) {
        const exam = examList.find(same);
        if (exam) return { type: "quiz", item: exam };
    }
    for (const node of Object.values(categoryTree)) {
        if (kinds.includes("lesson")) {
            const item = (node.lessons || []).find(same);
            if (item) return { type: "lesson", item, node };
        }
        if (kinds.includes("notebook")) {
            const item = (node.notebooks || []).find(same);
            if (item) return { type: "notebook", item, node };
        }
        if (kinds.includes("youtube")) {
            const item = (node.youtube || []).find(same);
            if (item) return { type: "youtube", item, node };
        }
    }
    return null;
}

/** Full published notebook (cells included), attached like a lesson. Throws when it cannot be read. */
export async function loadPlatformNotebookAttachment(idOrSlug) {
    const supabase = await ensureSharedSupabaseClient();
    if (!supabase) throw new Error("تعذّر الاتصال بقاعدة البيانات.");
    const looksLikeId = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(idOrSlug || ""));
    const query = supabase.from("notebook_public").select("*");
    const { data, error } = await (looksLikeId ? query.eq("id", idOrSlug) : query.eq("slug", idOrSlug)).maybeSingle();
    if (error || !data) throw new Error("الدفتر المطلوب غير موجود.");
    return buildPlatformNotebookAttachment(data);
}

/** Lesson body for a published, unprotected lesson (null when protected or unreadable). */
async function loadPlatformLessonContent(lesson) {
    if (lesson?.passwordProtected) return null;
    try {
        const supabase = await ensureSharedSupabaseClient();
        if (!supabase) return null;
        const looksLikeId = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(lesson?.id || ""));
        const query = supabase.from("lesson_public").select("content");
        const { data } = await (looksLikeId ? query.eq("id", lesson.id) : query.eq("slug", lesson.slug || lesson.id)).maybeSingle();
        return data?.content || null;
    } catch {
        return null;
    }
}

/**
 * Turns a platform search result (see searchPlatformLibrary) into the full attachment the chat
 * panel expects — a folder/course carries its whole tree, a lesson/notebook its content — so a
 * picked `@` item is as useful as one attached from its card.
 * @param {{kind: string, id: string, dbId?: string}} it
 * @returns {Promise<object>}
 */
export async function resolvePlatformSearchResult(it) {
    const { categoryTree, examList } = await getManifest();
    switch (it?.kind) {
        case "course":
        case "folder": {
            const node = categoryTree[it.id];
            if (!node) return { ...it };
            return it.kind === "course" ? buildPlatformCourseAttachment(node, categoryTree) : buildPlatformFolderAttachment(node, categoryTree);
        }
        case "quiz": {
            const exam = examList.find((e) => e.id === it.id || (it.dbId && String(e.dbId) === String(it.dbId)));
            return { kind: "quiz", id: it.id, dbId: exam?.dbId || it.dbId, title: exam?.title || it.title, source: "platform", summary: `عدد الأسئلة: ${exam?.questionCount || 0}` };
        }
        case "lesson": {
            const found = await findPlatformItemById(it.id, ["lesson"]);
            const lesson = found?.item || it;
            const content = await loadPlatformLessonContent(lesson);
            return buildPlatformLessonAttachment(content ? { ...lesson, content } : lesson);
        }
        case "notebook":
            return loadPlatformNotebookAttachment(it.id).catch(() => ({ kind: "lesson", itemType: "notebook", id: it.id, title: it.title, source: "platform" }));
        case "youtube": {
            const found = await findPlatformItemById(it.id, ["youtube"]);
            return buildPlatformYoutubeAttachment(found?.item || it);
        }
        default:
            return { ...it };
    }
}

// ── restoring the attachments of a saved chat (see core/attachment-refs.js) ──

/** A stored reference to an item of the user's own library, with its full payload; null when it is gone. */
function resolveLocalRef(ref) {
    if (ref?.id === USER_ROOT_ID) return buildUserRootAttachment();
    return resolveUserItemById(ref.id);
}

/** Old chats (no id stored): the library item with this kind + title, when exactly one matches. */
function findLocalRefByTitle(ref) {
    if (ref.kind === "folder" && !ref.itemType && ref.title === "محتواي") return buildUserRootAttachment();
    const hit = matchRefByKindAndTitle(listUserItemRefs(), ref);
    return hit ? resolveUserItemById(hit.id) : null;
}

/** A stored reference to a platform item: a folder/course with its tree, others as metadata (manifest only, no network). */
async function resolvePlatformRef(ref) {
    return resolvePlatformRefFromManifest(ref, await getManifest());
}

/** Old chats (no id stored): the platform item with this kind + title, when exactly one matches. */
async function findPlatformRefByTitle(ref) {
    const manifest = await getManifest();
    const hit = matchRefByKindAndTitle(listPlatformRefs(manifest), ref);
    return hit ? resolvePlatformRefFromManifest(hit, manifest) : null;
}

/**
 * The lazy part: the body of a restored lesson / notebook (resolvePlatformSearchResult) or the questions of a
 * quiz, for a platform item whose stub carries `needsContent`. Returns null when there is nothing to load
 * (a password-protected quiz or lesson); throws on a network error so the caller can try again later.
 */
async function loadPlatformContent(att) {
    if (att.source !== "platform") return null;
    if (att.kind === "quiz") {
        if (!att.dbId) return null;
        try {
            const full = await loadFullQuizData({ dbId: att.dbId, id: att.id, title: att.title }, { whenLocked: "never" });
            if (full.locked) return null;
            return { payload: { meta: full.meta || {}, stats: full.stats || {}, questions: full.questions || [] } };
        } catch (error) {
            if (error?.code === "QUIZ_LOCKED") return null;
            throw error;
        }
    }
    if (att.kind === "lesson") {
        const full = await resolvePlatformSearchResult({ kind: att.itemType === "notebook" ? "notebook" : "lesson", itemType: att.itemType, id: att.id, title: att.title });
        return full?.payload ? { payload: full.payload, ...(full.summary ? { summary: full.summary } : {}) } : null;
    }
    return null;
}

// Reopening several chats restores the same folders again and again: platform lookups are shared for a short time
// (module-level, so across conversations) and dropped on purpose when the library may have changed.
export const attachmentLookupCache = createTtlCache({ ttlMs: 60_000, maxEntries: 200 });
/** Call when the library changes (an item was created / edited / deleted): the next restore looks everything up again. */
export const invalidateAttachmentLookups = () => attachmentLookupCache.invalidate();

const cachedLookup = (prefix, keyOf, lookup) => async (ref, { force = false } = {}) => {
    const found = await attachmentLookupCache.getOrLoad(`${prefix}|${keyOf(ref)}`, () => lookup(ref), { force });
    return found ? { ...found } : found; // a copy: the hydrator writes it into a message's attachment
};

/** Resolvers for core/attachment-refs.js's createAttachmentHydrator. Local lookups are cheap and never cached. */
export const attachmentHydrationResolvers = {
    resolveLocal: resolveLocalRef,
    resolvePlatform: cachedLookup("id", (ref) => `${ref.kind}|${ref.itemType || ""}|${ref.id}`, resolvePlatformRef),
    findLocalByTitle: findLocalRefByTitle,
    findPlatformByTitle: cachedLookup("title", (ref) => `${ref.kind}|${ref.itemType || ""}|${ref.title}`, findPlatformRefByTitle),
    loadContent: loadPlatformContent,
};

/**
 * Resolves one item by id, trying the user's own library first (instant,
 * no network) and falling back to platform content. Mirrors
 * resolveUserItemById's return shape ({kind, id, title, summary, source,
 * payload}) so both branches produce something ai-agent-chat.js's
 * addPendingAttachment / the tool-result formatter can treat identically.
 * @param {string} id
 * @param {"quiz"|"course"|"folder"|"lesson"|"notebook"|"youtube"} [kindHint] - which kind to try first
 * @returns {Promise<object|null>}
 */
export async function resolveLibraryItemById(id, kindHint) {
    const local = resolveUserItemById(id, readUserContent());
    if (local) return local;

    const { categoryTree, examList } = await getManifest();
    const containerFirst = kindHint === "course" || kindHint === "folder";

    const asContainer = () => {
        const node = categoryTree[id];
        if (!node) return null;
        return node.parent ? buildPlatformFolderAttachment(node, categoryTree) : buildPlatformCourseAttachment(node, categoryTree);
    };
    if (containerFirst) {
        const container = asContainer();
        if (container) return container;
    }

    const exam = examList.find((e) => e.id === id || String(e.dbId) === String(id));
    if (exam) {
        return {
            kind: "quiz",
            id: exam.id,
            dbId: exam.dbId,
            title: exam.title,
            source: "platform",
            summary: `عدد الأسئلة: ${exam.questionCount || 0}`,
        };
    }

    const container = asContainer();
    if (container) return container;

    const found = await findPlatformItemById(id, ["lesson", "notebook", "youtube"]);
    if (!found) return null;
    if (found.type === "lesson") {
        const content = await loadPlatformLessonContent(found.item);
        return buildPlatformLessonAttachment(content ? { ...found.item, content } : found.item);
    }
    if (found.type === "notebook") {
        return loadPlatformNotebookAttachment(found.item.id).catch(() => null);
    }
    return buildPlatformYoutubeAttachment(found.item);
}
