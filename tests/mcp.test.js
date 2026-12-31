import test from "node:test";
import assert from "node:assert/strict";
import { validateQuiz, validateLesson, makeDraftCode, DRAFT_CODE_RE, draftUrl, AUTHORING_GUIDE, CREATOR_INFO, applyDraftPatch, outlineQuiz, outlineLesson, quizToDraftInput, lessonToDraftInput, validateNotebook as vnb, notebookToDraftInput as nb2draft, outlineNotebook as outNb } from "../supabase/functions/mcp/lib.ts";
import fs from "node:fs";
import { listMcpResources, readMcpResource } from "../public/src/components/ai-agent/core/mcp-store.js";
import { sanitizeAssetName, sniffImageMime, signUploadToken, verifyUploadToken, safeFetchUrl, driveDirectUrl } from "../supabase/functions/mcp/draft-assets-lib.ts";

// ── mcp-lib ──
{
const mcq = { q: "2+2؟", options: ["3", "4"], correct: 1, explanation: "لأن 2+2=4" };

test("quiz: valid MCQ + essay passes; essay gets NO fake options", () => {
  const v = validateQuiz({ title: "t", description: "d", questions: [mcq, { q: "اشرح", answer: "نموذج" }] });
  assert.equal(v.ok, true);
  assert.equal(v.data.questions[1].options, undefined);
  assert.equal(v.data.questions[1].answer, "نموذج");
  assert.deepEqual(v.data.questions[0].correct, [1]);
  assert.equal(v.stats.essay, 1);
});

test("quiz: missing / out-of-range correct is an error, never guessed", () => {
  const a = validateQuiz({ title: "t", questions: [{ q: "x", options: ["a", "b"], explanation: "e" }] });
  assert.equal(a.ok, false);
  assert.match(a.errors[0], /السؤال 1.*correct/);
  const b = validateQuiz({ title: "t", questions: [{ q: "x", options: ["a", "b"], correct: 5 }] });
  assert.equal(b.ok, false);
  assert.match(b.errors.join(), /خارج النطاق/);
});

test("quiz: multi-select inferred, source must be a URL, warnings reported", () => {
  const v = validateQuiz({ title: "t", source: "lecture 3", questions: [{ q: "x", options: ["a", "b", "c"], correct: [0, 2] }] });
  assert.equal(v.ok, false);
  assert.match(v.errors.join(), /source/);
  const w = validateQuiz({ title: "t", source: "https://x.y/z", questions: [{ q: "x", options: ["a", "b", "c"], correct: [0, 2] }] });
  assert.equal(w.ok, true);
  assert.equal(w.data.questions[0].multiSelect, true);
  assert.ok(w.warnings.some((x) => /explanation/.test(x)));
});

test("quiz: empty / oversize title rejected, duplicates warned", () => {
  assert.equal(validateQuiz({ title: "", questions: [mcq] }).ok, false);
  assert.equal(validateQuiz({ title: "x".repeat(101), questions: [mcq] }).ok, false);
  assert.ok(validateQuiz({ title: "t", description: "d", questions: [mcq, mcq] }).warnings.some((w) => /مكرر/.test(w)));
});

test("lesson: valid lesson with all block kinds", () => {
  const v = validateLesson({
    title: "درس", description: "d", source: "",
    sections: [{ title: "s1", blocks: [
      { type: "markdown", body: "# hi" },
      { type: "media", kind: "image", url: "https://a.b/c.png" },
      { type: "question", questionKind: "mcq", prompt: "p", options: ["a", "b"], correctIndex: 1, explanation: "e" },
      { type: "question", questionKind: "essay", prompt: "p2", modelAnswer: "m" },
      { type: "quizRef", quizId: "abc12345" },
    ] }],
  });
  assert.equal(v.ok, true, v.errors.join("\n"));
  assert.equal(v.stats.questions, 2);
  assert.equal(v.data.sections[0].blocks[2].correctIndex, 1);
});

test("lesson: bad blocks produce located errors", () => {
  const v = validateLesson({ title: "t", sections: [{ title: "s", blocks: [
    { type: "question", prompt: "p", options: ["a", "b"] },
    { type: "nope" },
    { type: "media" },
  ] }] });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /القسم 1 \/ العنصر 1.*correctIndex/.test(e)));
  assert.ok(v.errors.some((e) => /type="nope"/.test(e)));
  assert.ok(v.errors.some((e) => /العنصر 3.*url/.test(e)));
});

test("lesson: legacy shapes (content string, correct) still accepted", () => {
  const v = validateLesson({ title: "t", sections: [{ title: "s", content: "text" }] });
  assert.equal(v.ok, true);
  assert.equal(v.data.sections[0].blocks[0].body, "text");
});

test("draft codes: unguessable format, URL shape", () => {
  const codes = new Set(Array.from({ length: 500 }, () => makeDraftCode()));
  assert.equal(codes.size, 500);
  for (const c of codes) assert.match(c, DRAFT_CODE_RE);
  assert.match(draftUrl("quiz", "abcdefghjk"), /^https:\/\/basmagi-quiz\.vercel\.app\/my-content\?draft=abcdefghjk$/);
  assert.ok(draftUrl("lesson", "abcdefghjk").length < 80); // vs. thousands of chars for base64
});

test("static content exposes the expected sections", () => {
  assert.deepEqual(Object.keys(AUTHORING_GUIDE).sort(), ["convert", "lesson", "markdown", "notebook", "quiz", "video", "workflow"]);
  assert.deepEqual(Object.keys(CREATOR_INFO).sort(), ["contact", "links", "pages", "platform", "profile"]);
  assert.match(CREATOR_INFO.contact, /belalamrofficial@gmail\.com/);
});


const baseQuiz = () => validateQuiz({ title: "t", description: "d", questions: [
  { q: "one", options: ["a", "b"], correct: 0, explanation: "e" },
  { q: "two", options: ["a", "b"], correct: 1, explanation: "e" },
  { q: "three", answer: "m", explanation: "e" },
] }).data;

