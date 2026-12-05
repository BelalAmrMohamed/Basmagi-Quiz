// Creator stats for admin profiles (mounted by api/admin.js, so no new Vercel function).
//
//   creatorStats(supabase, adminId, { all })   PUBLIC: totals + per-item views / attempts, built only
//                                              from the counters (lessons.view_count, notebooks.view_count,
//                                              quizzes.attempt_count). No completion or abandonment data.
//   topReportedQuestions(supabase, adminId)    CREATOR ONLY: the creator's most-reported questions.
//                                              The caller must have verified the admin token.

export const TOP_LIMIT = 10;
export const ALL_LIMIT = 200;
const FETCH_LIMIT = 2000; // items per type read for the totals
const REPORT_ROWS_LIMIT = 5000;
const ID_CHUNK = 100;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function shape(rows, countKey, hrefOf, all) {
    const items = (rows || [])
        .map((r) => ({ id: r.id, title: r.title || "", href: hrefOf(r), count: num(r[countKey]) }))
        .sort((a, b) => b.count - a.count || String(a.title).localeCompare(String(b.title)));
    const total = items.reduce((s, i) => s + i.count, 0);
    const limit = all ? ALL_LIMIT : TOP_LIMIT;
    return { total, count: items.length, items: items.slice(0, limit), hasMore: items.length > limit };
}

export async function creatorStats(supabase, adminId, { all = false } = {}) {
    const [q, l, n] = await Promise.all([
        supabase.from("quiz_public").select("id, title, attempt_count, meta_id:data->meta->>id").eq("uploaded_by", adminId).limit(FETCH_LIMIT),
        supabase.from("lessons").select("id, slug, title, view_count").eq("created_by", adminId).limit(FETCH_LIMIT),
        supabase.from("notebooks").select("id, slug, title, view_count").eq("created_by", adminId).limit(FETCH_LIMIT),
    ]);
    const failed = [q, l, n].find((r) => r.error);
    if (failed) throw new Error(failed.error.message || "creator stats query failed");
    const quizzes = shape(q.data, "attempt_count", (r) => (r.meta_id ? `/quiz/${encodeURIComponent(r.meta_id)}` : null), all);
    const lessons = shape(l.data, "view_count", (r) => `/lesson/${encodeURIComponent(r.slug || r.id)}`, all);
    const notebooks = shape(n.data, "view_count", (r) => `/notebook/${encodeURIComponent(r.slug || r.id)}`, all);
    return {
        totals: { lessonViews: lessons.total, notebookViews: notebooks.total, quizAttempts: quizzes.total },
        lessons: { count: lessons.count, items: lessons.items, hasMore: lessons.hasMore },
        notebooks: { count: notebooks.count, items: notebooks.items, hasMore: notebooks.hasMore },
        quizzes: { count: quizzes.count, items: quizzes.items, hasMore: quizzes.hasMore },
    };
}

export async function topReportedQuestions(supabase, adminId, limit = TOP_LIMIT) {
    const { data: quizzes, error } = await supabase.from("quizzes").select("id, title, meta_id:data->meta->>id").eq("uploaded_by", adminId).limit(FETCH_LIMIT);
    if (error) throw new Error(error.message || "reports query failed");
    const byId = new Map((quizzes || []).map((z) => [z.id, z]));
    const ids = [...byId.keys()];
    const groups = new Map();
    let read = 0;
    for (let i = 0; i < ids.length && read < REPORT_ROWS_LIMIT; i += ID_CHUNK) {
        const { data, error: e2 } = await supabase.from("reports").select("quiz_id, question_index, status")
            .in("quiz_id", ids.slice(i, i + ID_CHUNK)).limit(REPORT_ROWS_LIMIT - read);
        if (e2) throw new Error(e2.message || "reports query failed");
        for (const r of data || []) {
            read += 1;
            const key = `${r.quiz_id}:${r.question_index ?? 0}`;
            const g = groups.get(key) || { quizId: r.quiz_id, questionIndex: r.question_index ?? 0, total: 0, pending: 0 };
            g.total += 1;
            if (r.status === "pending") g.pending += 1;
            groups.set(key, g);
        }
    }
    return [...groups.values()]
        .sort((a, b) => b.total - a.total || b.pending - a.pending)
        .slice(0, limit)
        .map((g) => {
            const z = byId.get(g.quizId) || {};
            return {
                quizId: g.quizId,
                quizTitle: z.title || "",
                href: z.meta_id ? `/quiz/${encodeURIComponent(z.meta_id)}` : null,
                questionNumber: num(g.questionIndex) + 1,
                total: g.total,
                pending: g.pending,
            };
        });
}
