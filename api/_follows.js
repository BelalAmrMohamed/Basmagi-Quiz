// Student follows + the student inbox (mounted by api/_studentActions.js, so no new Vercel function).
//
//   student-follows               -> { follows }
//   student-follow     { targetType, targetKey } | { targets: [..] }   -> { follows }
//   student-unfollow   { targetType, targetKey } | { targets: [..] }   -> { follows }
//   student-notifications          { limit?, before? }  -> { items, unread, hasMore }
//   student-notifications-count    -> { unread }
//   student-notifications-read     { ids } | { all: true }  -> { ok }
//   student-notifications-delete   { ids }  -> { ok }
//
// Uploads reach followers through notifyFollowers() (called from notifyUpload): one SQL call
// (fanout_follow_notifications) that groups unread rows, so a 40-file folder is ONE line.

export const FOLLOW_ACTIONS = new Set([
    "student-follows", "student-follow", "student-unfollow",
    "student-notifications", "student-notifications-count", "student-notifications-read", "student-notifications-delete",
    "student-notifications-prefs-get", "student-notifications-prefs-set",
]);

/** Types a student may mute / silence. Keep in sync with MUTABLE_TYPES in the notification-center. */
export const STUDENT_MUTABLE_TYPES = ["follow_upload"];

async function getStudentPrefs(supabase, userId) {
    try {
        const { data } = await supabase.from("student_profiles").select("notification_muted, notification_quiet").eq("id", userId).maybeSingle();
        const ok = (a) => (Array.isArray(a) ? a.filter((t) => STUDENT_MUTABLE_TYPES.includes(t)) : []);
        const muted = ok(data?.notification_muted);
        return { muted, quiet: ok(data?.notification_quiet).filter((t) => !muted.includes(t)) };
    } catch (_) { return { muted: [], quiet: [] }; }
}

export const MAX_FOLLOWS = 100;
const MAX_BATCH = 50;
const PAGE_DEFAULT = 20;
const PAGE_MAX = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE_RE = /^[a-z0-9_-]{3,30}$/;
const COURSE_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
const ITEM_COLS = "id, type, title, body, href, meta, count, read_at, created_at, updated_at";

/** Normalises one { targetType, targetKey } or returns null. */
export function cleanTarget(t) {
    const type = t?.targetType;
    const raw = String(t?.targetKey ?? "").trim();
    if (type === "admin") {
        const key = raw.replace(/^@/, "").toLowerCase();
        return HANDLE_RE.test(key) ? { targetType: "admin", targetKey: key } : null;
    }
    if (type === "course") return COURSE_RE.test(raw) ? { targetType: "course", targetKey: raw } : null;
    return null;
}