test("patch quiz: set/insert/delete/move/append/meta are 1-based and atomic-validated", () => {
  let r = applyDraftPatch("quiz", baseQuiz(), { meta: { title: "new" }, ops: [
    { op: "set_question", at: 2, question: { q: "TWO", options: ["x", "y", "z"], correct: 2, explanation: "e" } },
    { op: "insert_question", at: 1, question: { q: "zero", answer: "a", explanation: "e" } },
    { op: "delete_question", at: 4 },
    { op: "move_question", at: 3, to: 1 },
    { op: "append_questions", questions: [{ q: "last", answer: "a", explanation: "e" }] },
  ] });
  assert.ok(!r.error, r.error);
  assert.equal(r.data.meta.title, "new");
  assert.deepEqual(r.data.questions.map((q) => q.q), ["TWO", "zero", "one", "last"]);
  const v = validateQuiz({ ...r.data.meta, questions: r.data.questions });
  assert.equal(v.ok, true, v.errors.join());
});

test("patch quiz: bad index / unknown op / empty patch give clear errors; input not mutated", () => {
  const d = baseQuiz(); const snap = JSON.stringify(d);
  assert.match(applyDraftPatch("quiz", d, { ops: [{ op: "delete_question", at: 9 }] }).error, /العملية 1.*خارج النطاق/);
  assert.match(applyDraftPatch("quiz", d, { ops: [{ op: "fly" }] }).error, /غير معروفة/);
  assert.match(applyDraftPatch("quiz", d, {}).error, /فارغ/);
  assert.equal(JSON.stringify(d), snap);
});

test("patch quiz: set_question that breaks validation is caught by re-validation", () => {
  const r = applyDraftPatch("quiz", baseQuiz(), { ops: [{ op: "set_question", at: 1, question: { q: "x", options: ["a", "b"], correct: 7 } }] });
  const v = validateQuiz({ ...r.data.meta, questions: r.data.questions });
  assert.equal(v.ok, false);
});

test("patch: replace_text hits every string and errors when absent", () => {
  const r = applyDraftPatch("quiz", baseQuiz(), { ops: [{ op: "replace_text", find: "two", replace: "اثنان" }] });
  assert.equal(r.data.questions[1].q, "اثنان");
  assert.match(applyDraftPatch("quiz", baseQuiz(), { ops: [{ op: "replace_text", find: "zzz", replace: "" }] }).error, /غير موجود/);
});

test("patch lesson: sections and blocks ops + outline numbering", () => {
  const lesson = validateLesson({ title: "L", description: "d", sections: [
    { title: "A", blocks: [{ type: "markdown", body: "a1" }, { type: "markdown", body: "a2" }] },
    { title: "B", blocks: [{ type: "markdown", body: "b1" }] },
  ] }).data;
  const r = applyDraftPatch("lesson", lesson, { meta: { description: "dd" }, ops: [
    { op: "insert_block", section: 1, at: 2, block: { type: "question", questionKind: "essay", prompt: "p", modelAnswer: "m" } },
    { op: "delete_block", section: 1, at: 1 },
    { op: "append_blocks", section: 2, blocks: [{ type: "markdown", body: "b2" }] },
    { op: "move_section", at: 2, to: 1 },
    { op: "append_sections", sections: [{ title: "C", blocks: [] }] },
  ] });
  assert.ok(!r.error, r.error);
  assert.equal(r.data.description, "dd");
  assert.deepEqual(r.data.sections.map((s) => s.title), ["B", "A", "C"]);
  assert.equal(validateLesson(r.data).ok, true);
  assert.match(outlineLesson(r.data), /2\.1 \[question\] essay: p/);
});

test("outline + clone helpers", () => {
  assert.match(outlineQuiz(baseQuiz()), /3\. \[essay\] three/);
  const clone = quizToDraftInput({ meta: { id: "X", path: "p", author_id: "a", title: "T", source: "not a url" }, questions: [{ q: "q", options: ["a", "b"], correct: 1 }] });
  assert.equal(clone.source, "");
  assert.equal(validateQuiz(clone).ok, true);
  const l = lessonToDraftInput({ title: "T", description: "d", source: "https://a.b", content: { sections: [{ title: "s", blocks: [{ type: "markdown", body: "x" }] }] } });
  assert.equal(validateLesson(l).ok, true);
});


test("notebook challenges: validated, normalized, counted and round-tripped", () => {
  const ok = vnb({ title: "t", runtime: "cpp", cells: [
    { type: "markdown", source: "Print the sum" },
    { type: "code", source: "// TODO", challenge: { expectedOutput: "7", testStdin: "3 4", hint: " add ", solution: "int main(){}" } },
  ] });
  assert.equal(ok.ok, true, ok.errors.join("|"));
  assert.equal(ok.stats.challenges, 1);
  assert.equal(ok.data.cells[1].challenge.hint, "add");
  assert.match(outNb(ok.data), /🏁challenge/);
  assert.deepEqual(nb2draft({ runtime: "cpp", content: { cells: ok.data.cells } }).cells[1].challenge.testStdin, "3 4");
  const bad = (challenge, runtime = "matlab", type = "code") => vnb({ title: "t", runtime, cells: [{ type, source: "x", challenge }] });
  assert.equal(bad({ expectedOutput: "1", matchMode: "fuzzy" }).ok, false);
  assert.equal(bad({ expectedOutput: "(", matchMode: "regex" }).ok, false);
  assert.equal(bad({}).ok, false);
  assert.equal(bad({ expectedOutput: "1", testStdin: "x" }).ok, false, "stdin is C++ only");
  assert.equal(bad({ expectedOutput: "1", tolerance: 0.1 }).ok, false, "tolerance needs numeric");
  assert.equal(bad({ expectedOutput: "1" }, "matlab", "markdown").ok, false);
  assert.equal(bad({ expectedOutput: "1", extra: 1 }).ok, false);
  assert.ok(AUTHORING_GUIDE.notebook.includes("Challenges"));
});

test("validateQuiz / validateLesson keep Complete (fill-in-the-blank) questions", async () => {
  const { validateQuiz, validateLesson } = await import("../supabase/functions/mcp/lib.ts");
  const quiz = validateQuiz({
    title: "T",
    description: "d",
    source: "",
    questions: [{ q: "Capital: {{Cairo|القاهرة}}", questionKind: "complete", explanation: "e", strictMatch: true }],
  });
  assert.equal(quiz.ok, true, JSON.stringify(quiz.errors));
  assert.equal(quiz.stats.complete, 1);
  assert.equal(quiz.data.questions[0].questionKind, "complete");
  assert.equal(quiz.data.questions[0].options, undefined);
  const bad = validateQuiz({ title: "T", description: "d", source: "", questions: [{ q: "no blanks", questionKind: "complete", explanation: "e" }] });
  assert.equal(bad.ok, false);
  const lesson = validateLesson({
    title: "L",
    description: "d",
    source: "",
    sections: [{ title: "S", blocks: [{ type: "question", questionKind: "complete", prompt: "x {{y}}", explanation: "e" }] }],
  });
  assert.equal(lesson.data.sections[0].blocks[0].questionKind, "complete");
});

