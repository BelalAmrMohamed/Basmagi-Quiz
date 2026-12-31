// =============================================================================
// api/_validateQuiz.js
// Validates and sanitizes quiz JSON payloads (new schema: meta + stats + questions).
// All validation is whitelist-based (unknown keys are REJECTED, not stripped).
// =============================================================================

import { checkQuiz, formatIssueList } from "../scripts/lib/content-rules.js";

const MAX_SIZE_BYTES = 1_000_000; // 1 MB per quiz, below the serverless request-body limit

const ALLOWED_TOP_KEYS = new Set(["meta", "stats", "questions"]);

const ALLOWED_META_KEYS = new Set([
  "id",
  "title",
  "description",
  "source",
  "path",
  "createdAt",
  "author_id",
  "password",
  "view",
  "mode",
]);

const ALLOWED_STATS_KEYS = new Set(["questionCount", "questionTypes"]);

const ALLOWED_QUESTION_KEYS = new Set([
  "q",
  "image",
  "audio",
  "video",
  "options",
  "correct",
  // Explicit checkbox/radio behavior for newer multi-answer questions.
  // Older quiz payloads omit this field and retain their existing behavior.
  "multiSelect",
  "explanation",
  "answer",
  // "complete" = fill-in-the-blank (blanks are written inline as {{answer|alt}} in `q`).
  "questionKind",
  "strictMatch",
  "aiGrading",
]);

// Base32-style 8-character ID: uppercase A-Z plus digits 2-7
const ID_REGEX = /^[A-Z2-7]{8}$/;

// Basic URL validation
const URL_REGEX = /^https?:\/\/.{3,}/;

// Allow international names and punctuation while reserving backslashes for path safety checks.
const SAFE_PATH_REGEX = /^[\p{L}\p{M}\p{N}\p{Z}\p{P}\p{S}]+$/u;

// ─── Question type inference ──────────────────────────────────────────────────
/**
 * Infer the type of a single question.
 * @param {object} q
 * @returns {"MCQ"|"True/False"|"Essay"|"Complete"}
 */
export function inferQuestionType(q) {
  if (q.questionKind === "complete") return "Complete";
  if (!Array.isArray(q.options) || q.options.length === 0) return "Essay";
  if (q.options.length === 2) return "True/False";
  return "MCQ";
}

/**
 * Compute { questionCount, questionTypes } from a questions array.
 * @param {Array} questions
 * @returns {{ questionCount: number, questionTypes: string[] }}
 */
export function computeStats(questions) {
  const types = new Set();
  for (const q of questions) {
    types.add(inferQuestionType(q));
  }
  return {
    questionCount: questions.length,
    questionTypes: Array.from(types).sort(),
  };
}

// ─── Main payload validator ───────────────────────────────────────────────────
/**
 * Validates and sanitizes a quiz JSON payload (new schema).
 * Returns a clean copy with recomputed stats. Throws a typed Error on violation.
 *
 * @param {unknown} raw - The raw parsed body from the request
 * @returns {object} sanitized quiz object
 */
