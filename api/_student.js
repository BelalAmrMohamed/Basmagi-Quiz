// Optional student accounts (Supabase Auth user, NOT an admin). Profiles are public by default.
import { slugifyHandle, validateHandleFormat } from "./_handle.js";
import { isDeveloperEmail } from "./_roles.js";
import { storeImage, removeObject } from "./_media.js";

export const RESERVED_HANDLES = new Set([
    "admin","api","profile","home","login","signin","signup","settings","leaderboard","quiz","quizzes",
    "exam","result","results","my-content","content","lesson","lessons","notebook","notebooks","about",
    "help","support","privacy","terms","dashboard","developer","dev","root","null","undefined","me","user","users","static","assets","public","src",
]);
const HANDLE_COOLDOWN_MS = 30 * 86400000;
const SOCIAL_KEYS = ["facebook", "instagram", "twitter", "x", "github", "linkedin", "youtube", "telegram", "whatsapp", "website", "tiktok"];

const OWNER_COLS = "id, handle, display_name, bio, avatar_url, banner_url, social_links, bookmarks, is_private, is_hidden, total_points, total_quizzes, total_badges, badge_ids, current_level, activity_heatmap, weekly_goal, claimed_local_at, handle_changed_at, profile_updated_at, created_at";

export async function requireStudent(req, supabase) {
    const h = req.headers?.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    if (!token) { const e = new Error("Unauthorized"); e.status = 401; throw e; }
    const { data, error } = await supabase.auth.getUser(token);
    const u = data?.user;
    if (error || !u) { const e = new Error("Unauthorized"); e.status = 401; throw e; }
    if (isDeveloperEmail(u.email)) { const e = new Error("Use the admin profile"); e.status = 403; throw e; }
    const { data: adm } = await supabase.from("admin_users").select("id").eq("email", String(u.email || "").toLowerCase()).maybeSingle();
    if (adm) { const e = new Error("Use the admin profile"); e.status = 403; throw e; }
    return u;
}

export function isHandleAvailable(supabase, handle, selfId) {
    return (async () => {
        if (RESERVED_HANDLES.has(handle)) return false;
        const [a, s] = await Promise.all([
            supabase.from("admin_users").select("id").ilike("handle", handle).maybeSingle(),
            supabase.from("student_profiles").select("id").ilike("handle", handle).maybeSingle(),
        ]);
        if (a.data) return false;
        if (s.data && s.data.id !== selfId) return false;
        return true;
    })();
}

export async function ensureStudent(supabase, user) {
    const { data: ex } = await supabase.from("student_profiles").select(OWNER_COLS).eq("id", user.id).maybeSingle();
    if (ex) return ex;
    const name = String(user.user_metadata?.full_name || user.user_metadata?.name || "").trim().slice(0, 60) || null;
    let base = slugifyHandle((user.email || "").split("@")[0]) || "student";
    if (base.length < 3) base = (base + "student").slice(0, 12);
    for (let i = 0; i < 8; i++) {
        const cand = i === 0 ? base : `${base}${Math.floor(100 + Math.random() * 9000)}`.slice(0, 30);
        if (!(await isHandleAvailable(supabase, cand, user.id))) continue;
        const { data, error } = await supabase.from("student_profiles")
            .insert({ id: user.id, handle: cand, display_name: name }).select(OWNER_COLS).maybeSingle();
        if (data) return data;
        if (error && error.code === "23505") {
            const { data: again } = await supabase.from("student_profiles").select(OWNER_COLS).eq("id", user.id).maybeSingle();
            if (again) return again;
            continue;
        }
        if (error) throw error;
    }
    throw new Error("handle allocation failed");
}

export function ownerShape(r) {
    return {
        ...publicShape(r, true),
        isPrivate: !!r.is_private, bookmarks: r.bookmarks || [], claimedLocal: !!r.claimed_local_at,
        profileUpdatedAt: r.profile_updated_at, handleChangedAt: r.handle_changed_at, isHidden: !!r.is_hidden,
    };
}

export function publicShape(r, full = false) {
    return {
        kind: "student", handle: r.handle, displayName: r.display_name || r.handle, bio: r.bio || "",
        avatarUrl: r.avatar_url || null, bannerUrl: r.banner_url || null, socialLinks: r.social_links || {},
        totalPoints: r.total_points, totalQuizzes: r.total_quizzes, totalBadges: r.total_badges,
        badgeIds: r.badge_ids || [], currentLevel: r.current_level, activityHeatmap: r.activity_heatmap || {},
        weeklyGoal: Number.isInteger(r.weekly_goal) ? r.weekly_goal : 5,
        ...(full ? {} : {}),
    };
}

