// =============================================================================
// api/_trash.js
// Shared helpers for the soft-delete/trash/restore/purge flow (shared,
// Supabase-backed quizzes/folders/courses area only — NOT the localStorage
// "/my-content" trash, which is entirely client-side).
//
// Used by:
//   - api/college-quiz.js (quiz soft-delete via handleDeleteQuiz)
//   - api/admin.js (trash-list / trash-restore / trash-empty / trash-settings /
//     delete-folder / delete-course / move-item / rename-item actions)
//
// See docs/plans/Admin actions and deletion flow for quizzes.md and the
// trash_items/admin_settings migration
// (supabase/migrations/20260910120000_trash_items.sql) for the full design
// rationale (snapshot table instead of a deleted_at column, batch_id
// cascade grouping, lazy purge-on-access instead of a cron job, etc).
// =============================================================================

const STORAGE_BUCKET = "quiz-media";

// A quiz's media URLs live inline in its question objects
// (question.image / question.audio / question.video), as public Supabase
// Storage URLs of the form:
//   https://<project>.supabase.co/storage/v1/object/public/quiz-media/<key>
// This matches exactly how create-quiz.js's uploadMediaFile() constructs
// them (see storagePath = `${mediaType}s/${uid}/${Date.now()}-${random}.${ext}`
// then client.storage.from("quiz-media").getPublicUrl(storagePath)).
const STORAGE_URL_MARKER = `/storage/v1/object/public/${STORAGE_BUCKET}/`;

/**
 * Extracts the Supabase Storage object key from a public quiz-media URL.
 * Returns null for anything that isn't a quiz-media public URL (external
 * links, data URIs, etc. are left alone — nothing to clean up for those).
 * @param {unknown} url
 * @returns {string|null}
 */
function extractStorageKey(url) {
    if (typeof url !== "string" || !url) return null;
    const idx = url.indexOf(STORAGE_URL_MARKER);
    if (idx === -1) return null;
    const key = url.slice(idx + STORAGE_URL_MARKER.length);
    // Strip any query string (?token=... etc.) some Supabase URL variants add.
    const qIdx = key.indexOf("?");
    return qIdx === -1 ? key : key.slice(0, qIdx);
}

/**
 * Walks a quiz's stored `data` JSONB blob (the same shape validated by
 * _validateQuiz.js: { meta, stats, questions }) and collects every
 * quiz-media storage key referenced by its questions.
 * @param {object} quizData
 * @returns {string[]} deduplicated storage keys
 */
export function collectQuizMediaKeys(quizData) {
    const keys = new Set();
    const questions = Array.isArray(quizData?.questions) ? quizData.questions : [];
    for (const q of questions) {
        for (const field of ["image", "audio", "video"]) {
            const key = extractStorageKey(q?.[field]);
            if (key) keys.add(key);
        }
    }
    return Array.from(keys);
}

/**
 * Permanently deletes every quiz-media storage object referenced by a list
 * of quiz snapshots. Best-effort: logs and continues on failure rather than
 * blocking the purge of the trash_items row itself (a stray orphaned
 * storage object is a much smaller problem than a trash row that can never
 * be emptied because of a transient storage API error).
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {object[]} quizDataList - array of `data` JSONB blobs (one per quiz)
 */
export async function purgeQuizMedia(supabase, quizDataList) {
    const allKeys = new Set();
    for (const data of quizDataList) {
        for (const key of collectQuizMediaKeys(data)) allKeys.add(key);
    }
    if (allKeys.size === 0) return;

    try {
        const { error } = await supabase.storage
            .from(STORAGE_BUCKET)
            .remove(Array.from(allKeys));
        if (error) {
            console.error("[trash] media cleanup failed:", error.message);
        } else {
            await supabase.rpc("storage_release", { p_bucket: STORAGE_BUCKET, p_paths: Array.from(allKeys) }).catch(() => {});
        }
    } catch (err) {
        console.error("[trash] media cleanup threw:", err.message || err);
    }
}