export function validateQuizPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("INVALID_PAYLOAD: must be a JSON object");
  }

  // 1. Size check
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > MAX_SIZE_BYTES) {
    throw new Error("حجم بيانات الامتحان كبير جدًا (الحد الأقصى 1 ميجابايت).");
  }

  // 2. Re-parse to kill prototype pollution & non-serializable values
  const quiz = JSON.parse(serialized);

  // 3. Top-level key whitelist
  for (const key of Object.keys(quiz)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      throw new Error(`INVALID_KEY: "${key}" is not permitted at top level`);
    }
  }

  // ── 4. Validate meta ────────────────────────────────────────────────────────
  const meta = quiz.meta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    throw new Error("MISSING_FIELD: meta object is required");
  }
  for (const key of Object.keys(meta)) {
    if (!ALLOWED_META_KEYS.has(key)) {
      throw new Error(`INVALID_META_KEY: "${key}" is not permitted in meta`);
    }
  }

  // meta.id — required, must match ID format
  if (typeof meta.id !== "string" || !ID_REGEX.test(meta.id)) {
    throw new Error(
      "INVALID_META: id must be an 8-character uppercase base32 string (A-Z, 2-7)",
    );
  }

  // meta.title / description / source CONTENT rules (limits, required, URL) are
  // checked together with the questions by the shared rules below — only the
  // types are checked here.
  if (typeof meta.title !== "string") {
    throw new Error("title مطلوب: يجب أن يكون نصاً.");
  }
  if (meta.description !== undefined && typeof meta.description !== "string") {
    throw new Error("INVALID_META_FIELD: description must be a string");
  }
  if (meta.source !== undefined && typeof meta.source !== "string") {
    throw new Error("INVALID_META_FIELD: source must be a string");
  }

  // meta.author_id — optional string
  if (meta.author_id !== undefined) {
    if (typeof meta.author_id !== "string") {
      throw new Error("INVALID_META_FIELD: author_id must be a string");
    }
  }

  // Phase 2 new fields validation
  if (meta.password !== undefined && typeof meta.password !== "string") {
    throw new Error("INVALID_META_FIELD: password must be a string");
  }
  if (meta.view !== undefined && typeof meta.view !== "string") {
    throw new Error("INVALID_META_FIELD: view must be a string");
  }
  if (meta.mode !== undefined && typeof meta.mode !== "string") {
    throw new Error("INVALID_META_FIELD: mode must be a string");
  }

  // ── 5. Validate questions ───────────────────────────────────────────────────
  if (!Array.isArray(quiz.questions) || quiz.questions.length === 0) {
    throw new Error("MISSING_FIELD: questions array must not be empty");
  }
  if (quiz.questions.length > 500) {
    throw new Error("INVALID_FIELD: too many questions (max 500)");
  }

  quiz.questions.forEach((q, i) => {
    if (!q || typeof q !== "object" || Array.isArray(q)) {
      throw new Error(`INVALID_QUESTION[${i}]: must be an object`);
    }
    for (const key of Object.keys(q)) {
      if (!ALLOWED_QUESTION_KEYS.has(key)) {
        throw new Error(`INVALID_QUESTION[${i}]: unknown key "${key}"`);
      }
    }
    if (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean") {
      throw new Error(`INVALID_QUESTION[${i}]: multiSelect must be a boolean`);
    }
    if (q.aiGrading !== undefined && typeof q.aiGrading !== "boolean") {
      throw new Error(`INVALID_QUESTION[${i}]: aiGrading must be a boolean`);
    }
    if (q.strictMatch !== undefined && typeof q.strictMatch !== "boolean") {
      throw new Error(`INVALID_QUESTION[${i}]: strictMatch must be a boolean`);
    }
  });

  // Content rules — the SAME checks the editor page and the MCP server run
  // (scripts/lib/content-rules.js is a synced copy of public/src/shared/content-rules.js).
  // Every problem is reported at once, not just the first one.
  const content = checkQuiz({
    title: meta.title,
    description: meta.description,
    source: meta.source,
    questions: quiz.questions,
  });
  if (content.errors.length) {
    throw new Error(`الامتحان يحتوي على ${content.errors.length} مشكلة:\n${formatIssueList(content.errors)}`);
  }

  // ── 6. Validate stats — recompute and compare ───────────────────────────────
  const computedStats = computeStats(quiz.questions);

  if (!quiz.stats || typeof quiz.stats !== "object") {
    throw new Error("MISSING_FIELD: stats object is required");
  }
  for (const key of Object.keys(quiz.stats)) {
    if (!ALLOWED_STATS_KEYS.has(key)) {
      throw new Error(`INVALID_STATS_KEY: "${key}" is not permitted in stats`);
    }
  }

  if (quiz.stats.questionCount !== computedStats.questionCount) {
    throw new Error(
      `STATS_MISMATCH: questionCount ${quiz.stats.questionCount} ≠ actual ${computedStats.questionCount}`,
    );
  }

  const clientTypes = Array.isArray(quiz.stats.questionTypes)
    ? [...quiz.stats.questionTypes].sort().join(",")
    : "";
  if (clientTypes !== computedStats.questionTypes.join(",")) {
    throw new Error(
      `STATS_MISMATCH: questionTypes [${clientTypes}] ≠ actual [${computedStats.questionTypes.join(",")}]`,
    );
  }

  // ── 7. Sanitize ─────────────────────────────────────────────────────────────
  quiz.meta.title = meta.title.trim();

  return quiz;
}

// ─── Path validator ───────────────────────────────────────────────────────────
export function validatePath(fields) {
  const parts = Object.values(fields).filter(v => typeof v === 'string' && v.trim());
  for (const part of parts) {
    if (!SAFE_PATH_REGEX.test(part) || part.includes("\\")) {
      throw new Error(`INVALID_PATH: "${part}" contains disallowed characters`);
    }
    if (part.includes("..") || part.includes("//")) {
      throw new Error("INVALID_PATH: traversal pattern detected");
    }
    if (part.trim().length > 100) {
      throw new Error("INVALID_PATH: segment too long (max 100 chars)");
    }
  }
}
