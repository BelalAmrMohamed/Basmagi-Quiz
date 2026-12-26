// PURE: a temporary quiz made of the questions answered wrongly or skipped.
const PREFIX = "practice-";
const TITLE = "تدريب على الأخطاء · ";

export function buildPracticeQuiz({ examId, title, questions }) {
  if (!questions?.length) return null;
  const base = String(title || "").replace(TITLE, "");
  const id = String(examId || "quiz");
  return { id: id.startsWith(PREFIX) ? id : PREFIX + id, title: TITLE + base, questions };
}
