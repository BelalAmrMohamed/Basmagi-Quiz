// Guards the MCP prompts (supabase/functions/mcp/prompts.ts) against drifting from the things they name:
// tool arguments, tool names, limits and the sample-image list.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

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
