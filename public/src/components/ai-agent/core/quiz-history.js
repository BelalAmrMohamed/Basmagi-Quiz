// PURE: turns the local attempt history and mistake log into the get_quiz_history answer.
const WEAK_BELOW = 70;

export function buildQuizHistory({ attempts = [], mistakes = [] }, { limit = 10, query = "" } = {}) {
  const max = Math.min(Math.max(Math.floor(Number(limit)) || 10, 1), 30);
  const needle = String(query || "").trim().toLowerCase();
  const matches = (...fields) => !needle || fields.some((f) => String(f || "").toLowerCase().includes(needle));
  const list = attempts.filter((a) => matches(a.title, a.examId)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const wrong = mistakes.filter((m) => matches(m.title, m.category, m.q)).slice(0, 15);
  if (!list.length && !wrong.length) return needle ? `No quiz history matches "${query}".` : "No quiz attempts are recorded on this device yet.";

  const byQuiz = new Map();
  for (const a of list) {
    const key = a.examId || a.title;
    const row = byQuiz.get(key) || { title: a.title || a.examId, scores: [] };
    row.scores.push(Number(a.percentage) || 0); // newest first
    byQuiz.set(key, row);
  }
  const rows = [...byQuiz.values()].map((r) => ({
    title: r.title,
    attempts: r.scores.length,
    latest: r.scores[0],
    best: Math.max(...r.scores),
    average: Math.round(r.scores.reduce((s, n) => s + n, 0) / r.scores.length),
  }));
  const weak = rows.filter((r) => r.average < WEAK_BELOW).sort((a, b) => a.average - b.average).slice(0, 5);

  const out = [];
  if (list.length) {
    out.push("Recent attempts:", ...list.slice(0, max).map((a) => `- ${String(a.date).slice(0, 10)} "${a.title || a.examId}" ${a.score}/${a.total} (${a.percentage}%, ${a.mode || "exam"})`));
    out.push("Per quiz:", ...rows.slice(0, max).map((r) => `- "${r.title}": ${r.attempts} attempt(s), latest ${r.latest}%, best ${r.best}%, average ${r.average}%`));
    out.push(weak.length ? `Weakest quizzes (average below ${WEAK_BELOW}%): ${weak.map((r) => `"${r.title}" ${r.average}%`).join(", ")}` : `No quiz averages below ${WEAK_BELOW}%.`);
  }
  if (wrong.length) out.push("Recent mistakes:", ...wrong.map((m) => `- [${m.title || m.examId}] ${m.q}`));
  return out.join("\n");
}