/**
 * The 3-tier authorization check already proven out in college-quiz.js's
 * handleDeleteQuiz, generalized to any item that carries `uploaded_by`/
 * `created_by` + `education_type` fields (quizzes use uploaded_by; folders/
 * courses use created_by).
 *
 * @param {{isOwner?: boolean, allowed_scopes?: string[]}} adminPayload - decoded JWT
 * @param {string|null} adminId - resolved admin_users.id of the caller
 * @param {{creatorId?: string|null, educationType?: string|null}} item
 * @returns {boolean}
 */
export function isAuthorizedForItem(adminPayload, adminId, { creatorId, educationType }) {
    if (adminPayload?.isOwner) return true;
    if (adminId && creatorId && creatorId === adminId) return true;
    if (adminPayload?.allowed_scopes && educationType) {
        if (adminPayload.allowed_scopes.includes(educationType)) return true;
    }
    return false;
}

const ALL_SCOPES = ["Primary", "Middle", "High", "University", "Featured"];

/**
 * The admin JWT carries `allowed_scopes` as of sign-in, so a developer narrowing an admin's
 * scopes (or removing the admin) would not take effect until that admin signs in again.
 * Returns a copy of the payload whose `allowed_scopes` is re-read from admin_users.
 * Developers (isOwner) are returned untouched. A missing row means the admin was removed,
 * so every scope is dropped. A NULL column keeps api/auth.js's "all scopes" default.
 * If the lookup itself fails we keep the token's scopes rather than lock everyone out.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {{isOwner?: boolean, id?: string|null, email?: string, allowed_scopes?: string[]}} adminPayload
 */
export async function withFreshScopes(supabase, adminPayload) {
    if (!adminPayload || adminPayload.isOwner) return adminPayload;
    try {
        const base = supabase.from("admin_users").select("allowed_scopes");
        const { data, error } = adminPayload.id
            ? await base.eq("id", adminPayload.id).maybeSingle()
            : await base.eq("email", adminPayload.email || "").maybeSingle();
        if (error) throw error;
        if (!data) return { ...adminPayload, allowed_scopes: [] };
        return { ...adminPayload, allowed_scopes: data.allowed_scopes ?? ALL_SCOPES };
    } catch (e) {
        console.error("[scopes] fresh lookup failed, using token scopes:", e?.message || e);
        return adminPayload;
    }
}

/**
 * Resolves the caller's admin_users.id from their JWT email. Mirrors the
 * identical lookup already duplicated in college-quiz.js and upload-quiz.js.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {{email?: string}} adminPayload
 * @returns {Promise<string|null>}
 */
export async function resolveAdminId(supabase, adminPayload) {
    if (!adminPayload?.email) return null;
    const { data } = await supabase
        .from("admin_users")
        .select("id")
        .eq("email", adminPayload.email)
        .maybeSingle();
    return data?.id || null;
}

/**
 * Reads the current trash_retention_days setting, falling back to the
 * column default (30) if the singleton row is somehow missing.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @returns {Promise<number>}
 */
export async function getTrashRetentionDays(supabase) {
    const { data } = await supabase
        .from("admin_settings")
        .select("trash_retention_days")
        .eq("id", true)
        .maybeSingle();
    return data?.trash_retention_days ?? 30;
}

/**
 * Computes an expires_at ISO timestamp `retentionDays` from now.
 * @param {number} retentionDays
 * @returns {string}
 */
export function computeExpiresAt(retentionDays) {
    const ms = Date.now() + retentionDays * 24 * 60 * 60 * 1000;
    return new Date(ms).toISOString();
}

/**
 * Lazy "vacuum on access" sweep: deletes every trash_items row past its
 * expires_at, purging associated quiz media first. There is no cron runner
 * in this project (see plan doc §2's purge-expired note), so this is called
 * opportunistically from trash-list (and could be from any other
 * trash-related action) rather than on a schedule.
 *
 * Best-effort and silent on failure — a failed sweep just means expired
 * rows stay around a little longer until the next successful call; it must
 * never block the actual request that triggered it.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 */
