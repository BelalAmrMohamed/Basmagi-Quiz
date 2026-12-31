// Server-side validation for quiz attempts reported by clients. The client can still lie
// about *having* finished a quiz, but every number is bounded so points cannot be inflated.
const MAX_BATCH = 200;
const DAILY_PER_EXAM = 5;
const DAILY_TOTAL = 200;
const DAY = 86400000;

export function maxPointsFor(score) {
    return Math.round(score * 10 * 1.65) + 50;
}

export function validateAttempt(a, now = Date.now()) {
    if (!a || typeof a !== "object") return null;
    const attemptId = String(a.id ?? a.attemptId ?? "");
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(attemptId)) return null;
    const examId = String(a.examId ?? "").slice(0, 200);
    if (!examId) return null;
    const score = Number(a.score), total = Number(a.total);
    if (!Number.isInteger(score) || !Number.isInteger(total) || total < 1 || total > 1000 || score < 0 || score > total) return null;
    const points = Number(a.pointsEarned);
    if (!Number.isInteger(points) || points < 0 || points > maxPointsFor(score)) return null;
    const t = new Date(a.date ?? a.takenAt ?? now).getTime();
    if (!Number.isFinite(t) || t > now + 5 * 60000 || t < now - 400 * DAY) return null;
    const te = Number.isFinite(Number(a.timeElapsed)) ? Math.max(0, Math.min(86400, Math.round(Number(a.timeElapsed)))) : null;
    return {
        attempt_id: attemptId,
        exam_id: examId,
        title: a.title ? String(a.title).slice(0, 200) : null,
        score, total,
        percentage: Math.round((score / total) * 100),
        points_earned: points,
        time_elapsed: te,
        mode: a.mode ? String(a.mode).slice(0, 30) : null,
        taken_at: new Date(t).toISOString(),
    };
}

/** Returns {accepted, rejected}. Applies per-exam and global per-day caps (UTC day). */
export function validateBatch(list, now = Date.now()) {
    const accepted = [], seen = new Set();
    const perExam = new Map(), perDay = new Map();
    let rejected = 0;
    for (const raw of Array.isArray(list) ? list.slice(0, MAX_BATCH) : []) {
        const v = validateAttempt(raw, now);
        if (!v || seen.has(v.attempt_id)) { rejected++; continue; }
        const day = v.taken_at.slice(0, 10);
        const ek = day + "|" + v.exam_id;
        if ((perExam.get(ek) || 0) >= DAILY_PER_EXAM || (perDay.get(day) || 0) >= DAILY_TOTAL) { rejected++; continue; }
        perExam.set(ek, (perExam.get(ek) || 0) + 1);
        perDay.set(day, (perDay.get(day) || 0) + 1);
        seen.add(v.attempt_id);
        accepted.push(v);
    }
    return { accepted, rejected };
}

export async function recordAttempts(supabase, ownerType, ownerId, list, badgeIds) {
    const { accepted, rejected } = validateBatch(list);
    const badges = Array.isArray(badgeIds)
        ? [...new Set(badgeIds.map((b) => String(b).slice(0, 60)))].slice(0, 60)
        : null;
    const { data, error } = await supabase.rpc("record_profile_attempts", {
        p_owner_type: ownerType, p_owner_id: ownerId, p_attempts: accepted, p_badge_ids: badges,
    });
    if (error) return { error };
    const row = Array.isArray(data) ? data[0] : data;
    return {
        rejected,
        inserted: row?.inserted ?? 0,
        totals: row && {
            totalPoints: row.total_points, totalQuizzes: row.total_quizzes,
            totalBadges: row.total_badges, currentLevel: row.current_level,
        },
    };
}

export async function updateAttemptScore(supabase, ownerType, ownerId, rawAttempt) {
    const v = validateAttempt(rawAttempt);
    if (!v) return { status: 400, error: "بيانات النتيجة غير صالحة" };
    const { data, error } = await supabase.rpc("update_profile_attempt_score", {
        p_owner_type: ownerType,
        p_owner_id: ownerId,
        p_attempt_id: v.attempt_id,
        p_score: v.score,
        p_total: v.total,
        p_percentage: v.percentage,
        p_points_earned: v.points_earned,
    });
    if (error) return { error };
    const row = Array.isArray(data) ? data[0] : data;
    return {
        updated: !!row?.updated,
        deltaPoints: row?.delta_points ?? 0,
        totals: row && {
            totalPoints: row.total_points,
            totalQuizzes: row.total_quizzes,
            totalBadges: row.total_badges,
            currentLevel: row.current_level,
        },
    };
}

export async function listAttempts(supabase, ownerType, ownerId, limit = 200) {
    const { data } = await supabase.from("profile_attempts")
        .select("attempt_id, exam_id, title, score, total, percentage, points_earned, time_elapsed, mode, taken_at")
        .eq("owner_type", ownerType).eq("owner_id", ownerId)
        .order("taken_at", { ascending: false }).order("id", { ascending: false }).limit(limit);
    return (data || []).map((r) => ({
        id: r.attempt_id, examId: r.exam_id, title: r.title, score: r.score, total: r.total,
        percentage: r.percentage, pointsEarned: r.points_earned, timeElapsed: r.time_elapsed,
        mode: r.mode, date: r.taken_at,
    }));
}
