// Handlers for the optional student account, mounted by api/user-profile.js
// (kept in a helper file so the Vercel function count does not grow).
import { handleAuthError } from "./_middleware.js";
import { isRateLimitedAsync } from "./_rateLimit.js";
import { requireStudent, ensureStudent, ownerShape, publicShape, applyStudentUpdate, uploadStudentImage, STUDENT_COLS } from "./_student.js";
import { recordAttempts, updateAttemptScore, listAttempts } from "./_attempts.js";
import { FOLLOW_ACTIONS, handleFollowAction, followCountsFor } from "./_follows.js";

// Per IP per minute, per action. Generous on purpose: a whole campus can share one IP, and the
// CDN already answers repeats (s-maxage), so only cache misses ever count here.
export const PUBLIC_LIMITS = { "follow-counts": 120, "achievements-public": 60, leaderboard: 60 };
const ip = (req) => String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
const fail = (res, e) => (e?.status ? res.status(e.status).json({ error: e.message }) : handleAuthError(e, res));

export const PUBLIC_ACTIONS = new Set(["student-public", "leaderboard", "student-attempts-public", "follow-counts", "achievements-public"]);
export const STUDENT_ACTIONS = new Set([
    "student-me", "student-update", "student-upload", "student-attempts", "student-update-attempt", "student-delete-attempt", "student-delete-account",
    ...FOLLOW_ACTIONS,
]);

export async function handleStudentAction(action, req, res, supabase) {
    try {
        const publicLimit = PUBLIC_LIMITS[action];
        if (publicLimit && (await isRateLimitedAsync(`student-public:${action}:${ip(req)}`, publicLimit))) {
            res.setHeader("Retry-After", "60");
            return res.status(429).json({ error: "طلبات كثيرة، حاول لاحقاً" });
        }
        if (action === "student-public") return await publicProfile(req, res, supabase);
        if (action === "leaderboard") return await leaderboard(req, res, supabase);
        if (action === "achievements-public") return await achievementsPublic(req, res, supabase);
        if (action === "follow-counts") {
            const counts = await followCountsFor(supabase, req.query?.handle);
            if (!counts) return res.status(400).json({ error: "اسم مستخدم غير صالح" });
            res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=120");
            return res.status(200).json(counts);
        }
        if (req.method !== "POST" && action !== "student-me") return res.status(405).json({ error: "Method not allowed" });
        if (action !== "student-me" && (await isRateLimitedAsync(`student-write:${ip(req)}`, 60))) return res.status(429).json({ error: "طلبات كثيرة، حاول لاحقاً" });

        const user = await requireStudent(req, supabase);
        const row = await ensureStudent(supabase, user);
        const body = req.body || {};

        if (FOLLOW_ACTIONS.has(action)) return await handleFollowAction(action, body, res, supabase, user.id);

        if (action === "student-me") {
            const attempts = await listAttempts(supabase, "student", user.id);
            return res.status(200).json({ profile: ownerShape(row), attempts });
        }
        if (action === "student-update") {
            const r = await applyStudentUpdate(supabase, row, body);
            if (r.error) return res.status(r.status).json({ error: r.error, current: r.current });
            return res.status(200).json({ profile: ownerShape(r.row) });
        }
        if (action === "student-upload") {
            if (!["avatar", "banner"].includes(body.kind)) return res.status(400).json({ error: "نوع الصورة غير صالح" });
            const r = await uploadStudentImage(supabase, row, body.kind, body.image);
            if (r.error) return res.status(r.status).json({ error: r.error });
            return res.status(200).json({ profile: ownerShape(r.row) });
        }
        if (action === "student-attempts") {
            // body.claim = first sign-in: import local history once.
            if (body.claim && row.claimed_local_at) return res.status(200).json({ profile: ownerShape(row), inserted: 0, alreadyClaimed: true });
            const r = await recordAttempts(supabase, "student", user.id, body.attempts, body.badgeIds);
            if (r.error) { console.error("[student-attempts]", r.error); return res.status(500).json({ error: "تعذر حفظ النتائج" }); }
            if (body.claim) await supabase.from("student_profiles").update({ claimed_local_at: new Date().toISOString() }).eq("id", user.id);
            const { data: fresh } = await supabase.from("student_profiles").select(STUDENT_COLS).eq("id", user.id).maybeSingle();
            return res.status(200).json({ profile: ownerShape(fresh), inserted: r.inserted, rejected: r.rejected });
        }
        if (action === "student-update-attempt") {
            const r = await updateAttemptScore(supabase, "student", user.id, body.attempt);
            if (r.status) return res.status(r.status).json({ error: r.error });
            if (r.error) { console.error("[student-update-attempt]", r.error); return res.status(500).json({ error: "تعذر تحديث النتيجة" }); }
            const { data: fresh } = await supabase.from("student_profiles").select(STUDENT_COLS).eq("id", user.id).maybeSingle();
            return res.status(200).json({ updated: r.updated, deltaPoints: r.deltaPoints, profile: ownerShape(fresh) });
        }
        if (action === "student-delete-attempt") {
            const { data, error } = await supabase.rpc("delete_profile_attempt", { p_owner_type: "student", p_owner_id: user.id, p_attempt_id: String(body.attemptId || "") });
            if (error) return res.status(500).json({ error: "تعذر الحذف" });
            const { data: fresh } = await supabase.from("student_profiles").select(STUDENT_COLS).eq("id", user.id).maybeSingle();
            return res.status(200).json({ deleted: !!data, profile: ownerShape(fresh) });
        }
        if (action === "student-delete-account") {
            if (body.confirm !== row.handle) return res.status(400).json({ error: "تأكيد غير صحيح" });
            await supabase.from("profile_attempts").delete().eq("owner_type", "student").eq("owner_id", user.id);
            await supabase.from("student_profiles").delete().eq("id", user.id);
            return res.status(200).json({ deleted: true });
        }
        return res.status(400).json({ error: "Invalid action" });
    } catch (e) {
        if (e?.status) return fail(res, e);
        console.error("[student]", action, e);
        return res.status(500).json({ error: "خطأ في الخادم" });
    }
}