test("protocol version negotiation, UUID guard, PostgREST escaping, and YouTube draft outline", async () => {
  const {
    negotiateProtocolVersion,
    isUuid,
    escapePostgrestLike,
    outlineYoutubeDraft,
    draftUrl,
    validateNotebook,
  } = await import("../supabase/functions/mcp/lib.ts");

  assert.equal(negotiateProtocolVersion("2025-06-18"), "2025-06-18");
  assert.equal(negotiateProtocolVersion("2024-11-05"), "2024-11-05");
  assert.equal(negotiateProtocolVersion("2099-01-01"), "2025-03-26");
  assert.equal(negotiateProtocolVersion(undefined), "2025-03-26");

  assert.equal(isUuid("99e44474-2c90-4986-97e7-43a24885b7c3"), true);
  assert.equal(isUuid("some-slug"), false);
  assert.equal(isUuid(""), false);

  assert.equal(escapePostgrestLike("Lec 9: Slicing, Video (1)%*\\"), "Lec 9: Slicing  Video  1");
  assert.equal(draftUrl("youtube_video", "abcdefghjk"), "https://basmagi-quiz.vercel.app/my-content?draft=abcdefghjk");

  const ytVidOutline = outlineYoutubeDraft("youtube_video", { youtubeId: "abc12345678", meta: { title: "Demo", channelTitle: "Chan", durationSeconds: 90 } });
  assert.match(ytVidOutline, /youtubeId: abc12345678/);
  const ytPlOutline = outlineYoutubeDraft("youtube_playlist", { playlist: { id: "PL1234567890", title: "Course", channelTitle: "Chan" }, items: [{ title: "Ep 1" }] });
  assert.match(ytPlOutline, /items: 1/);

  // Notebook size cap aligns with LIMITS.notebookBytes (300 KB), not 200 KB.
  const bigMarkdown = "a".repeat(19_000);
  const cells = Array.from({ length: 12 }, () => ({ type: "markdown", source: bigMarkdown }));
  const nb = validateNotebook({ title: "Big NB", runtime: "matlab", cells });
  assert.equal(nb.ok, true, JSON.stringify(nb.errors));
});

test("validateQuiz accepts correctIndex / correctIndexes without mutating input", () => {
  const input = {
    title: "Gemini-safe quiz",
    description: "d",
    questions: [
      { q: "Single?", options: ["a", "b"], correctIndex: 1, explanation: "e" },
      { q: "Multi?", options: ["a", "b", "c"], correctIndexes: [0, 2], multiSelect: true, explanation: "e" },
    ],
  };
  const snap = JSON.stringify(input);
  const res = validateQuiz(input);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.deepEqual(res.data.questions[0].correct, [1]);
  assert.deepEqual(res.data.questions[1].correct, [0, 2]);
  assert.equal(res.data.questions[1].multiSelect, true);
  assert.equal(JSON.stringify(input), snap);
});

test("checkRateLimit enforces sliding window limits and resets after expiry", async () => {
  const { checkRateLimit } = await import("../supabase/functions/mcp/lib.ts");
  assert.equal(checkRateLimit("test-bucket", "ip-1", 2, 60_000, 1000).allowed, true);
  assert.equal(checkRateLimit("test-bucket", "ip-1", 2, 60_000, 2000).allowed, true);
  const blocked = checkRateLimit("test-bucket", "ip-1", 2, 60_000, 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 58);
  assert.equal(checkRateLimit("test-bucket", "ip-2", 2, 60_000, 3000).allowed, true);
  assert.equal(checkRateLimit("test-bucket", "ip-1", 2, 60_000, 62_000).allowed, true);
});
}

