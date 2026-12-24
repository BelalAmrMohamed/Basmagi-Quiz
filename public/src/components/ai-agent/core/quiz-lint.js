// =============================================================================
// public/src/components/ai-agent/core/quiz-lint.js
// Pure (DOM-free) deterministic quality linter for quizzes.
// Detects common authoring defects without needing an LLM:
//   - Duplicate question prompts
//   - Duplicate options within a question
//   - References to missing embedded media (diagrams/images/histograms/etc.)
//   - Severe option-length skew (correct answer much longer than distractors)
// =============================================================================

const MEDIA_REF_RE = /\b(?:diagram|figure|histogram|chart|graph|image|picture|photo|table\s+below|table\s+shown|shown\s+below|shown\s+above|shown\s+in\s+the\s+exam|as\s+shown)\b|(?:الرسم|الصورة|الشكل|المخطط|الهيستوجرام|المدرج\s+التكراري|الجدول\s+الموضح|كما\s+هو\s+موضح)/i;
const EMBEDDED_MEDIA_RE = /!\[[^\]]*\]\([^)]+\)|<img\b|<svg\b/i;

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N}\s$]+/gu, "")
    .trim();
}

function correctIndicesOf(question) {
  const c = question?.correct;
  if (Array.isArray(c)) return c.filter((i) => Number.isInteger(i) && i >= 0);
  if (Number.isInteger(c) && c >= 0) return [c];
  return [];
}

/**
 * Lints a quiz's question array and returns structured issues.
 * @param {Array<object>} questions
 * @returns {{ issues: Array<{ type: string, questions: number[], message: string }>, summary: string }}
 */
export function lintQuizQuestions(questions) {
  const list = Array.isArray(questions) ? questions : [];
  const issues = [];
  const seenPrompts = new Map();

  for (let i = 0; i < list.length; i++) {
    const q = list[i] || {};
    const num = i + 1;
    const prompt = String(q.q || q.question || q.prompt || "");
    const normPrompt = normalizeText(prompt);

    // 1. Duplicate question prompts
    if (normPrompt.length >= 12) {
      if (seenPrompts.has(normPrompt)) {
        const firstNum = seenPrompts.get(normPrompt);
        issues.push({
          type: "duplicate_question",
          questions: [firstNum, num],
          message: `Q${firstNum} and Q${num} are duplicate questions`,
        });
      } else {
        seenPrompts.set(normPrompt, num);
      }
    }

    // 2. Missing referenced media
    if (MEDIA_REF_RE.test(prompt) && !EMBEDDED_MEDIA_RE.test(prompt)) {
      issues.push({
        type: "missing_media",
        questions: [num],
        message: `Q${num} references media/visuals with no embedded image`,
      });
    }

    // 3. Duplicate options & 4. Severe option-length skew
    const options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? "")) : [];
    if (options.length >= 2) {
      const seenOpts = new Map();
      const dupes = new Set();
      for (let j = 0; j < options.length; j++) {
        const normOpt = normalizeText(options[j]);
        if (!normOpt) continue;
        if (seenOpts.has(normOpt)) {
          dupes.add(options[j].trim());
        } else {
          seenOpts.set(normOpt, j);
        }
      }
      if (dupes.size > 0) {
        issues.push({
          type: "duplicate_option",
          questions: [num],
          message: `Q${num} has duplicate option(s)`,
        });
      }

      // Option-length skew: only for MCQ with 3+ options and single/known correct answer(s)
      const correctIdxs = correctIndicesOf(q);
      if (options.length >= 3 && correctIdxs.length > 0 && correctIdxs.length < options.length) {
        const correctLengths = correctIdxs.map((idx) => (options[idx] || "").trim().length).filter((n) => n > 0);
        const distractorLengths = options
          .map((opt, idx) => (correctIdxs.includes(idx) ? null : opt.trim().length))
          .filter((n) => n !== null && n > 0);
        if (correctLengths.length && distractorLengths.length) {
          const maxCorrect = Math.max(...correctLengths);
          const avgDistractor = distractorLengths.reduce((a, b) => a + b, 0) / distractorLengths.length;
          if (maxCorrect >= 40 && avgDistractor > 0 && maxCorrect / avgDistractor >= 2.5) {
            const ratio = (maxCorrect / avgDistractor).toFixed(1);
            issues.push({
              type: "option_length_skew",
              questions: [num],
              message: `Q${num} correct option is ${ratio}x longer than distractors`,
            });
          }
        }
      }
    }
  }

  const summary = issues.length
    ? `Lint (${issues.length} issue${issues.length === 1 ? "" : "s"}): ${issues.map((it) => it.message).join("; ")}`
    : "";

  return { issues, summary };
}