async function publicProfile(req, res, supabase) {
    const handle = String(req.query?.handle || "").toLowerCase().replace(/^@/, "");
    if (!/^[a-z0-9_-]{3,30}$/.test(handle)) return res.status(400).json({ error: "معرّف غير صالح" });
    const { data } = await supabase.from("student_profiles").select(STUDENT_COLS).eq("handle", handle).maybeSingle();
    if (!data || data.is_hidden || data.is_private) return res.status(404).json({ error: "الملف غير موجود" });
    const attempts = (await listAttempts(supabase, "student", data.id, 30)).map(({ id, ...a }) => a);
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).json({ profile: publicShape(data), attempts });
}

async function leaderboard(req, res, supabase) {
    // Students + admins/developers compete in ONE ranking (admins are students too; their points
    // come from the quizzes they solve). Each source is capped at 10: the merged top 10 can never need more.
    const [stu, adm] = await Promise.all([
        supabase.from("student_profiles")
            .select("id, handle, display_name, avatar_url, total_points, current_level, created_at")
            .eq("is_private", false).eq("is_hidden", false).gt("total_points", 0)
            .order("total_points", { ascending: false }).order("created_at", { ascending: true }).limit(10),
        supabase.from("admin_users")
            .select("id, handle, display_name, avatar_url, total_points, current_level")
            .not("handle", "is", null).neq("handle", "").gt("total_points", 0)
            .order("total_points", { ascending: false }).limit(10),
    ]);
    if (stu.error) return res.status(500).json({ error: "خطأ في الخادم" });
    const rows = [
        ...(stu.data || []).map((r) => ({ ...r, isAdmin: false })),
        ...(adm.error ? [] : (adm.data || []).map((r) => ({ ...r, isAdmin: true, created_at: "" }))),
    ].sort((a, b) => (b.total_points || 0) - (a.total_points || 0) || String(a.created_at).localeCompare(String(b.created_at)))
        .slice(0, 10);

    const countAbove = async (pts) => {
        const [s, a] = await Promise.all([
            supabase.from("student_profiles").select("id", { count: "exact", head: true })
                .eq("is_private", false).eq("is_hidden", false).gt("total_points", pts),
            supabase.from("admin_users").select("id", { count: "exact", head: true })
                .not("handle", "is", null).neq("handle", "").gt("total_points", pts),
        ]);
        return (s.count || 0) + (a.count || 0);
    };

    let me = null;
    // An admin's own rank: their session token is not a Supabase one, so the client names the handle.
    // Points and rank are public data (the same numbers the rows above show).
    const meHandle = String(req.query?.me || "").trim().toLowerCase();
    if (/^[a-z0-9_-]{3,30}$/.test(meHandle)) {
        const { data: a } = await supabase.from("admin_users").select("total_points, handle").eq("handle", meHandle).maybeSingle();
        if (a?.handle) me = { rank: (await countAbove(a.total_points || 0)) + 1, totalPoints: a.total_points || 0 };
    }
    if (!me && (req.headers?.authorization || "").startsWith("Bearer ")) {
        try {
            const token = req.headers.authorization.slice(7);
            const { data: auth } = await supabase.auth.getUser(token);
            const email = String(auth?.user?.email || "").toLowerCase();
            const { data: adminRow } = email
                ? await supabase.from("admin_users").select("total_points, handle").eq("email", email).maybeSingle()
                : { data: null };
            if (adminRow && adminRow.handle) {
                me = { rank: (await countAbove(adminRow.total_points || 0)) + 1, totalPoints: adminRow.total_points || 0 };
            } else {
                const user = await requireStudent(req, supabase);
                const { data: mine } = await supabase.from("student_profiles").select("total_points, is_private, is_hidden").eq("id", user.id).maybeSingle();
                if (mine && !mine.is_private && !mine.is_hidden) {
                    me = { rank: (await countAbove(mine.total_points)) + 1, totalPoints: mine.total_points };
                }
            }
        } catch { /* anonymous view */ }
    }
    res.setHeader("Cache-Control", me && (req.headers?.authorization || "") ? "private, no-store" : "public, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).json({
        entries: rows.map((r, i) => ({ rank: i + 1, handle: r.handle, displayName: r.display_name || r.handle, avatarUrl: typeof r.avatar_url === "string" && r.avatar_url.startsWith("data:") && r.avatar_url.length > 60000 ? null : r.avatar_url, totalPoints: r.total_points, level: r.current_level, isAdmin: r.isAdmin })),
        me,
    });
}

/** Public timeline (levels reached + badges earned, newest first). Private/hidden students expose nothing. */
async function achievementsPublic(req, res, supabase) {
    const h = String(req.query?.handle || "").trim().toLowerCase();
    if (!/^[a-z0-9_-]{3,30}$/.test(h)) return res.status(400).json({ error: "اسم مستخدم غير صالح" });
    let owner = null;
    const { data: adm } = await supabase.from("admin_users").select("id").eq("handle", h).maybeSingle();
    if (adm) owner = { type: "admin", id: adm.id };
    else {
        const { data: stu } = await supabase.from("student_profiles").select("id, is_private, is_hidden").eq("handle", h).maybeSingle();
        if (stu && !stu.is_private && !stu.is_hidden) owner = { type: "student", id: stu.id };
    }
    res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
    if (!owner) return res.status(200).json({ items: [] });
    const { data, error } = await supabase.from("profile_achievements").select("kind, ref, occurred_at")
        .eq("owner_type", owner.type).eq("owner_id", owner.id)
        .order("occurred_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(80);
    if (error) return res.status(200).json({ items: [] });
    return res.status(200).json({ items: (data || []).map((r) => ({ kind: r.kind, ref: r.ref, at: r.occurred_at })) });
}
