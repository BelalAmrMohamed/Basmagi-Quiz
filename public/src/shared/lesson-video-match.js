// Suggests which channel upload belongs to a lesson, by title (used by the "Add YouTube Video to lesson" dialog).
const norm = (s) => String(s || "")
  .toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
  .replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim();
const tokens = (s) => new Set(norm(s).split(" ").filter((t) => t.length > 1 || /\d/.test(t)));

/** Word-set similarity 0..1 (Jaccard, with a bonus when one title contains the other). */
export function titleSimilarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const t of A) if (B.has(t)) both += 1;
  const jaccard = both / (A.size + B.size - both);
  const sa = norm(a), sb = norm(b);
  return Math.max(jaccard, sa && sb && (sa.includes(sb) || sb.includes(sa)) ? 0.8 : 0);
}

/** The single clear best upload for the lesson title, or null when nothing matches well or two tie. */
export function suggestVideoForLesson(lessonTitle, videos, { min = 0.6, margin = 0.15 } = {}) {
  const scored = (videos || [])
    .map((v) => ({ v, score: titleSimilarity(lessonTitle, v.title) }))
    .sort((x, y) => y.score - x.score);
  if (!scored.length || scored[0].score < min) return null;
  if (scored[1] && scored[0].score - scored[1].score < margin) return null;
  return scored[0].v;
}