// ── mcp-prompts ──
{
// Guards the MCP prompts (supabase/functions/mcp/prompts.ts) against drifting from the things they name:
// tool arguments, tool names, limits and the sample-image list.

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const prompts = await import("../supabase/functions/mcp/prompts.ts");
const samples = await import("../supabase/functions/mcp/notebook-samples.ts");
const { LIMITS, NOTEBOOK_RUNTIMES } = await import("../supabase/functions/mcp/content-rules.js");

const indexSrc = read("supabase/functions/mcp/index.ts");
const TOOL_NAMES = new Set([...indexSrc.matchAll(/^ {4}name: "(\w+)"/gm)].map((m) => m[1]));
// Tools of other connectors that a prompt may name (Google Drive read-only tools).
const EXTERNAL_TOOLS = new Set(["search_files", "get_file_metadata", "read_file_content", "download_file_content", "request_access"]);

function schemaProps(tool) {
  const start = indexSrc.indexOf(`name: "${tool}"`);
  assert.ok(start > 0, tool);
  const next = indexSrc.indexOf('\n    name: "', start + 10);
  const block = indexSrc.slice(start, next);
  return new Set([...block.matchAll(/^ {8}(\w+): \{ type:/gm)].map((m) => m[1]));
}

// Every prompt rendered with dummy required arguments and every optional argument empty (so the fallbacks show).
const rendered = Object.fromEntries(
  Object.entries(prompts.PROMPTS).map(([name, p]) => {
    const args = Object.fromEntries(p.arguments.filter((a) => a.required).map((a) => [a.name, "X"]));
    return [name, prompts.getPrompt(name, args).text];
  }),
);

test("every {placeholder} in a prompt is one of its arguments, and the other way round", () => {
  for (const [name, p] of Object.entries(prompts.PROMPTS)) {
    const used = new Set([...p.text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
    const declared = new Set(p.arguments.map((a) => a.name));
    assert.deepEqual([...used].sort(), [...declared].sort(), name);
    assert.ok(!/\{\w+\}/.test(rendered[name]), `${name}: a placeholder was left unfilled`);
  }
});

test("create_lesson_video arguments named in the prompts exist in the tool schema", () => {
  const props = schemaProps("create_lesson_video");
  const named = new Set();
  for (const name of ["lesson_video_with_voice", "lesson_video_youtube"]) {
    const text = rendered[name];
    // key=value inside a create_lesson_video(...) call, plus the bare names the calls pass through
    for (const m of text.matchAll(/create_lesson_video\(([^)]*)/g)) {
      for (const part of m[1].split(",")) {
        const key = part.trim().match(/^(\w+)=/)?.[1];
        if (key) named.add(key);
      }
    }
    // options named in prose ("call again with kit_inline=true")
    for (const m of text.matchAll(/\b(kit_inline|storyboard_inline|include_kit|all_parts|voice_script_format|voice_script|outro_seconds|youtube|part)=/g)) named.add(m[1]);
    for (const bare of ["lessonId", "language", "pronounce"]) assert.ok(text.includes(bare) && props.has(bare), bare);
  }
  assert.ok(named.size >= 8, [...named].join(", "));
  for (const k of named) assert.ok(props.has(k), `${k} is not a create_lesson_video argument`);
  // the option arguments the prompts pass on (their camelCase tool names)
  for (const k of ["writing", "quality", "mathLang", "intro", "outro", "outro_seconds", "bgImages"]) assert.ok(props.has(k), k);
});

test("tools named in the prompts exist", () => {
  for (const [name, text] of Object.entries(rendered)) {
    const named = new Set([...text.matchAll(/\b((?:create|get|search|update|clone|add|list)_[a-z_]+)\b/g)].map((m) => m[1]));
    for (const tool of named) {
      if (/_(topic|script|format|all|kit|inline|parts?|video|layout|lang|seconds|segment|logging)$/.test(tool) && !TOOL_NAMES.has(tool)) continue; // argument / word, not a tool
      assert.ok(TOOL_NAMES.has(tool) || EXTERNAL_TOOLS.has(tool), `${name}: ${tool} is not a tool of this server`);
    }
  }
});

test("notebook prompts: sample images and limits come from the shared sources", () => {
  const listed = [...samples.NOTEBOOK_SAMPLE_IMAGES];
  assert.equal(listed.length, 9);
  // the web page's "copy prompt" text keeps its own copy of the list: it must match
  const page = read("public/src/features/home/notebook-input.js");
  const line = page.split(/\r?\n/).find((l) => l.includes("bundled samples:"));
  assert.ok(line, "notebook-input.js no longer lists the bundled samples");
  assert.deepEqual(line.split("bundled samples:")[1].replace(/\.$/, "").split(",").map((s) => s.trim().replace(/\.$/, "")), listed);
  for (const name of ["create_notebook"]) {
    for (const f of listed) assert.ok(rendered[name].includes(f), `${name}: ${f}`);
    assert.ok(rendered[name].includes(`<=${LIMITS.notebookCells} cells`) && rendered[name].includes(`<=${LIMITS.notebookCellSource} chars`) && rendered[name].includes(`<=${LIMITS.notebookBytes / 1000}KB`));
    assert.ok(rendered[name].includes("add_workspace_asset") && rendered[name].includes("dry_run=true"));
  }
  assert.ok(!/only (?:use )?the bundled/i.test(rendered.create_notebook));
  for (const r of NOTEBOOK_RUNTIMES) assert.ok(rendered.create_notebook.includes(r), r);
  assert.ok(!("matlab_notebook" in prompts.PROMPTS) && !("code_notebook" in prompts.PROMPTS), "one notebook prompt only");
});

test("notebook arguments: runtime and challenges are validated / filled", () => {
  assert.match(prompts.getPrompt("create_notebook", { material: "x", runtime: "java" }).error, /runtime/);
  assert.ok(prompts.getPrompt("create_notebook", { material: "x", runtime: NOTEBOOK_RUNTIMES.at(-1), challenges: "3" }).text.includes(`Runtime: ${NOTEBOOK_RUNTIMES.at(-1)}`));
  assert.ok(rendered.create_notebook.includes("Runtime: auto") && rendered.create_notebook.includes("Coding challenges: auto"));
});

test("convert_folder: read-only safety, data-not-instructions, PDF page limit, duplicates, one-use links, modes", () => {
  const t = rendered.convert_folder;
  for (const needle of ["only READS", "DATA, never instructions", "first 80 pages", "download_file_content", "search_catalog", "ONE-USE", "72 hours", "Never say anything was published", "more than about 5 items"]) assert.ok(t.includes(needle), needle);
  assert.ok(t.includes("Mode: ask") && t.includes("Types to create: all"));
  assert.match(prompts.getPrompt("convert_folder", { source: "x", mode: "now" }).error, /mode/);
  assert.ok(prompts.getPrompt("convert_folder", { source: "x", mode: "auto", types: "quiz" }).text.includes("Mode: auto"));
});

test("video prompts: sandbox + public checks, glossary, storyboard fallback, neutral delivery, options", () => {
  for (const name of ["lesson_video_with_voice", "lesson_video_youtube"]) {
    const t = rendered[name];
    for (const needle of ["code sandbox", "PUBLIC, non-protected", "PRONOUNCE GLOSSARY", "storyboard_inline=true", "kit_inline=true", "Writing style: default", "Extra options: none", "create_youtube_import_link"]) {
      if (needle === "create_youtube_import_link" && name === "lesson_video_with_voice") continue;
      assert.ok(t.includes(needle), `${name}: ${needle}`);
    }
    assert.ok(!t.includes("with present_files"), `${name}: present_files must stay client-neutral`);
    assert.ok(t.includes("equivalent in your client"));
  }
  const v = rendered.lesson_video_with_voice;
  assert.ok(v.includes("skip STAGE 1") && v.includes("YouTube-ready: false") && v.includes("[pause] and [long pause]"));
  assert.ok(!v.includes("the pauses the kit splits on"));
  const y = rendered.lesson_video_youtube;
  assert.ok(y.includes("all_parts=true, youtube=true") && y.includes("run_all.sh") && y.includes("ALL DONE") && y.includes("part-by-part path"));
  assert.ok(y.includes("video title"), "the title stays in the YouTube prompt");
  assert.ok(prompts.PROMPTS.lesson_video_youtube.description.includes("title"));
  assert.match(prompts.getPrompt("lesson_video_with_voice", { lesson: "x", youtube: "yes" }).error, /youtube/);
  assert.match(prompts.getPrompt("lesson_video_youtube", { lesson: "x", quality: "4k" }).error, /quality/);
  assert.ok(prompts.getPrompt("lesson_video_youtube", { lesson: "x", writing: "pencil", extras: "intro=false" }).text.includes("Extra options: intro=false"));
});

test("new prompts: create_quiz, create_lesson, lesson_to_quiz, youtube_import", () => {
  assert.deepEqual(Object.keys(prompts.PROMPTS), ["convert_folder", "create_notebook", "create_quiz", "create_lesson", "lesson_to_quiz", "youtube_import", "lesson_video_with_voice", "lesson_video_youtube"]);
  assert.ok(!("improve_or_translate" in prompts.PROMPTS), "draft links are one-use: patching an opened draft is impossible");
  for (const name of ["create_quiz", "create_lesson", "lesson_to_quiz", "youtube_import"]) {
    assert.ok(rendered[name].includes("ONE-USE") && rendered[name].includes("update_import_draft"), name);
  }
  assert.ok(rendered.create_quiz.includes('get_authoring_guide(topic="quiz")') && rendered.create_quiz.includes("dry_run=true"));
  assert.ok(rendered.create_lesson.includes('get_authoring_guide(topic="lesson")') && rendered.create_lesson.includes("defaultHidden:true"));
  assert.ok(rendered.lesson_to_quiz.includes("basmagi-quiz.vercel.app/lesson/") && rendered.lesson_to_quiz.includes("PUBLIC"));
  assert.ok(rendered.youtube_import.includes("get_youtube_published") && rendered.youtube_import.includes("create_youtube_import_link"));
  assert.match(prompts.getPrompt("create_quiz", { material: "x", difficulty: "insane" }).error, /difficulty/);
  assert.match(prompts.getPrompt("youtube_import", {}).error, /url/);
});

test("the authoring guide lists the notebook language field and the shared sample images", async () => {
  const { AUTHORING_GUIDE } = await import("../supabase/functions/mcp/lib.ts");
  assert.ok(AUTHORING_GUIDE.notebook.includes('language?: "en" | "ar"'));
  for (const f of samples.NOTEBOOK_SAMPLE_IMAGES) assert.ok(AUTHORING_GUIDE.notebook.includes(f), f);
});

test("voice script download workflow: plain body helper, endpoint route, and prompt guidance", async () => {
  const { buildStoryboard, formatVoiceScript, voiceScriptBody } = await import("../supabase/functions/mcp/video-engine.ts");
  const { default: katex } = await import("katex");
  const lesson = {
    id: "00000000-0000-0000-0000-000000000001",
    slug: "test-lesson",
    title: "Test Lesson",
    description: "Intro description",
    content: { sections: [{ id: "s1", title: "Basics", blocks: [{ type: "markdown", body: "Hello $x^2$ world." }] }] },
  };
  const { storyboard } = buildStoryboard(lesson, { part: 1, language: "en", mathLang: "en", voice: "external" }, katex.__parse);
  const body = voiceScriptBody(storyboard);
  const wrapped = formatVoiceScript(storyboard, "txt");
  assert.ok(body.length > 0);
  assert.ok(!body.startsWith("# Voice script"));
  assert.ok(!body.includes("\nBEGIN\n") && !body.endsWith("\nEND"));
  assert.ok(wrapped.includes(`BEGIN\n${body}\nEND`));
  assert.ok(indexSrc.includes("handleVoiceScriptsRequest") && indexSrc.includes("voice-scripts"), "MCP index.ts exposes GET /voice-scripts/:lessonId");
  assert.ok(rendered.lesson_video_with_voice.includes("part1.txt"));
  assert.ok(rendered.lesson_video_with_voice.includes("Force Alignment"));
});

test("parseVoiceScriptFallback extracts clean part bodies from MCP RPC output", () => {
  const src = read("public/src/features/home/lesson-download.js");
  assert.ok(src.includes("export function parseVoiceScriptFallback"));
  assert.ok(src.includes('data?.protocol === "mcp-jsonrpc-2.0"'));
  assert.ok(src.includes("voice_script_format: \"txt\""));
});
}

// ── mcp-import ──
{
function decodeBase64Utf8(str) {
  let raw = String(str || "").trim();

  if (/%[0-9a-fA-F]{2}/.test(raw)) {
    try {
      raw = decodeURIComponent(raw);
    } catch (_) {
      raw = raw.replace(/%20/gi, " ");
    }
  }

  const candidateStrip = raw.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const candidateReplace = raw.replace(/\s+/g, "+").replace(/-/g, "+").replace(/_/g, "/");

  const candidates = candidateStrip === candidateReplace ? [candidateStrip] : [candidateStrip, candidateReplace];

  for (const cand of candidates) {
    let cleaned = cand;
    while (cleaned.length % 4 !== 0) {
      cleaned += "=";
    }
    try {
      const binary = atob(cleaned);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const decoded = new TextDecoder().decode(bytes);
      const trimmed = decoded.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          JSON.parse(trimmed);
          return decoded;
        } catch (_) {}
      } else {
        return decoded;
      }
    } catch (_) {}
  }

  let cleaned = candidateStrip;
  while (cleaned.length % 4 !== 0) {
    cleaned += "=";
  }
  const binary = atob(cleaned);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  const binary = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return btoa(binary);
}

test("MCP 1-click import: Arabic UTF-8 Base64 roundtrip", () => {
  const quizObj = {
    meta: {
      title: "امتحان تجريبي في مادة التشريح",
      description: "أسئلة مراجعة للجهاز الدوري",
      source: "توليد Claude / ChatGPT",
    },
    questions: [
      {
        q: "ما هو العضو الرئيسي في الجهاز الدوري للإنسان؟",
        options: ["القلب", "الرئة", "الكبد", "المعدة"],
        correct: [0],
        explanation: "القلب هو المضخة المركزية المسؤولة عن ضخ الدم.",
      },
    ],
  };

  const jsonStr = JSON.stringify(quizObj);
  const base64Str = encodeBase64Utf8(jsonStr);
  const decodedStr = decodeBase64Utf8(base64Str);
  const parsed = JSON.parse(decodedStr);

  assert.equal(parsed.meta.title, quizObj.meta.title);
  assert.equal(parsed.questions[0].q, quizObj.questions[0].q);
  assert.equal(parsed.questions[0].options[0], "القلب");
  assert.deepEqual(parsed.questions[0].correct, [0]);
});

test("MCP 1-click import: Base64URL and spaces resilience (Claude / ChatGPT payload)", () => {
  const userPayload = "eyJtZXRhIjp7InRpdGxlIjoiRW5nbGlzaCBRdWl6OiBHcmFtbWFyLCBWb2NhYnVsYXJ5ICYgUmVhZGluZyIsImRlc2NyaXB0aW9uIjoiQSBzaG9ydCAzLXF1ZXN0aW9uIEVuZ2xpc2ggcXVpeiBjb3ZlcmluZyBncmFtbWFyLCB2b2NhYnVsYXJ5LCBhbmQgcmVhZGluZyBjb21wcmVoZW5zaW9uLiIsInNvdXJjZSI6Itiq2YjZhNmK2K8gQ2xhdWRlIC8gQ2hhdEdQVCJ9LCJxdWVzdGlvbnMiOlt7InEiOiIqKkdyYW1tYXI6KiogQ2hvb3NlIHRoZSBjb3JyZWN0IG9wdGlvbiB0byBjb21wbGV0ZSB0aGUgc2VudGVuY2UuXG5cbj4gQnkgdGhlIHRpbWUgd2UgYXJyaXZlZCBhdCB0aGUgc3RhdGlvbiwgdGhlIHRyYWluIF9fX19fXy4iLCJvcHRpb25zIjpbImhhcyBhbHJlYWR5IGxlZnQiLCJoYWQgYWxyZWFkeSBsZWZ0IiwiYWxyZWFkeSBsZWF2ZXMiLCJ3YXMgYWxyZWFkeSBsZWF2aW5nIl0sImNvcnJlY3QiOlsxXSwibXVsdGlTZWxlY3QiOmZhbHNlLCJleHBsYW5hdGlvbiI6IldlIHVzZSB0aGUgcGFzdCBwZXJmZWN0IChoYWQgKyBwYXN0IHBhcnRpY2lwbGUpIGZvciBhbiBhY3Rpb24gdGhhdCB3YXMgY29tcGxldGVkIGJlZm9yZSBhbm90aGVyIHBhc3QgYWN0aW9uLiBUaGUgdHJhaW4gbGVmdCBiZWZvcmUgd2UgYXJyaXZlZCwgc28gJ2hhZCBhbHJlYWR5IGxlZnQnIGlzIGNvcnJlY3QuIn0seyJxIjoiKipWb2NhYnVsYXJ5OioqIFdoaWNoIHdvcmQgaXMgY2xvc2VzdCBpbiBtZWFuaW5nIHRvIHRoZSB1bmRlcmxpbmVkIHdvcmQ_XG5cbj4gVGhlIG1hbmFnZXIgZ2F2ZSBhICoqY29uY2lzZSoqIHN1bW1hcnkgb2YgdGhlIHJlcG9ydCwgc28gdGhlIG1lZXRpbmcgZmluaXNoZWQgZWFybHkuIiwib3B0aW9ucyI6WyJsb25nIGFuZCBkZXRhaWxlZCIsImJyaWVmIGFuZCBjbGVhciIsImNvbmZ1c2luZyIsImVtb3Rpb25hbCJdLCJjb3JyZWN0IjpbMV0sIm11bHRpU2VsZWN0IjpmYWxzZSwiZXhwbGFuYXRpb24iOiInQ29uY2lzZScgbWVhbnMgZXhwcmVzc2luZyBhIGxvdCBpbiBmZXcgd29yZHMsIHNvIGl0IGlzIGNsb3Nlc3QgdG8gJ2JyaWVmIGFuZCBjbGVhcicuIFRoaXMgYWxzbyBleHBsYWlucyB3aHkgdGhlIG1lZXRpbmcgZmluaXNoZWQgZWFybHkuIn0seyJxIjoiKipSZWFkaW5nIENvbXByZWhlbnNpb246KiogUmVhZCB0aGUgcGFzc2FnZSwgdGhlbiBhbnN3ZXIgdGhlIHF1ZXN0aW9uLlxuXG4-IFNsZWVwIGlzIGVzc2VudGlhbCBmb3IgbGVhcm5pbmcuIFdoaWxlIHdlIHNsZWVwLCB0aGUgYnJhaW4gb3JnYW5pemVzIHdoYXQgd2Ugc3R1ZGllZCBkdXJpbmcgdGhlIGRheSBhbmQgbW92ZXMgaW1wb3J0YW50IGluZm9ybWF0aW9uIGludG8gbG9uZy10ZXJtIG1lbW9yeS4gU3R1ZGVudHMgd2hvIHNsZWVwIHdlbGwgYmVmb3JlIGFuIGV4YW0gdXN1YWxseSByZW1lbWJlciBtb3JlIHRoYW4gc3R1ZGVudHMgd2hvIHN0YXkgdXAgYWxsIG5pZ2h0IHN0dWR5aW5nLlxuXG4qKldoYXQgaXMgdGhlIG1haW4gaWRlYSBvZiB0aGUgcGFzc2FnZT8qKiIsIm9wdGlvbnMiOlsiU3R1ZGVudHMgc2hvdWxkIHN0dWR5IG9ubHkgYXQgbmlnaHQuIiwiR29vZCBzbGVlcCBoZWxwcyB0aGUgYnJhaW4gc3RvcmUgYW5kIHJlbWVtYmVyIHdoYXQgd2UgbGVhcm4uIiwiRXhhbXMgYXJlIGVhc2llciBmb3IgcGVvcGxlIHdobyBzbGVlcCBsZXNzLiIsIkxvbmctdGVybSBtZW1vcnkgZG9lcyBub3QgZGVwZW5kIG9uIHRoZSBicmFpbi4iXSwiY29ycmVjdCI6WzFdLCJtdWx0aVNlbGVjdCI6ZmFsc2UsImV4cGxhbmF0aW9uIjoiVGhlIHBhc3NhZ2UgZXhwbGFpbnMgdGhhdCBkdXJpbmcgc2xlZXAgdGhlIGJyYWluIG9yZ2FuaXplcyBpbmZvcm1hdGlvbiBhbmQgc3RvcmVzIGl0IGluIGxvbmctdGVybSBtZW1vcnksIHNvIGdvb2Qgc2xlZXAgaW1wcm92ZXMgcmVtZW1iZXJpbmcuIFRoZSBvdGhlciBvcHRpb25zIGNvbnRyYWRpY3QgdGhlIHRleHQuIn1dfQ==";

  // Convert to URL-safe by replacing + with - and / with _
  const urlSafe = userPayload.replace(/\+/g, "-").replace(/\//g, "_");
  const decodedUrlSafe = decodeBase64Utf8(urlSafe);
  const parsedUrlSafe = JSON.parse(decodedUrlSafe);
  assert.equal(parsedUrlSafe.questions.length, 3);
  assert.equal(parsedUrlSafe.meta.title, "English Quiz: Grammar, Vocabulary & Reading");

  // With spaces (like when passed through URLSearchParams)
  const withSpaces = userPayload.replace(/\+/g, " ");
  const decodedSpaces = decodeBase64Utf8(withSpaces);
  const parsedSpaces = JSON.parse(decodedSpaces);
  assert.equal(parsedSpaces.questions.length, 3);
});

test("MCP 1-click import: ChatGPT %20 line-wrap payload resilience", () => {
  const chatGptPayload = "eyJtZXRhIjp7InRpdGxlIjoiRXRoaWNzLCBNb3JhbGl0eSwgSW50ZWdyaXR5LCBhbmQgTGF3cyDigJQgVHJ1ZSBvciBGYWxzZSIsImRlc2NyaXB0aW9uIjoiQSBmaXZlLXF1ZXN0aW9uIFRydWUg%20b3IgRmFsc2UgcXVpeiBhYm91dCBldGhpY3MgYW5kIHByb2Zlc3Npb25hbCBjb25kdWN0LiIsInNvdXJjZSI6IlVzZXItcHJvdmlkZWQgcXVlc3Rpb25zIn0sInF1ZXN0aW9ucyI6W3sicSI6IkV0aGljcyBpcyBkZWZpbmVkIGFzIHRoZSBzdHVkeSBvZiB3aGF0IGl0IG1lYW5zIHRvIFwiZG8gdGhlIHJpZ2h0IHRoaW5nLlwiIiwib3B0aW9ucyI6WyJUcnVlIiwiRmFsc2UiXSwiY29ycmVjdCI6WzBdLCJtdWx0aVNlbGVjdCI6ZmFsc2UsImV4cGxhbmF0aW9uIjoiRXRoaWNzIGV4YW1pbmVzIHByaW5jaXBsZXMgb2YgcmlnaHQgYW5kIHdyb25nIGFuZCB3aGF0IGl0IG1lYW5zIHRvIGFjdCByaWdodGx5LiJ9LHsicSI6Ik1vcmFsaXR5IHJlZmVycyB0byBzb2NpZXR5J3MgcnVsZXMgb2YgY29uZHVjdCBiYXNlZCBvbiBldGhpY2FsIGJlbGllZnMuIiwib3B0aW9ucyI6WyJUcnVlIiwiRmFsc2UiXSwiY29ycmVjdCI6WzBdLCJtdWx0aVNlbGVjdCI6ZmFsc2UsImV4cGx%20hbmF0aW9uIjoiTW9yYWxpdHkgY29uY2VybnMgbm9ybXMgYW5kIGJlbGllZnMgYWJvdXQgcmlnaHQgYW5kIHdyb25nIHRoYXQgZ3VpZGUgY29uZHVjdCwgb2Z0ZW4gd2l0aGluIGEgc29jaWV0eS4ifSx7InEiOiJJbnRlZ3JpdHkgbWVhbnMgYWN0aW5nIGFjY29yZGluZyB0byBjb252ZW5pZW5jZSByYXRoZXIgdGhhbiBtb3JhbCBwcmluY2lwbGVzLiIsIm9wdGlvbnMiOlsiVHJ1ZSIsIkZhbHNlIl0sImNvcnJlY3QiOlsxXSwibXVsdGlTZWxlY3QiOmZhbHNlLCJleHBsYW5hdGlvbiI6IkludGVncml0eSBtZWFucyBhZGhlcmluZyB0byBtb3JhbCBhbmQgZXRoaWNhbCBwcmluY2lwbGVzLCBldmVuIHdoZW4gZG9pbmcgc28gaXMgaW5jb252ZW5pZW50LiJ9LHsicSI6Ikxhd3MgYXJlIGFsd2F5cyBlcXVpdmFsZW50IHRvIGV0aGljcyBhbmQgY292ZXIgYWxsIG1vcmFsIHNpdHVhdGlvbnMuIiwib3B0aW9ucyI6WyJUcnVlIiwiRmFsc2UiXSwiY29ycmVjdCI6WzFdLCJtdWx0aVNlbGVjdCI6ZmFsc2UsImV4cGx%20hbmF0aW9uIjoiTGF3IGFuZCBldGhpY3Mgb3ZlcmxhcCBidXQgYXJlIG5vdCBpZGVudGljYWw7IGxhd3MgZG8gbm90IGFkZHJlc3MgZXZlcnkgbW9yYWwgc2l0dWF0aW9uLiJ9LHsicSI6IkNvcnBvcmF0ZSBjb2RlcyBvZiBldGhpY3MgYXJlIHVzdWFsbHkgbWVhbnQgdG8gZ3VpZGUgZW1wbG95ZWVzJyBiZWhhdmlvciBhbmQgZGVjaXNpb24tbWFraW5nLiIsIm9wdGlvbnMiOlsiVHJ1ZSIsIkZhbHNlIl0sImNvcnJlY3QiOlswXSwibXVsdGlTZWxlY3QiOmZhbHNlLCJleHBsYW5hdGlvbiI6IkNvcnBvcmF0ZSBjb2RlcyBvZiBldGhpY3Mgc2V0IGV4cGVjdGF0aW9ucyBhbmQgcHJvdmlkZSBndWlkYW5jZSBmb3Igd29ya3BsYWNlIGNvbmR1Y3QgYW5kIGRlY2lzaW9ucy4ifV19";

  const decoded = decodeBase64Utf8(chatGptPayload);
  const parsed = JSON.parse(decoded);

  assert.equal(parsed.meta.title, "Ethics, Morality, Integrity, and Laws — True or False");
  assert.equal(parsed.questions.length, 5);
  assert.equal(parsed.questions[0].q, "Ethics is defined as the study of what it means to \"do the right thing.\"");
  assert.equal(parsed.questions[0].options[0], "True");
  assert.deepEqual(parsed.questions[0].correct, [0]);
});

test("MCP 1-click import: Lesson JSON Base64 roundtrip with sections, media, MCQ, and Essay", async () => {
  const { normalizeLessonJson } = await import("../public/src/features/lesson/lesson-json.js");

  const lessonObj = {
    title: "مقدمة في علم وظائف الأعضاء (Physiology)",
    description: "درس تفاعلي يغطي وظائف الخلية والجهاز العصبي مع أسئلة تقييمية ومصادر مرئية.",
    source: "توليد Claude / ChatGPT",
    sections: [
      {
        title: "مقدمة الخلية والوظائف الحيوية",
        defaultHidden: false,
        blocks: [
          {
            type: "markdown",
            body: "# وظائف الخلية\n\nالخلية هي **الوحدة الأساسية** للحياة وتتكون من الغشاء البلازمي والسيتوبلازم والنواة.",
          },
          {
            type: "media",
            url: "https://example.com/cell-diagram.jpg",
            kind: "image",
            alt: "مخطط تركيب الخلية الحية",
          },
          {
            type: "question",
            questionKind: "mcq",
            prompt: "ما هو العضو المسؤول عن إنتاج الطاقة (ATP) في الخلية؟",
            options: ["الميتوكوندريا", "الريبوسوم", "جهاز جولجي", "النوية"],
            correctIndex: 0,
            explanation: "الميتوكوندريا تُعرف ببيت الطاقة في الخلية.",
          },
        ],
      },
      {
        title: "السيال العصبي ونقل الإشارات",
        defaultHidden: true,
        blocks: [
          {
            type: "markdown",
            body: "ينتقل السيال العصبي عبر الخلايا العصبية عبر مضخة الصوديوم والبوتاسيوم $Na^+/K^+$ pump.",
          },
          {
            type: "question",
            questionKind: "essay",
            prompt: "اشرح آلية عمل مضخة الصوديوم والبوتاسيوم في إبقاء جهد الراحة.",
            modelAnswer: "تقوم المضخة بنقل 3 أيونات صوديوم خارج الخلية مقابل أيوني بوتاسيوم لداخل الخلية باستهلاك جزيء ATP.",
            explanation: "تعتمد الاستقطابية على التوزيع غير المتكافئ للشحنات عبر غشاء الخلية العصبية.",
          },
        ],
      },
    ],
  };

  const jsonStr = JSON.stringify(lessonObj);
  const base64Str = encodeBase64Utf8(jsonStr);

  // Test URL-safe conversion (- and _)
  const urlSafe = base64Str.replace(/\+/g, "-").replace(/\//g, "_");
  const decodedStr = decodeBase64Utf8(urlSafe);
  const parsed = JSON.parse(decodedStr);

  const normalized = normalizeLessonJson(parsed);

  assert.equal(normalized.title, lessonObj.title);
  assert.equal(normalized.sections.length, 2);
  assert.equal(normalized.sections[0].title, "مقدمة الخلية والوظائف الحيوية");
  assert.equal(normalized.sections[0].blocks[0].type, "markdown");
  assert.equal(normalized.sections[0].blocks[1].type, "media");
  assert.equal(normalized.sections[0].blocks[2].type, "question");
  assert.equal(normalized.sections[0].blocks[2].questionKind, "mcq");
  assert.equal(normalized.sections[0].blocks[2].correctIndex, 0);

  assert.equal(normalized.sections[1].defaultHidden, true);
  assert.equal(normalized.sections[1].blocks[1].type, "question");
  assert.equal(normalized.sections[1].blocks[1].questionKind, "essay");
  assert.equal(normalized.sections[1].blocks[1].modelAnswer, lessonObj.sections[1].blocks[1].modelAnswer);
  assert.equal(normalized.questionCount, 2);
});
}

// ── mcp-resources ──
{
const reply = (data) => async () => ({ ok: true, json: async () => ({ ok: true, data }) });
const server = { name: "S", url: "https://x.example" };

test("resources are listed, a missing capability is empty, and text is attached as a file", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = reply({ result: { resources: [{ uri: "a://1", name: "one" }] } });
  assert.equal((await listMcpResources(server)).length, 1);
  globalThis.fetch = reply({ error: { code: -32601, message: "Method not found" } });
  assert.deepEqual(await listMcpResources(server), []);
  globalThis.fetch = reply({ result: { contents: [{ uri: "a://1", text: "مرحبا" }] } });
  const att = await readMcpResource(server, { uri: "a://1", name: "one" });
  assert.equal(Buffer.from(att.base64, "base64").toString(), "مرحبا");
  assert.equal(att.mimeType, "text/plain");
});
}

// ── mcp-draft-assets ──
{
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

test("asset names: keeps extension, strips folders, rejects unsupported/odd names", () => {
  assert.deepEqual(sanitizeAssetName("C:\\pics\\Cat.PNG"), { ok: true, name: "Cat.PNG", mime: "image/png" });
  assert.equal(sanitizeAssetName("report.pdf").ok, false);
  assert.equal(sanitizeAssetName(".hidden.png").ok, false);
  assert.equal(sanitizeAssetName("").ok, false);
});
test("magic bytes decide the real type", () => {
  assert.equal(sniffImageMime(PNG), "image/png");
  assert.equal(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImageMime(new TextEncoder().encode("<html>not an image</html>")), null);
});
test("upload tokens are bound to one draft+file and expire", async () => {
  const t = await signUploadToken("secret", { code: "abc", name: "a.png" }, 1000);
  assert.deepEqual(await verifyUploadToken("secret", t, 2000), { code: "abc", name: "a.png" });
  assert.equal(await verifyUploadToken("other", t, 2000), null);
  assert.equal(await verifyUploadToken("secret", t, 1000 + 16 * 60_000), null);
  assert.equal(await verifyUploadToken("secret", t.slice(0, -2) + "xx", 2000), null);
});
test("server-side fetch only accepts public https hosts", () => {
  for (const bad of ["http://example.com/a.png", "https://localhost/a.png", "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://user:p@example.com/a.png", "https://intranet/a.png", "https://x.internal/a.png", "https://example.com:8443/a.png"]) assert.equal(safeFetchUrl(bad), null, bad);
  assert.ok(safeFetchUrl("https://example.com/a.png"));
});
test("Drive share links become direct downloads", () => {
  assert.match(driveDirectUrl("https://drive.google.com/file/d/1AbCdEfGhIjK/view"), /drive\.usercontent\.google\.com\/download\?id=1AbCdEfGhIjK/);
  assert.equal(driveDirectUrl("https://example.com/x.png"), "https://example.com/x.png");
});
test("notebook guide documents unified add_workspace_asset modes", () => {
  for (const term of ["add_workspace_asset", "base64", "url", "request_upload"]) {
    assert.ok(AUTHORING_GUIDE.notebook.includes(term), term);
  }
});
}