export async function sweepExpiredTrash(supabase) {
    try {
        const nowIso = new Date().toISOString();
        const { data: expired, error } = await supabase
            .from("trash_items")
            .select("id, item_type, snapshot")
            .lt("expires_at", nowIso)
            .limit(200); // bounded batch per sweep so one huge backlog can't stall a request

        if (error || !expired || expired.length === 0) return;

        const quizSnapshots = expired
            .filter((row) => row.item_type === "quiz")
            .map((row) => row.snapshot?.data)
            .filter(Boolean);

        await purgeQuizMedia(supabase, quizSnapshots);

        const ids = expired.map((row) => row.id);
        await supabase.from("trash_items").delete().in("id", ids);
    } catch (err) {
        console.error("[trash] sweepExpiredTrash failed:", err.message || err);
    }
}

/**
 * Cascade-collects every folder/quiz/lesson/notebook nested (to any depth) under a
 * given folder or course, so a folder/course delete can trash the whole
 * subtree in one batch. Returns raw rows (not yet snapshotted) grouped by
 * type.
 *
 * Lessons are collected exactly the way quizzes already are (same
 * course_id/folder_id columns, same breadth-first walk) — this was a gap
 * left over from Phase 1/2 (lessons existed, but nothing that cascades a
 * folder/course delete knew about them yet, so deleting a folder containing
 * a lesson would silently orphan it: the lesson row would survive with a
 * folder_id/course_id pointing at now-deleted rows). Fixed here as part of
 * Phase 3's delete-lesson support, since the authoring page is what finally
 * makes lessons common enough for this gap to matter in practice.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {{courseId?: string, folderId?: string}} scope - exactly one of these
 * @returns {Promise<{folders: object[], quizzes: object[], lessons: object[], notebooks: object[]}>}
 */
export async function collectCascadeItems(supabase, { courseId, folderId }) {
    const folders = [];
    const quizzes = [];
    const lessons = [];
    const notebooks = [];

    // Breadth-first walk of the folder tree under the given root (course or
    // a specific folder). folder_id/parent_folder_id are the only edges we
    // need to walk; course_id lets us grab all course-level quizzes/lessons/
    // folders in one query up front when starting from a course.
    let frontierFolderIds = [];

    if (courseId) {
        const { data: topFolders } = await supabase
            .from("folders")
            .select("id, course_id, parent_folder_id, name, created_by")
            .eq("course_id", courseId)
            .is("parent_folder_id", null);
        (topFolders || []).forEach((f) => folders.push(f));
        frontierFolderIds = (topFolders || []).map((f) => f.id);

        const { data: topQuizzes } = await supabase
            .from("quizzes")
            .select("*")
            .eq("course_id", courseId)
            .is("folder_id", null);
        (topQuizzes || []).forEach((q) => quizzes.push(q));

        const { data: topLessons } = await supabase
            .from("lessons")
            .select("*")
            .eq("course_id", courseId)
            .is("folder_id", null);
        (topLessons || []).forEach((l) => lessons.push(l));

        const { data: topNotebooks } = await supabase
            .from("notebooks")
            .select("*")
            .eq("course_id", courseId)
            .is("folder_id", null);
        (topNotebooks || []).forEach((n) => notebooks.push(n));
    } else if (folderId) {
        frontierFolderIds = [folderId];
    }

    while (frontierFolderIds.length > 0) {
        const { data: childFolders } = await supabase
            .from("folders")
            .select("id, course_id, parent_folder_id, name, created_by")
            .in("parent_folder_id", frontierFolderIds);

        const { data: childQuizzes } = await supabase
            .from("quizzes")
            .select("*")
            .in("folder_id", frontierFolderIds);

        const { data: childLessons } = await supabase
            .from("lessons")
            .select("*")
            .in("folder_id", frontierFolderIds);

        const { data: childNotebooks } = await supabase
            .from("notebooks")
            .select("*")
            .in("folder_id", frontierFolderIds);

        (childQuizzes || []).forEach((q) => quizzes.push(q));
        (childLessons || []).forEach((l) => lessons.push(l));
        (childNotebooks || []).forEach((n) => notebooks.push(n));

        const nextIds = (childFolders || []).map((f) => f.id);
        (childFolders || []).forEach((f) => folders.push(f));
        frontierFolderIds = nextIds;
    }

    // When starting directly from a folder (not a course), that folder's own
    // direct quizzes/lessons also need collecting — the loop above only
    // walks *descendant* folders' quizzes/lessons, starting one level down.
    if (folderId) {
        const { data: directQuizzes } = await supabase
            .from("quizzes")
            .select("*")
            .eq("folder_id", folderId);
        (directQuizzes || []).forEach((q) => quizzes.push(q));

        const { data: directLessons } = await supabase
            .from("lessons")
            .select("*")
            .eq("folder_id", folderId);
        (directLessons || []).forEach((l) => lessons.push(l));

        const { data: directNotebooks } = await supabase
            .from("notebooks")
            .select("*")
            .eq("folder_id", folderId);
        (directNotebooks || []).forEach((n) => notebooks.push(n));
    }

    return { folders, quizzes, lessons, notebooks };
}

