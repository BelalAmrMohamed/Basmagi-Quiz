import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMemoryStorage } from "./helpers/fake-student-server.js";

globalThis.localStorage = createMemoryStorage();
globalThis.sessionStorage = createMemoryStorage();

const { getVisitorId, isOwnContent, recordQuizAttempt, recordLessonView, recordNotebookView } =
  await import("../public/src/features/home/info-details.js");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("getVisitorId is stable across calls and stored once", () => {
  const a = getVisitorId();
  assert.match(a, /^[0-9a-f-]{16,64}$/i);
  assert.equal(getVisitorId(), a);
  assert.equal(localStorage.getItem("bq_visitor_id"), a);
});

test("isOwnContent is false without an owner or an admin session", async () => {
  assert.equal(await isOwnContent(null), false);
  assert.equal(await isOwnContent("11111111-1111-1111-1111-111111111111"), false);
});

test("record functions ignore non-UUID ids", () => {
  assert.doesNotThrow(() => recordQuizAttempt("local", { runId: "1" }));
  assert.doesNotThrow(() => recordLessonView("local"));
  assert.doesNotThrow(() => recordNotebookView(null));
});

test("migration dedupes by visitor + scope and caps per IP", () => {
  const sql = read("supabase/migrations/20261205090000_engagement_dedupe.sql");
  assert.match(sql, /PRIMARY KEY \(kind, item_id, dedupe_key\)/);
  assert.match(sql, /DROP FUNCTION IF EXISTS public\.increment_quiz_attempt\(uuid\)/);
  assert.match(sql, /increment_quiz_attempt\(p_quiz_id uuid, p_visitor text DEFAULT NULL, p_run text DEFAULT NULL\)/);
  assert.match(sql, /v_cap constant int := 300/);
});

test("info modals use the neutral engagement class, never the attempts one", () => {
  for (const f of ["public/src/components/quiz-info-modal/quiz-info-html.js", "public/src/components/quiz-info-modal/quiz-info-modal.css"]) {
    const src = read(f);
    assert.ok(!src.includes("quiz-attempts-stat"), f);
    assert.ok(src.includes("info-engagement-stat"), f);
  }
});

test("quiz.js sends a run id and the owner id", () => {
  const src = read("public/src/features/quiz/quiz.js");
  assert.match(src, /quiz_start_time/);
  assert.match(src, /recordQuizAttempt\(quizDbId, \{ runId, ownerId: metaData\?\.author_id/);
});