function targetsOf(body) {
    const list = Array.isArray(body?.targets) ? body.targets.slice(0, MAX_BATCH) : [body];
    const seen = new Set();
    return list.map(cleanTarget).filter((t) => {
        if (!t) return false;
        const k = `${t.targetType}:${t.targetKey}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

async function listFollows(supabase, userId) {
    const { data, error } = await supabase.from("student_follows")
        .select("target_type, target_key, created_at").eq("follower_id", userId)
        .order("created_at", { ascending: false }).limit(MAX_FOLLOWS + 1);
    if (error) throw error;
    return (data || []).map((r) => ({ targetType: r.target_type, targetKey: r.target_key, createdAt: r.created_at }));
}

async function unreadCount(supabase, userId) {
    // Silenced ("quiet") types stay in the list but never count on the badge.
    const prefs = await getStudentPrefs(supabase, userId);
    const silent = [...prefs.muted, ...prefs.quiet];
    let q = supabase.from("student_notifications")
        .select("id", { count: "exact", head: true }).eq("recipient_id", userId).is("read_at", null);
    if (silent.length) q = q.not("type", "in", `(${silent.join(",")})`);
    const { count, error } = await q;
    if (error) throw error;
    return count || 0;
}

export async function handleFollowAction(action, body, res, supabase, userId) {
    try {
        if (action === "student-follows") return res.status(200).json({ follows: await listFollows(supabase, userId) });

        if (action === "student-follow") {
            const wanted = targetsOf(body);
            if (!wanted.length) return res.status(400).json({ error: "هدف المتابعة غير صالح" });
            const existing = await listFollows(supabase, userId);
            const have = new Set(existing.map((f) => `${f.targetType}:${f.targetKey}`));
            const fresh = wanted.filter((t) => !have.has(`${t.targetType}:${t.targetKey}`));
            if (existing.length + fresh.length > MAX_FOLLOWS) {
                return res.status(400).json({ error: `وصلت للحد الأقصى (${MAX_FOLLOWS}) من المتابعات` });
            }
            // An admin handle must exist: following a typo would silently never notify.
            const valid = [];
            for (const t of fresh) {
                if (t.targetType === "admin") {
                    const { data } = await supabase.from("admin_users").select("handle").ilike("handle", t.targetKey).maybeSingle();
                    if (!data) {
                        if (wanted.length === 1) return res.status(404).json({ error: "هذا الحساب غير موجود" });
                        continue;
                    }
                }
                valid.push({ follower_id: userId, target_type: t.targetType, target_key: t.targetKey });
            }
            if (valid.length) {
                const { error } = await supabase.from("student_follows")
                    .upsert(valid, { onConflict: "follower_id,target_type,target_key", ignoreDuplicates: true });
                if (error) throw error;
            }
            return res.status(200).json({ follows: await listFollows(supabase, userId) });
        }

        if (action === "student-unfollow") {
            const wanted = targetsOf(body);
            if (!wanted.length) return res.status(400).json({ error: "هدف المتابعة غير صالح" });
            for (const t of wanted) {
                const { error } = await supabase.from("student_follows").delete()
                    .eq("follower_id", userId).eq("target_type", t.targetType).eq("target_key", t.targetKey);
                if (error) throw error;
            }
            return res.status(200).json({ follows: await listFollows(supabase, userId) });
        }

        if (action === "student-notifications-prefs-get") {
            const prefs = await getStudentPrefs(supabase, userId);
            return res.status(200).json({ ...prefs, unread: await unreadCount(supabase, userId) });
        }
        if (action === "student-notifications-prefs-set") {
            if (!Array.isArray(body?.muted)) return res.status(400).json({ error: "قائمة الأنواع غير صالحة." });
            const pick = (a) => [...new Set((Array.isArray(a) ? a : []).filter((t) => STUDENT_MUTABLE_TYPES.includes(t)))];
            const muted = pick(body.muted);
            const quiet = pick(body.quiet).filter((t) => !muted.includes(t));
            const { error } = await supabase.from("student_profiles").update({ notification_muted: muted, notification_quiet: quiet }).eq("id", userId);
            if (error) throw error;
            return res.status(200).json({ muted, quiet, unread: await unreadCount(supabase, userId) });
        }

        if (action === "student-notifications-count") return res.status(200).json({ unread: await unreadCount(supabase, userId) });

        if (action === "student-notifications") {
            const limit = Math.min(Math.max(parseInt(body?.limit, 10) || PAGE_DEFAULT, 1), PAGE_MAX);
            let q = supabase.from("student_notifications").select(ITEM_COLS).eq("recipient_id", userId)
                .order("updated_at", { ascending: false }).limit(limit + 1);
            if (body?.before && !Number.isNaN(Date.parse(body.before))) q = q.lt("updated_at", new Date(body.before).toISOString());
            const { data, error } = await q;
            if (error) throw error;
            const rows = data || [];
            return res.status(200).json({ items: rows.slice(0, limit), hasMore: rows.length > limit, unread: await unreadCount(supabase, userId) });
        }

        if (action === "student-notifications-read") {
            let q = supabase.from("student_notifications").update({ read_at: new Date().toISOString() })
                .eq("recipient_id", userId).is("read_at", null);
            if (!body?.all) {
                const ids = (Array.isArray(body?.ids) ? body.ids : []).filter((i) => UUID_RE.test(String(i))).slice(0, 100);
                if (!ids.length) return res.status(400).json({ error: "معرّفات غير صالحة" });
                q = q.in("id", ids);
            }
            const { error } = await q;
            if (error) throw error;
            return res.status(200).json({ ok: true });
        }

        if (action === "student-notifications-delete") {
            const ids = (Array.isArray(body?.ids) ? body.ids : []).filter((i) => UUID_RE.test(String(i))).slice(0, 100);
            if (!ids.length) return res.status(400).json({ error: "معرّفات غير صالحة" });
            const { error } = await supabase.from("student_notifications").delete().eq("recipient_id", userId).in("id", ids);
            if (error) throw error;
            return res.status(200).json({ ok: true });
        }
        return res.status(400).json({ error: "Invalid action" });
    } catch (e) {
        console.error("[follows]", action, e?.message || e);
        return res.status(500).json({ error: "خطأ في الخادم" });
    }
}

/**
 * Tells the followers of `adminId` (and of the course) that something new is up. NEVER throws:
 * a failed fan-out must not fail the upload that triggered it.
 * @returns {Promise<number>} students notified
 */
export async function notifyFollowers(supabase, adminId, { kind, title, href, courseKey } = {}) {
    if (!adminId || !kind) return 0;
    try {
        const { data, error } = await supabase.rpc("fanout_follow_notifications", {
            p_admin_id: adminId,
            p_course_key: courseKey ? String(courseKey).slice(0, 120) : null,
            p_kind: kind,
            p_title: String(title || "").slice(0, 200),
            p_href: typeof href === "string" && /^\/([^/\\]|$)/.test(href) && href.length <= 500 ? href : null,
        });
        if (error) throw error;
        return Number(data) || 0;
    } catch (e) {
        console.error("[follows] fan-out failed:", e?.message || e);
        return 0;
    }
}