// ── "إفراغ السلة" and the trash list (item-management actions in api/admin.js) ──────────

/**
 * How many days before an item's expires_at the UI starts warning that it is about to be
 * deleted for good: a fifth of the retention window, between 1 and 7 days. With the default
 * 30-day retention that is 6 days.
 * @param {number} retentionDays the current trash_retention_days setting
 */
export function trashWarnDays(retentionDays) {
    const days = Number(retentionDays);
    if (!Number.isFinite(days) || days < 1) return 1;
    return Math.min(7, Math.max(1, Math.ceil(days * 0.2)));
}

/**
 * Decides what "إفراغ السلة" (empty everything) may delete for this caller. Enforced on the
 * server; the client only mirrors it.
 *
 *   developer (isOwner)  -> every trash row.
 *   anyone else          -> ONLY the rows they deleted themselves (deleted_by = their admin id).
 *                           Rows of other admins in their scopes, and rows whose deleter was
 *                           removed (deleted_by NULL), are never purged here: they are
 *                           reported back as `skipped`, so the UI can say how many and why.
 *                           An admin with no scopes can still purge their own rows.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {{isOwner?: boolean, allowed_scopes?: string[]}} adminPayload (already passed through withFreshScopes)
 * @param {string|null} adminId admin_users.id of the caller
 * @returns {Promise<{purge: object[], skipped: number, byType: Record<string, number>, isOwner: boolean}>}
 */
export async function planTrashEmpty(supabase, adminPayload, adminId) {
    const isOwner = !!adminPayload?.isOwner;
    let purge = [];
    let skipped = 0;

    if (isOwner) {
        const { data, error } = await supabase.from("trash_items").select("*");
        if (error) throw error;
        purge = data || [];
    } else {
        if (adminId) {
            const { data, error } = await supabase.from("trash_items").select("*").eq("deleted_by", adminId);
            if (error) throw error;
            purge = data || [];
        }
        const scopes = Array.isArray(adminPayload?.allowed_scopes) ? adminPayload.allowed_scopes : [];
        if (scopes.length) {
            const { data, error } = await supabase
                .from("trash_items")
                .select("id, deleted_by")
                .in("education_type", scopes);
            if (error) throw error;
            const own = new Set(purge.map((r) => r.id));
            skipped = (data || []).filter((r) => !own.has(r.id)).length;
        }
    }

    const byType = {};
    for (const row of purge) byType[row.item_type] = (byType[row.item_type] || 0) + 1;
    return { purge, skipped, byType, isOwner };
}

/**
 * Display names for the admins who deleted the given trash rows: display_name, else the part of
 * the e-mail before "@" (the full address is not shown to other admins). Best effort: on any
 * failure every name is simply missing.
 * @returns {Promise<Map<string, string>>} admin id -> name
 */
export async function trashDeleterNames(supabase, rows) {
    const names = new Map();
    const ids = [...new Set((rows || []).map((r) => r.deleted_by).filter(Boolean))];
    if (!ids.length) return names;
    try {
        const { data, error } = await supabase.from("admin_users").select("id, email, display_name").in("id", ids);
        if (error) throw error;
        for (const a of data || []) {
            names.set(a.id, (a.display_name || "").trim() || String(a.email || "").split("@")[0] || "مشرف");
        }
    } catch (e) {
        console.error("[trash] deleter names lookup failed:", e?.message || e);
    }
    return names;
}