function cleanSocial(o) {
    const out = {};
    if (!o || typeof o !== "object") return out;
    for (const k of SOCIAL_KEYS) {
        const v = typeof o[k] === "string" ? o[k].trim().slice(0, 200) : "";
        if (!v) continue;
        if (/^(javascript|data|vbscript):/i.test(v)) continue;
        out[k] = v;
    }
    return out;
}

/** Applies a profile edit. Returns {row} | {status, error, current?}. Last-write-wins guard via expectedUpdatedAt. */
export async function applyStudentUpdate(supabase, row, body, now = Date.now()) {
    if (body.expectedUpdatedAt && new Date(body.expectedUpdatedAt).getTime() !== new Date(row.profile_updated_at).getTime()) {
        return { status: 409, error: "تم تعديل الملف من جهاز آخر", current: ownerShape(row) };
    }
    const patch = {};
    if ("displayName" in body) {
        const n = String(body.displayName || "").trim();
        if (n.length > 60) return { status: 400, error: "الاسم طويل جداً" };
        patch.display_name = n || null;
    }
    if ("bio" in body) {
        const b = String(body.bio || "").trim();
        if (b.length > 300) return { status: 400, error: "النبذة طويلة جداً" };
        patch.bio = b || null;
    }
    if ("socialLinks" in body) patch.social_links = cleanSocial(body.socialLinks);
    if ("isPrivate" in body) patch.is_private = !!body.isPrivate;
    if ("weeklyGoal" in body) {
        const g = Number(body.weeklyGoal);
        if (!Number.isInteger(g) || g < 1 || g > 50) return { status: 400, error: "الهدف الأسبوعي يجب أن يكون بين 1 و 50" };
        patch.weekly_goal = g;
    }
    if ("bookmarks" in body && Array.isArray(body.bookmarks)) {
        patch.bookmarks = body.bookmarks.slice(0, 200).map((b) => String(b).slice(0, 200));
    }
    if (body.handle && String(body.handle).toLowerCase() !== row.handle) {
        const h = slugifyHandle(body.handle);
        const v = validateHandleFormat(h);
        if (!v.valid) return { status: 400, error: v.message };
        if (row.handle_changed_at && now - new Date(row.handle_changed_at).getTime() < HANDLE_COOLDOWN_MS) {
            return { status: 429, error: "يمكن تغيير المعرّف مرة كل 30 يوماً" };
        }
        if (!(await isHandleAvailable(supabase, h, row.id))) return { status: 409, error: "هذا المعرّف مستخدم بالفعل" };
        patch.handle = h;
        patch.handle_changed_at = new Date(now).toISOString();
    }
    const removed = [];
    for (const [kind, urlCol, objCol, flag] of [["avatar", "avatar_url", "avatar_object", "removeAvatar"], ["banner", "banner_url", "banner_object", "removeBanner"]]) {
        if (body[flag]) { patch[urlCol] = null; patch[objCol] = null; removed.push(row[objCol]); }
    }
    if (!Object.keys(patch).length) return { row };
    patch.profile_updated_at = new Date(now).toISOString();
    const { data, error } = await supabase.from("student_profiles").update(patch).eq("id", row.id).select(OWNER_COLS).maybeSingle();
    if (error) {
        if (error.code === "23505") return { status: 409, error: "هذا المعرّف مستخدم بالفعل" };
        console.error("[_student] update:", error);
        return { status: 500, error: "تعذر حفظ التعديلات" };
    }
    for (const p of removed) await removeObject(supabase, p);
    return { row: data };
}

export async function uploadStudentImage(supabase, row, kind, payload) {
    const up = await storeImage(supabase, "student", row.id, kind, payload);
    if (up.error) return { status: up.status || 400, error: up.error };
    const [urlCol, objCol] = kind === "avatar" ? ["avatar_url", "avatar_object"] : ["banner_url", "banner_object"];
    const old = row[objCol];
    const { data, error } = await supabase.from("student_profiles")
        .update({ [urlCol]: up.url, [objCol]: up.path, profile_updated_at: new Date().toISOString() })
        .eq("id", row.id).select(OWNER_COLS).maybeSingle();
    if (error) return { status: 500, error: "تعذر حفظ الصورة" };
    if (old && old !== up.path) await removeObject(supabase, old);
    return { row: data };
}

export const STUDENT_COLS = OWNER_COLS;
