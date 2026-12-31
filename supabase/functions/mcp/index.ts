// =============================================================================
// supabase/functions/mcp/index.ts
// Model Context Protocol (MCP) Server for Basmagi Quiz (منصة إمتحانات بصمجي)
// Connects Claude.ai and ChatGPT.com to Basmagi Quiz tools, prompts, and catalog.
//
// Version 3.9.0: MCP prompts moved to prompts.ts — only convert_folder, matlab_notebook and the new lesson_video_with_voice are exposed, each with real arguments
// Version 3.14.0: MCP prompts — matlab_notebook replaced by create_notebook (any runtime; runtime auto/…, challenges), create_quiz, create_lesson, lesson_to_quiz, youtube_import; convert_folder is read-only and treats file text as data; video prompts check sandbox / public lesson first, build a pronounce glossary, offer storyboard_inline, deliver files client-neutrally, take writing/quality/math_lang/extras, and lesson_video_youtube uses all_parts on the offline voice
// Version 3.13.0: create_lesson_video — a 3-2-1 countdown ring is drawn in the silence before each answer reveal (countdownPlan in sync.mjs, draw_countdown in compose.py); video length and audio are unchanged. Kit changed: push, then deploy.
// Version 3.12.0: create_lesson_video — a code block with blank lines no longer crashes the renderer (units without a box are skipped), the default `writing` is now "highlight", description.txt is shorter (title, lesson link, creator link, chapter list), title.txt is gone, the thumbnail is redesigned (full title, bracketed part as a sub-title, never cut).
// Version 3.11.1: new MCP prompt lesson_video_youtube (YouTube-ready lesson video: intro/outro, thumbnail, title, chapters, captions, description)
// Version 3.11.0: create_lesson_video — optional YouTube-ready mode: `youtube=true` (or `intro` / `outro` / `outro_seconds`) adds a branded intro + outro, thumbnail.png, chapters, description.txt, title.txt and lesson_full.srt captions (new kit files brand.mjs, youtube.mjs; creator credit "@handle" from admin_users, question count from lesson_public); concat.sh joins [intro] + parts + [outro]; run.sh keeps storyboard_<i>.json / timeline_<i>.json; external.py checks words.json / .srt before matching (VIDEO_STORYBOARD_REMOTE=1 recommended).
// Version 3.10.0: create_lesson_video — external whole-part audio is played untouched (silence only before answer reveals), Eleven v4 scripts ([pause] tags, no <break>), writing direction aware pen, per-page board styles, bullet fix, faster writing, storyboard delivered by a hash-checked download (VIDEO_STORYBOARD_REMOTE=1) instead of retyped by Claude.
// Version 3.8.1: create_lesson_video — `all_parts=true` (without voice_script) returns ONE install block with every part's storyboard and renders the whole lesson with `run_all.sh N` (resumable, one shared time budget, joins into lesson_full.mp4); the sandbox TTS uses one thread per process (+ a worker pool on 2+ cores), run.sh budget 265 s
// Version 3.8.0: create_lesson_video — short install block (the kit is downloaded from VIDEO_KIT_BASE and hash-checked; `kit_inline=true` writes it inline), narrated code blocks (comments / loops / calls instead of "as shown in the code example"), `pronounce` glossary (+ built-in MATLAB identifiers), fewer page flips (board text size chosen per scene), `concat.sh` for the whole lesson, run.sh copies the mp4 to the outputs folder and writes a contact sheet
// Version 3.7.0: voice script cleanup — brackets are pauses (English comma, nothing read aloud), numbers in a row are comma-separated (matrix cells), codes spelled "A, C, S, three five two", a heading equal to its section title is not repeated, continuation scenes are s2b (not s2-2), answers are spoken without the "Correct answer:" label, no stray spaces before punctuation; new voice_script options all_parts and voice_script_format="txt"
// Version 3.6.0: create_lesson_video — optional external (professional) voice-over: `voice_script` returns numbered segments, `voice="external"` renders from the user's own audio (one file per segment or one per part) with optional words.json / SRT timings; free offline voice stays the default
// Version 3.5.3: create_lesson_video — smoother 30 fps video (board layers composed per frame), pen/highlight follows the voice (spoken-letter sync), `writing` option, eraser sweeps the whole frame
// Version 3.5.2: create_lesson_video — every lesson question kind is read and shown (fill-in-the-blank, single and multiple answer MCQ, true/false, essay); math ">" kept on the board
// Version 3.5.1: create_lesson_video — English lessons render left-to-right (board.mjs gets the lesson language), "ACS352" / "rgb2gray" are spelled, length estimate and part size depend on the language (en: 0.46 s per word, 700 words per part)
// Version 3.5.0: create_lesson_video — resumable render (run.sh stops after ~4 min with CONTINUE and is run again), AI-voice remote mode
//   (voice="provider[:voice]" + server secret VIDEO_AUDIO_BASE, audio looked up by sha256, offline fallback), slash/punctuation narration fixes.
// Version 3.4.0: create_lesson_video — turns a public lesson into an explainer-video storyboard plus a render kit
//   (Chromium + KaTeX board renderer, offline Arabic/English voice-over). Claude only runs the kit. Plan: docs/plans/lesson-video-export-plan.md
//
// Version 3.2.0: folder/file conversion support — get_authoring_guide(topic='convert') (how to
//   classify files into quiz / lesson / MATLAB notebook, when to confirm with the user, how to report),
//   `instructions` returned on initialize, and the convert_folder prompt.
//
// Version 3.1.0: get_import_draft, update_import_draft (atomic patch ops), clone_to_draft,
//   dry_run on create tools, format 'outline' on get_quiz / get_lesson_content.
//
// Version 3.0.0:
//   - create_*_import_link now stores a short-lived draft (table import_drafts) and returns a
//     SHORT link (/my-content?draft=<code>) instead of a huge base64 URL. Falls back to base64
//     only if the database write fails. No sign-in involved.
//   - Strict validation with ERRORS (nothing saved) and WARNINGS (saved), never silent guessing.
//   - Fixed: essay questions no longer get fake "نعم/لا" options; search_catalog searches ALL quizzes.
//   - New: get_authoring_guide; get_creator_info(section) rebuilt from the /about page;
//     tool annotations (readOnly / destructive hints).
//   - GET /draft/<code> → JSON, used by /my-content to import the item when the link is opened (DELETE removes it afterwards).
//
// Version 2.2.0:
//   - Full content retrieval for courses & folders (with recursive traversal)
//   - Format toggle (text summary vs raw JSON) on quizzes, lessons, and course/folder content
//   - New tools: list_courses, list_colleges, get_course_contents, get_folder_contents,
//     list_folder_tree, get_quiz, get_quiz_by_url, get_lesson, get_lesson_content,
//     list_recent_content, get_platform_stats, search_catalog, get_prompts,
//     create_quiz_import_link, create_lesson_import_link, get_creator_info,
//     get_notebook, get_notebook_content, create_notebook_import_link (notebooks are NEVER
//     published or mutated by MCP — only a short-lived draft link is created)
// =============================================================================

import { createClient } from "npm:@supabase/supabase-js@2";
import katex from "npm:katex@0.16.9";
import {
  AUTHORING_GUIDE, CREATOR_INFO, DRAFT_CODE_RE, DRAFT_TTL_HOURS, SITE,
  draftUrl, makeDraftCode, validateLesson, validateQuiz, validateNotebook,
  applyDraftPatch, lessonToDraftInput, outlineLesson, outlineQuiz, quizToDraftInput,
  notebookToDraftInput, outlineNotebook,
  checkRateLimit, escapePostgrestLike, isUuid, negotiateProtocolVersion, outlineYoutubeDraft,
  SUPPORTED_MCP_VERSIONS, type DraftKind,
} from "./lib.ts";
import {
  DRAFT_ASSET_BUCKET, DRAFT_ASSET_MAX_BYTES, DRAFT_REASONS, UPLOAD_TOKEN_TTL_MIN,
  sanitizeAssetName, sniffImageMime, signUploadToken, verifyUploadToken, safeFetchUrl, driveDirectUrl,
} from "./draft-assets-lib.ts";

import { allPartsBlocker, buildAllStoryboards, buildStoryboard, cleanBgImages, cleanHandle, cleanPronounce, cleanYoutube, formatAllPartsResult, formatVideoResult, formatVoiceScript, voiceScriptBody, voiceSegments } from "./video-engine.ts";
import { KIT_FILES, KIT_HASHES, KIT_VERSION } from "./video-kit.ts";
import { formatPromptsText, getPrompt, listPrompts } from "./prompts.ts";
import { parseYoutubeInput, YOUTUBE_LIMITS, isValidVideoId, parseIsoDuration } from "./youtube-rules.js";
import { formatPublishedDetail, formatPublishedList, pickThumbnail, playlistImportPayload, videoImportPayload } from "./youtube-mcp-model.js";

const AI_GRADING_GUIDE =
  "Optional boolean (default false), valid only on essay questions. Set aiGrading: true only when deterministic gradeEssay() grading will perform poorly. gradeEssay() compares stripped plain text/basic normalized math using token overlap (F1 score mapped to 0-5, capped at 2 if numbers mismatch or negation differs): it has no semantic understanding and cannot evaluate paraphrasing, proofs, multi-step derivations, diagrams, code reasoning or handwritten photo answers. Use aiGrading: true for open-ended explanations, reasoning/analysis, math proofs, Arabic essays with synonyms, or questions students are likely to answer via handwritten photo. Leave it unset for short factual/keyword-recall essays where gradeEssay() is accurate and instant.";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  Deno.env.get("SUPABASE_ANON_KEY") ||
  "";

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

const SERVER_VERSION = "3.12.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, X-Requested-With, mcp-session-id, mcp-protocol-version",
  "Access-Control-Expose-Headers": "Content-Type, Mcp-Session-Id",
};

// ── MCP Tools Registry ──────────────────────────────────────────────────────

const TOOLS = [
  {
    name: "search_catalog",
    annotations: { title: "Search Basmagi catalog", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Search public educational content on Basmagi Platform: courses, folders, quizzes, lessons, and notebooks by keyword with optional scope and pagination.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword or topic to search for" },
        scope: { type: "string", enum: ["all", "quizzes", "lessons", "notebooks", "courses", "folders"], description: "Optional scope filter. Defaults to 'all'." },
        limit: { type: "integer", description: "Max results per scope (1-25). Defaults to 10." },
        offset: { type: "integer", description: "Zero-based result offset for pagination. Defaults to 0." },
      },
      required: ["query"],
    },
  },
  {
    name: "list_courses",
    annotations: { title: "List courses", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "List courses on Basmagi Platform with optional filters (education track, college, year, term). Use this to discover available subjects and get their IDs.",
    inputSchema: {
      type: "object",
      properties: {
        education_type: { type: "string", enum: ["University", "Primary", "Middle", "High", "Featured"], description: "Filter by education stage." },
        college: { type: "string", description: "Filter by college or faculty name (case-insensitive substring)." },
        year: { type: "integer", description: "Filter by academic year number." },
        term: { type: "integer", description: "Filter by semester/term number." },
        limit: { type: "integer", description: "Max courses to return (1-100). Defaults to 50." },
      },
      required: [],
    },
  },
  {
    name: "list_colleges",
    annotations: { title: "List colleges", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "List all active colleges and institutions registered on Basmagi Platform, with metadata on years and terms.",
    inputSchema: {
      type: "object",
      properties: {
        education_type: { type: "string", enum: ["University", "Primary", "Middle", "High"], description: "Filter by education stage. Defaults to all." },
      },
      required: [],
    },
  },
  {
    name: "get_course_contents",
    annotations: { title: "Get course contents", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Retrieve all content inside a specific course. Supports 'recursive: true' to gather ALL quizzes and lessons across all nested subfolders in one single call, or direct items when false.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "The UUID of the course to inspect." },
        recursive: { type: "boolean", description: "If true, traverses all subfolders recursively to collect all quizzes and lessons across the entire course. Defaults to false." },
        include_quizzes: { type: "boolean", description: "Include quizzes. Defaults to true." },
        include_lessons: { type: "boolean", description: "Include lessons. Defaults to true." },
        format: { type: "string", enum: ["summary", "json"], description: "Output format: 'summary' for readable Markdown inventory, or 'json' for raw structured data. Defaults to 'summary'." },
      },
      required: ["courseId"],
    },
  },
  {
    name: "get_folder_contents",
    annotations: { title: "Get folder contents", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Retrieve all content inside a specific folder: sub-folders, quizzes, and lessons. Supports 'recursive: true' to gather everything inside all descendant subfolders.",
    inputSchema: {
      type: "object",
      properties: {
        folderId: { type: "string", description: "The UUID of the folder to inspect." },
        recursive: { type: "boolean", description: "If true, traverses all nested subfolders recursively. Defaults to false." },
        include_quizzes: { type: "boolean", description: "Include quizzes. Defaults to true." },
        include_lessons: { type: "boolean", description: "Include lessons. Defaults to true." },
        format: { type: "string", enum: ["summary", "json"], description: "Output format: 'summary' for readable Markdown inventory, or 'json' for raw structured data. Defaults to 'summary'." },
      },
      required: ["folderId"],
    },
  },
  {
    name: "list_folder_tree",
    annotations: { title: "List course folder tree", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Get the complete hierarchical folder tree of a course in a single visual ASCII call, with counts of quizzes and lessons in each folder.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "The UUID of the course whose folder hierarchy to retrieve." },
      },
      required: ["courseId"],
    },
  },
  {
    name: "get_quiz",
    annotations: { title: "Get public quiz", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Fetch a public quiz by short ID, UUID, or full Basmagi quiz URL. Returns formatted questions, raw JSON, or a compact outline.",
    inputSchema: {
      type: "object",
      properties: {
        quizId: { type: "string", description: "Short ID (e.g. 'a1b2c3d4'), UUID, or full Basmagi quiz URL." },
        format: { type: "string", enum: ["text", "json", "outline"], description: "'text' (default) readable questions & answers · 'json' exact quiz JSON · 'outline' compact numbered list + folder path — cheapest way to inspect a quiz." },
      },
      required: ["quizId"],
    },
  },
  {
    name: "create_lesson_video",
    annotations: { title: "Create lesson explainer video", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Turn a PUBLIC, non-protected lesson into an explainer video (teacher writing on a board, voice-over, KaTeX math shown and spoken, Arabic/English voices). Returns a storyboard + a render kit that you run in your sandbox with bash; follow the output exactly (never conclude something cannot be installed). Long lessons are split into parts of ~5 min: loop over `part` until the last one; pass include_kit=false after the first call in a conversation.",
    inputSchema: {
      type: "object",
      properties: {
        lessonId: { type: "string", description: "UUID or slug of the lesson." },
        part: { type: "integer", minimum: 1, description: "Part number (default 1)." },
        lessonType: { type: "string", enum: ["auto", "math", "english", "arabic", "general"], description: "Default auto." },
        language: { type: "string", enum: ["auto", "ar", "en"], description: "Narration language; default auto." },
        mathLang: { type: "string", enum: ["en", "ar"], description: "Language used to speak math; default en (the English voice reads math best)." },
        includeHidden: { type: "boolean", description: "Include sections that are hidden by default (default true)." },
        quality: { type: "string", enum: ["480p30", "720p30", "720p24"], description: "Default 720p30." },
        backend: { type: "string", enum: ["auto", "chromium", "manim"], description: "Default auto = chromium." },
        writing: { type: "string", enum: ["pencil", "highlight"], description: "How the board shows the words: 'pencil' = a pen writes each word as it is spoken, 'highlight' = the text is visible and the spoken word is highlighted. Default: 'highlight'." },
        voice: { type: "string", description: "Voice id: 'offline' (default, free), 'external' (the user brings their own voice-over audio, optionally with words.json / .srt timings; see voice_script) or 'provider[:voice]' for the AI voice when the server has an audio library configured; anything unavailable falls back to offline with a warning." },
        voice_script: { type: "boolean", description: "Return only the VOICE SCRIPT of this part (numbered segments with the exact spoken text, plus how to bring the audio back) instead of the render kit. Give it to the user so they can generate a professional voice-over (ElevenLabs etc.); then call again with voice='external'." },
        all_parts: { type: "boolean", description: "Do the whole lesson in ONE call instead of one part per call. With voice_script=true: the voice scripts of ALL parts. Without it (offline voice only, at most 8 parts, storyboards under ~150 KB in total): ONE install block that writes every part's storyboard and then `bash ~/lessonvideo/run_all.sh N` renders all parts and joins them into lesson_full.mp4 (repeat the command on CONTINUE until ALL DONE). Otherwise the normal one-part output comes back with a WARNING." },
        voice_script_format: { type: "string", enum: ["segments", "txt"], description: "With voice_script=true: 'segments' (default) = numbered segments with ids and durations; 'txt' = only the spoken text with Eleven v4 [pause] / [long pause] tag lines between segments (v4 has no <break>), ready to paste into ElevenLabs (one audio file per part)." },
        bgImages: { type: "object", description: "Optional board background image per style, {chalk|whiteboard|notebook|blueprint|blackboard: URL}. URLs must be public https://raw.githubusercontent.com/... .png/.jpg/.webp files (16:9, 1280x720, no text); other URLs are ignored. Default: procedural backgrounds." },
        youtube: { type: "boolean", description: "YouTube-ready mode (default false): adds a branded 2.5 s intro and an outro (default 5 s) around the video, plus thumbnail.png, chapters + description.txt and lesson_full.srt captions made from the voice timings. Needs the whole lesson rendered (the install block says what to run after the last part). Recommended with VIDEO_STORYBOARD_REMOTE=1 on the server." },
        intro: { type: "boolean", description: "Override the branded intro alone (default: same as `youtube`)." },
        outro: { type: "boolean", description: "Override the branded outro alone (default: same as `youtube`)." },
        outro_seconds: { type: "number", minimum: 2, description: "Outro length in seconds (default 5, min 2). The lower 40% of the outro is left empty for YouTube end-screen elements." },
        include_kit: { type: "boolean", description: "Include the render kit (default true; set false after the first call)." },
        storyboard_inline: { type: "boolean", description: "Write the storyboard JSON into the install block instead of downloading it (only when the short block printed '[storyboard] FAILED', i.e. the sandbox cannot reach the server's storage host)." },
        kit_inline: { type: "boolean", description: "Write every kit file into the install block instead of downloading it (only when the short block printed '[kit] FAILED', or the sandbox cannot reach raw.githubusercontent.com)." },
        pronounce: { type: "object", description: "Optional spoken forms of written words the voice gets wrong, {\"imhist\": \"im hist\", \"ACS352\": \"A C S three five two\"}. Plain words only (letters, digits, spaces, commas); at most 60 entries. Common MATLAB names (rgb2gray, imread, imhist ...) are already built in.", additionalProperties: { type: "string" } },
      },
      required: ["lessonId"],
    },
  },
  {
    name: "get_lesson",
    annotations: { title: "Get public lesson", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Fetch a public lesson by UUID or slug: full content (sections, markdown, questions, media), metadata only, raw JSON, or compact outline.",
    inputSchema: {
      type: "object",
      properties: {
        lessonId: { type: "string", description: "The UUID or slug of the lesson." },
        format: { type: "string", enum: ["text", "metadata", "json", "outline"], description: "'text' (default) rendered markdown · 'metadata' title/description/stats only · 'json' raw sections/blocks · 'outline' numbered sections.blocks list." },
      },
      required: ["lessonId"],
    },
  },
  {
    name: "get_notebook",
    annotations: { title: "Get public notebook", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Fetch a PUBLISHED executable notebook by UUID or slug (MATLAB runs in browser; C++ uses a remote compiler). Read-only; learner outputs are never stored.",
    inputSchema: {
      type: "object",
      properties: {
        notebookId: { type: "string", description: "The UUID or slug of the notebook." },
        format: { type: "string", enum: ["text", "metadata", "json", "outline"], description: "'text' (default) cells · 'metadata' title/runtime/cell count · 'json' raw {schemaVersion, cells} · 'outline' numbered cell list." },
      },
      required: ["notebookId"],
    },
  },
  {
    name: "list_recent_content",
    annotations: { title: "List recent public content", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Retrieve recently published or updated public quizzes, lessons and notebooks on Basmagi Platform.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Number of recent items to return (1-50). Defaults to 15." },
        type: { type: "string", enum: ["all", "quizzes", "lessons", "notebooks"], description: "Filter by content type. Defaults to 'all'." },
      },
      required: [],
    },
  },
  {
    name: "get_platform_stats",
    annotations: { title: "Get platform statistics", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Retrieve high-level platform statistics: total count of public quizzes, lessons, notebooks, courses, folders, and colleges.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "create_quiz_import_link",
    annotations: { title: "Create quiz (short import link)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Validate a quiz and return ONE SHORT link (…/my-content?draft=CODE, valid 72h, no sign-in). When the user opens it, the quiz is saved directly into their «محتواي» (highlighted as new) — no editor, no confirmation step. Returns ERRORS (nothing saved — fix and retry) or a link plus WARNINGS. Call get_authoring_guide(topic='quiz') first. Essay questions: give `answer` and NO options.",
    inputSchema: {
      type: "object",
      properties: {
        dry_run: { type: "boolean", description: "Validate only: return errors/warnings/stats and save NO draft." },
        title: { type: "string", description: "Quiz title" },
        description: { type: "string", description: "Quiz description" },
        source: { type: "string", description: "Direct URL/link to the source material (e.g. Google Drive link to lecture slides/PDF, video URL, or document link). MUST be a URL (https://...), NEVER plain text. Leave it empty (\"\") if there is no link available; never put a sentence there." },
        questions: {
          type: "array",
          description: "Array of questions",
          items: {
            type: "object",
            properties: {
              q: { type: "string", description: "Question text. Math must be LaTeX ($...$ / $$...$$)." },
              options: { type: "array", items: { type: "string" }, description: "Choices for MCQ (2-10). For true/false use [\"صح\",\"خطأ\"] in Arabic quizzes or [\"True\",\"False\"] in English quizzes." },
              correctIndex: { type: "integer", description: "Zero-based index of the correct option for single-answer MCQ (e.g. 0 or 1)." },
              correctIndexes: { type: "array", items: { type: "integer" }, description: "Multi-select MCQ only: array of zero-based indexes of correct options (e.g. [0, 2])." },
              multiSelect: { type: "boolean", description: "True if multiple choices are correct" },
              answer: { type: "string", description: "Model answer for open-ended / essay question (REQUIRED for essays; omit options)" },
              questionKind: { type: "string", enum: ["complete"], description: "Set to 'complete' for fill-in-the-blank: write each blank inline in q as {{answer|alt}}; omit options/correctIndex/answer" },
              strictMatch: { type: "boolean", description: "complete questions only: true = case/diacritics-sensitive matching (default lenient)" },
              aiGrading: { type: "boolean", description: AI_GRADING_GUIDE },
              explanation: { type: "string", description: "Educational explanation of the correct answer" },
            },
            required: ["q"],
          },
        },
      },
      required: ["title", "questions"],
    },
  },
  {
    name: "create_lesson_import_link",
    annotations: { title: "Create lesson (short import link)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Validate a lesson and return ONE SHORT link (…/my-content?draft=CODE, valid 72h, no sign-in). When the user opens it, the lesson is saved directly into their «محتواي» (highlighted as new) — no editor, no confirmation step. Returns ERRORS (nothing saved — fix and retry; they are the same checks the editor page and the upload step run) or a link plus WARNINGS. Call get_authoring_guide(topic='lesson') first for block types and structure tips.",
    inputSchema: {
      type: "object",
      properties: {
        dry_run: { type: "boolean", description: "Validate only: return errors/warnings/stats and save NO draft." },
        title: { type: "string", description: "Lesson title (1-200 chars)." },
        description: { type: "string", description: "Short summary (max 1200 chars)." },
        source: { type: "string", description: "Direct URL/link to the source lecture, Drive folder, PDF, or recording (e.g. Google Drive link or web URL). MUST be a URL (https://...), NEVER plain text. Leave empty (\"\") if no link is available; never put a sentence there." },
        sections: {
          type: "array",
          description: "Array of sections (1-60 sections)",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Section title" },
              defaultHidden: { type: "boolean", description: "Collapsed by default" },
              blocks: {
                type: "array",
                description: "Content blocks in this section",
                items: {
                  type: "object",
                  properties: {
                    type: { type: "string", enum: ["markdown", "media", "quizRef", "lesson-reference", "notebook-reference", "folder-reference", "course-reference", "question"] },
                    body: { type: "string", description: "Markdown text for markdown blocks" },
                    url: { type: "string", description: "Media URL" },
                    kind: { type: "string", enum: ["image", "audio", "video"] },
                    alt: { type: "string" },
                    quizId: { type: "string" },
                    lessonId: { type: "string" },
                    notebookId: { type: "string", description: "UUID, for notebook-reference blocks" },
                    folderId: { type: "string", description: "UUID, for folder-reference blocks" },
                    courseId: { type: "string", description: "UUID, for course-reference blocks" },
                    questionKind: { type: "string", enum: ["mcq", "essay", "complete"] },
                    strictMatch: { type: "boolean" },
                    aiGrading: { type: "boolean", description: AI_GRADING_GUIDE },
                    prompt: { type: "string" },
                    options: { type: "array", items: { type: "string" } },
                    correctIndex: { type: "integer" },
                    correctIndexes: { type: "array", items: { type: "integer" } },
                    multiSelect: { type: "boolean" },
                    modelAnswer: { type: "string" },
                    explanation: { type: "string" },
                  },
                  required: ["type"],
                },
              },
            },
            required: ["title", "blocks"],
          },
        },
      },
      required: ["title", "sections"],
    },
  },
  {
    name: "get_import_draft",
    annotations: { title: "Read back a draft", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Read a draft made by create_*_import_link / clone_to_draft (by the 10-char code or the full link). format 'outline' (default) = numbered, compact; 'json' = full content. Use it to get the numbers you need for update_import_draft, or to recover after losing context.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Draft code or the full ?draft= link." },
        format: { type: "string", enum: ["outline", "json"] },
      },
      required: ["code"],
    },
  },
  {
    name: "create_notebook_import_link",
    annotations: { title: "Create notebook (short import link)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Validate an executable notebook and return ONE SHORT link (…/my-content?draft=CODE, valid 72h, no sign-in). When the user opens it, the notebook is saved directly into their «محتواي» (highlighted as new) — no admin review. Uses the SAME validation as the editor and upload API; returns ERRORS (nothing saved) or a link plus WARNINGS. runtime is REQUIRED (\"matlab\" or \"cpp\"). Call get_authoring_guide(topic='notebook') first.",
    inputSchema: {
      type: "object",
      properties: {
        dry_run: { type: "boolean", description: "Validate only: return errors/warnings/stats and save NO draft." },
        title: { type: "string", description: "Notebook title (1-200 chars)." },
        description: { type: "string", description: "Short summary (max 1200 chars)." },
        source: { type: "string", description: "https:// link to the source material, or \"\"." },
        runtime: { type: "string", enum: ["matlab", "cpp", "python", "rust"], description: "Required. Never defaulted." },
        cells: {
          type: "array",
          description: "Ordered cells (1-200).",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Optional unique id ([A-Za-z0-9_-], ≤64)." },
              type: { type: "string", enum: ["markdown", "code"] },
              source: { type: "string", description: "Cell text (≤20000 chars). For a challenge cell this is the STARTER code the learner sees (may be empty or a skeleton)." },
              stdin: { type: "string", description: "C++ code cells only, ≤4000 chars: input for cin (not for challenge cells: use challenge.testStdin)." },
              challenge: {
                type: "object",
                description: "Code cells only. Turns the cell into an interactive CODING CHALLENGE graded on the program's printed output (stdout), never on the code text. See get_authoring_guide(topic=\"notebook\") → Challenges.",
                properties: {
                  expectedOutput: { type: "string", description: "Required. The exact text the correct program prints (≤8000 chars). With matchMode=regex it is a regular expression matched against the WHOLE output." },
                  matchMode: { type: "string", enum: ["trimmed", "exact", "numeric", "regex"], description: "Default trimmed: ignores CRLF, indentation, repeated spaces and blank lines (words and numbers must still match). exact: only CRLF normalized. numeric: numbers compared with tolerance, words exactly. regex: full-output match." },
                  tolerance: { type: "number", description: "numeric mode only (default 1e-6): |a-b| ≤ tolerance·max(1,|b|)." },
                  testStdin: { type: "string", description: "C++ only, ≤4000 chars: input fed to cin when graded (learner is not prompted)." },
                  hint: { type: "string", description: "Optional hint (≤1000 chars), shown on demand." },
                  hideSolution: { type: "boolean", description: "true = learners cannot reveal the solution (default false: they can, after their first run)." },
                  solution: { type: "string", description: "Optional model solution CODE (≤20000 chars). Learners can reveal it after their first run; it is delivered to the browser, so never put secrets in it." },
                },
                required: ["expectedOutput"],
              },
            },
            required: ["type", "source"],
          },
        },
      },
      required: ["title", "runtime", "cells"],
    },
  },
  {
    name: "add_workspace_asset",
    annotations: { title: "Attach an image to a notebook draft", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "Attach ONE image (png/jpg/webp/gif, ≤10 MB, ≤20 MB per draft) to a NOTEBOOK draft's workspace so cells can use it (imread('cat.png'), ![](cat.png)). Provide ONE of: `base64` (small files ≤ ~200 KB), `url` (public https URL or Google Drive 'Anyone with the link' share URL — downloaded server-side), or `request_upload: true` (returns a 15-min curl upload command for local files). Same filename = replace.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Draft code (10 chars) or its full link." },
        filename: { type: "string", description: "Exact name the cells use, with extension, e.g. cat.png (required for base64/request_upload; optional for url)." },
        base64: { type: "string", description: "File bytes, base64 (no data: prefix). Use only for small files (≤ ~200 KB)." },
        url: { type: "string", description: "Public https URL or Google Drive share link for server-side download (≤10 MB)." },
        request_upload: { type: "boolean", description: "Set true to receive a one-time curl upload URL/command for local files." },
      },
      required: ["code"],
    },
  },
  {
    name: "update_import_draft",
    annotations: { title: "Edit a draft in place", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Edit an existing draft instead of re-sending it whole. The SAME link keeps working (expiry is renewed). Only works BEFORE the user opens the link: opening it moves the item into their «محتواي» and the draft is deleted — after that, make a new draft (clone_to_draft is for public items only). Atomic: the whole patch is validated and, on any error, nothing changes. patch = { meta?: {title?, description?, source?}, ops?: [...] }. 1-based positions. Quiz ops: set_question{at,question} insert_question{at,question} append_questions{questions} delete_question{at} move_question{at,to}. Lesson ops: set_section/insert_section{at,section} append_sections{sections} delete_section{at} move_section{at,to}; set_block/insert_block{section,at,block} append_blocks{section,blocks} delete_block{section,at} move_block{section,at,to}. Both: replace_text{find,replace} (every string, e.g. fix a term everywhere). Questions/blocks use the same shape as the create tools.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Draft code or the full ?draft= link." },
        patch: {
          type: "object",
          description: "{ meta?, ops? } — see tool description.",
          properties: {
            meta: {
              type: "object",
              properties: {
                title: { type: "string" },
                description: { type: "string" },
                source: { type: "string" },
                runtime: { type: "string", enum: ["matlab", "cpp", "python", "rust"] },
                language: { type: "string", enum: ["en", "ar"] },
              },
            },
            ops: {
              type: "array",
              description: "Ordered list of patch operations (1-based indexes).",
              items: {
                type: "object",
                properties: {
                  op: { type: "string", description: "Operation name, e.g. set_question, insert_block, replace_text." },
                },
                required: ["op"],
              },
            },
          },
        },
      },
      required: ["code", "patch"],
    },
  },
  {
    name: "clone_to_draft",
    annotations: { title: "Copy an existing quiz/lesson into a draft", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Server-side copy of a PUBLIC quiz or lesson into a new editable draft (platform ids/paths/authors dropped). Use for translating, fixing, shortening, extending or making variants without re-sending the whole content: clone, then update_import_draft with only the changes. The original is never modified. Returns the short link + outline.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["quiz", "lesson", "notebook"] },
        id: { type: "string", description: "Quiz id / URL, lesson id / slug, or notebook id / slug." },
      },
      required: ["type", "id"],
    },
  },
  {
    name: "get_authoring_guide",
    annotations: { title: "Authoring guide for Claude", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Read-me for creating quizzes, lessons and notebooks: workflow, exact schemas, limits, quality rules and supported Markdown. Call once before create_quiz_import_link / create_lesson_import_link. If the user asks to convert existing files or a whole (Google Drive) folder, call topic='convert' FIRST: it says how to choose quiz vs lesson vs notebook per file and when to confirm with the user.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", enum: ["all", "workflow", "convert", "quiz", "lesson", "notebook", "markdown", "video"], description: "Defaults to 'all'. Use 'convert' when the user wants existing files / a Drive folder converted; 'video' before create_lesson_video." },
      },
      required: [],
    },
  },
  {
    name: "get_creator_info",
    annotations: { title: "About the creator & platform", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Who built Basmagi and how to reach them: profile, all links (site, GitHub, YouTube, Upwork, Mostaql), contact (WhatsApp/Telegram/email), platform story & principles, tech stack, Telegram bot, useful pages. Use `section` to fetch only one part.",
    inputSchema: {
      type: "object",
      properties: {
        section: { type: "string", enum: ["all", "profile", "links", "contact", "platform", "pages"], description: "Defaults to 'all'." },
      },
      required: [],
    },
  },
  {
    name: "create_youtube_import_link",
    annotations: { title: "Add a YouTube video or playlist to «محتواي» (short link)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "Create a short link (…/my-content?draft=CODE, valid 72h, no sign-in). When the user opens it, the YouTube video or playlist is saved into their «محتواي» in the browser. Accepts a YouTube watch, youtu.be, Shorts, or playlist URL, or a bare 11-character video ID. A playlist is saved as ONE card (up to 200 items). Titles, channels, and durations come from YouTube and are read-only.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "YouTube video or playlist URL, or a bare 11-character video ID." } },
      required: ["url"],
    },
  },
  {
    name: "search_youtube_published",
    annotations: { title: "Search published YouTube videos and playlists", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Search the published YouTube videos and playlists on Basmagi by title. Returns titles, channels, and YouTube links.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Text to match against titles." },
        kind: { type: "string", enum: ["video", "playlist"] },
        limit: { type: "integer", description: "1-25, default 10." },
      },
      required: ["query"],
    },
  },
  {
    name: "get_youtube_published",
    annotations: { title: "Get a published YouTube video or playlist", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Get one published YouTube video or playlist by its id, or by a YouTube URL. For a playlist, returns its ordered video list.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Published item UUID." }, url: { type: "string", description: "YouTube video or playlist URL, or a bare video ID." } },
      required: [],
    },
  },
  {
    name: "list_recent_youtube_published",
    annotations: { title: "List recently published YouTube videos and playlists", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "List the most recently published YouTube videos and playlists on Basmagi.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["video", "playlist"] },
        limit: { type: "integer", description: "1-25, default 10." },
      },
      required: [],
    },
  },
];

// ── Tool Call Implementations ───────────────────────────────────────────────

async function handleSearchCatalog(args: { query: string; scope?: string; limit?: number; offset?: number }) {
  const query = (args?.query || "").trim();
  if (!query) return "الرجاء تحديد كلمة بحث صالحة.";

  const safeQuery = escapePostgrestLike(query);
  if (!safeQuery) return "الرجاء تحديد كلمة بحث صالحة.";

  const scope = args?.scope || "all";
  const rawLimit = Number(args?.limit);
  const cap = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 25) : 10;
  const rawOffset = Number(args?.offset);
  const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  const rangeEnd = offset + cap; // fetch cap + 1 rows to detect whether more results exist

  const searchPattern = `%${safeQuery}%`;
  const sections: string[] = [];
  let anyMore = false;

  const pageLabel = (count: number, hasMore: boolean) => {
    if (offset === 0 && !hasMore) return `${count}`;
    const start = offset + 1;
    const end = offset + count;
    return hasMore ? `${start}–${end}+` : `${start}–${end}`;
  };

  if (scope === "all" || scope === "quizzes") {
    const { data: quizzes } = await supabase
      .from("quizzes")
      .select("id, data")
      .is("password", null)
      .or(`data->meta->>title.ilike.${searchPattern},data->meta->>description.ilike.${searchPattern},data->>title.ilike.${searchPattern}`)
      .range(offset, rangeEnd);

    if (quizzes && quizzes.length > 0) {
      const hasMore = quizzes.length > cap;
      if (hasMore) anyMore = true;
      const page = quizzes.slice(0, cap).map((row: any) => ({ pk: row.id, ...row.data }));
      const lines = page.map((q: any) => {
        const id = q.meta?.id || q.id || q.pk || "unknown";
        const title = q.meta?.title || q.title || "امتحان بدون عنوان";
        const qCount = q.questions?.length || 0;
        return `  - 📝 [امتحان] ${title} (${qCount} أسئلة) — id: ${id}\n    رابط: https://basmagi-quiz.vercel.app/quiz/${id}`;
      });
      sections.push(`### امتحانات مطابقة (${pageLabel(page.length, hasMore)}):\n${lines.join("\n")}`);
    }
  }

  if (scope === "all" || scope === "lessons") {
    const { data: lessons } = await supabase
      .from("lesson_public")
      .select("id, slug, title, description")
      .or(`title.ilike.${searchPattern},description.ilike.${searchPattern}`)
      .range(offset, rangeEnd);

    if (lessons && lessons.length > 0) {
      const hasMore = lessons.length > cap;
      if (hasMore) anyMore = true;
      const page = lessons.slice(0, cap);
      const lines = page.map((l: any) =>
        `  - 📖 [درس] ${l.title} — id: ${l.id}\n    رابط: https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`
      );
      sections.push(`### دروس مطابقة (${pageLabel(page.length, hasMore)}):\n${lines.join("\n")}`);
    }
  }

  if (scope === "all" || scope === "notebooks") {
    const { data: notebooks } = await supabase
      .from("notebook_public")
      .select("id, slug, title, description, runtime")
      .or(`title.ilike.${searchPattern},description.ilike.${searchPattern}`)
      .range(offset, rangeEnd);

    if (notebooks && notebooks.length > 0) {
      const hasMore = notebooks.length > cap;
      if (hasMore) anyMore = true;
      const page = notebooks.slice(0, cap);
      const lines = page.map((n: any) =>
        `  - 💻 [دفتر ${n.runtime}] ${n.title} — id: ${n.id}\n    رابط: https://basmagi-quiz.vercel.app/notebook/${encodeURIComponent(n.slug || n.id)}`
      );
      sections.push(`### دفاتر مطابقة (${pageLabel(page.length, hasMore)}):\n${lines.join("\n")}`);
    }
  }

  if (scope === "all" || scope === "courses") {
    const { data: courses } = await supabase
      .from("courses")
      .select("id, name, education_type, college, year, term")
      .or(`name.ilike.${searchPattern},college.ilike.${searchPattern}`)
      .range(offset, rangeEnd);

    if (courses && courses.length > 0) {
      const hasMore = courses.length > cap;
      if (hasMore) anyMore = true;
      const page = courses.slice(0, cap);
      const lines = page.map((c: any) => {
        const details = [c.education_type, c.college, c.year ? `سنة ${c.year}` : null].filter(Boolean).join(" | ");
        return `  - 🎓 [مادة] ${c.name} [${details}] — id: ${c.id}`;
      });
      sections.push(`### مواد دراسية مطابقة (${pageLabel(page.length, hasMore)}):\n${lines.join("\n")}`);
    }
  }

  if (scope === "all" || scope === "folders") {
    const { data: folders } = await supabase
      .from("folders")
      .select("id, name, course_id")
      .ilike("name", searchPattern)
      .range(offset, rangeEnd);

    if (folders && folders.length > 0) {
      const hasMore = folders.length > cap;
      if (hasMore) anyMore = true;
      const page = folders.slice(0, cap);
      const lines = page.map((f: any) => `  - 📁 [مجلد] ${f.name} — id: ${f.id} (course_id: ${f.course_id})`);
      sections.push(`### مجلدات مطابقة (${pageLabel(page.length, hasMore)}):\n${lines.join("\n")}`);
    }
  }

  if (sections.length === 0) {
    return offset > 0
      ? `لا توجد نتائج إضافية تطابق "${query}" عند offset=${offset}.`
      : `لم يتم العثور على نتائج تطابق "${query}" في منصة بصمجي.`;
  }
  const footer = anyMore ? `\n\n💡 توجد نتائج أخرى — لجلب الصفحة التالية أعد استدعاء search_catalog مع offset: ${offset + cap}.` : "";
  return `# نتائج البحث عن "${query}":\n\n${sections.join("\n\n")}${footer}`;
}

async function handleListCourses(args: {
  education_type?: string;
  college?: string;
  year?: number;
  term?: number;
  limit?: number;
}) {
  const cap = Math.min(Math.max(1, args?.limit || 50), 100);
  let query = supabase
    .from("courses")
    .select("id, name, education_type, college, year, term")
    .limit(cap)
    .order("name", { ascending: true });

  if (args?.education_type) query = query.eq("education_type", args.education_type);
  if (args?.college) query = query.ilike("college", `%${args.college}%`);
  if (args?.year != null) query = query.eq("year", args.year);
  if (args?.term != null) query = query.eq("term", args.term);

  const { data, error } = await query;
  if (error || !data) return `تعذر استرداد قائمة المواد: ${error?.message || "خطأ غير معروف"}`;
  if (data.length === 0) return "لا توجد مواد دراسية تطابق الفلاتر المحددة.";

  const lines = data.map((c: any) => {
    const parts = [c.education_type];
    if (c.college) parts.push(c.college);
    if (c.year) parts.push(`سنة ${c.year}`);
    if (c.term) parts.push(`ترم ${c.term}`);
    return `- 🎓 ${c.name} [${parts.join(" | ")}]\n  id: ${c.id}`;
  });

  return `# المواد الدراسية في منصة بصمجي (${data.length}):\n\n${lines.join("\n\n")}`;
}

async function handleListColleges(args: { education_type?: string }) {
  let query = supabase
    .from("colleges")
    .select("id, name, education_type, year_count, terms, is_active")
    .order("name", { ascending: true });

  if (args?.education_type) {
    query = query.eq("education_type", args.education_type);
  }

  const { data, error } = await query;
  if (error || !data) return `تعذر استرداد قائمة الكليات: ${error?.message || "خطأ غير معروف"}`;
  if (data.length === 0) return "لا توجد كليات مسجلة.";

  const lines = data.map((c: any) => {
    const parts = [c.education_type];
    if (c.year_count) parts.push(`${c.year_count} سنوات`);
    if (c.terms) parts.push(`${c.terms} فصول دراسية`);
    return `- 🏛️ ${c.name} [${parts.join(" | ")}] (id: ${c.id})`;
  });

  return `# قائمة الكليات والمؤسسات التعليمية (${data.length}):\n\n${lines.join("\n")}`;
}

async function handleGetCourseContentsBase(args: {
  courseId: string;
  recursive?: boolean;
  include_quizzes?: boolean;
  include_lessons?: boolean;
  format?: string;
}) {
  const courseId = (args?.courseId || "").trim();
  if (!courseId) return "الرجاء تحديد معرف المادة (courseId).";
  if (!isUuid(courseId)) return `لم يتم العثور على مادة بالمعرف "${courseId}".`;

  const recursive = Boolean(args?.recursive);
  const includeQuizzes = args?.include_quizzes !== false;
  const includeLessons = args?.include_lessons !== false;
  const isJson = args?.format === "json";

  const { data: course, error: courseErr } = await supabase
    .from("courses")
    .select("id, name, education_type, college, year, term")
    .eq("id", courseId)
    .maybeSingle();

  if (courseErr || !course) return `لم يتم العثور على مادة بالمعرف "${courseId}".`;

  if (recursive) {
    // ── Recursive Retrieval: Fetch all folders, quizzes, and lessons for the whole course ──
    const [foldersRes, quizzesRes, lessonsRes] = await Promise.all([
      supabase.from("folders").select("id, name, parent_folder_id").eq("course_id", courseId).order("name", { ascending: true }),
      includeQuizzes
        ? supabase.from("quizzes").select("id, data, folder_id").eq("course_id", courseId).is("password", null)
        : Promise.resolve({ data: [] }),
      includeLessons
        ? supabase.from("lesson_public").select("id, slug, title, folder_id, password_protected, section_count").eq("course_id", courseId)
        : Promise.resolve({ data: [] }),
    ]);

    const allFolders = foldersRes.data || [];
    const allQuizzes = quizzesRes.data || [];
    const allLessons = lessonsRes.data || [];

    // Map folder paths
    const folderMap = new Map<string, any>(allFolders.map((f: any) => [f.id, f]));
    const getFolderPath = (folderId: string): string => {
      const parts: string[] = [];
      let curr = folderMap.get(folderId);
      const visited = new Set<string>();
      while (curr && !visited.has(curr.id)) {
        visited.add(curr.id);
        parts.unshift(curr.name);
        curr = curr.parent_folder_id ? folderMap.get(curr.parent_folder_id) : null;
      }
      return parts.join(" / ");
    };

    if (isJson) {
      return JSON.stringify({
        course,
        totalFolders: allFolders.length,
        totalQuizzes: allQuizzes.length,
        totalLessons: allLessons.length,
        folders: allFolders.map((f: any) => ({ ...f, path: getFolderPath(f.id) })),
        quizzes: allQuizzes.map((q: any) => {
          const m = q.data?.meta || {};
          return {
            id: m.id || q.id,
            title: m.title || "امتحان بدون عنوان",
            folder_id: q.folder_id,
            folder_path: q.folder_id ? getFolderPath(q.folder_id) : "جذر المادة (Root)",
            questionCount: q.data?.questions?.length || 0,
            url: `https://basmagi-quiz.vercel.app/quiz/${m.id || q.id}`,
          };
        }),
        lessons: allLessons.map((l: any) => ({
          ...l,
          folder_path: l.folder_id ? getFolderPath(l.folder_id) : "جذر المادة (Root)",
          url: `https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`,
        })),
      }, null, 2);
    }

    // Markdown summary
    const parts = [course.education_type, course.college, course.year ? `سنة ${course.year}` : null, course.term ? `ترم ${course.term}` : null].filter(Boolean);
    const output: string[] = [
      `# 🎓 فهرس شامل لمادة: ${course.name}\n[${parts.join(" | ")}]\nID: ${courseId}\nإجمالي المجلدات: ${allFolders.length} | إجمالي الامتحانات: ${allQuizzes.length} | إجمالي الدروس: ${allLessons.length}`,
    ];

    // Root items (folder_id is null)
    const rootQuizzes = allQuizzes.filter((q: any) => !q.folder_id);
    const rootLessons = allLessons.filter((l: any) => !l.folder_id);

    if (rootQuizzes.length > 0 || rootLessons.length > 0) {
      const rootLines: string[] = [];
      for (const q of rootQuizzes) {
        const m = q.data?.meta || {};
        const id = m.id || q.id;
        rootLines.push(`  - 📝 ${m.title || "امتحان"} (${q.data?.questions?.length || 0} أسئلة) — id: ${id} — https://basmagi-quiz.vercel.app/quiz/${id}`);
      }
      for (const l of rootLessons) {
        const lock = l.password_protected ? " 🔒" : "";
        rootLines.push(`  - 📖 ${l.title}${lock} (${l.section_count || 0} أقسام) — id: ${l.id} — https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`);
      }
      output.push(`## 📂 محتويات جذر المادة (مباشرة):\n${rootLines.join("\n")}`);
    }

    // Group items by folder
    if (allFolders.length > 0) {
      output.push(`## 📁 المحتويات داخل المجلدات (${allFolders.length} مجلد):`);
      for (const f of allFolders) {
        const pathStr = getFolderPath(f.id);
        const fQuizzes = allQuizzes.filter((q: any) => q.folder_id === f.id);
        const fLessons = allLessons.filter((l: any) => l.folder_id === f.id);

        const itemLines: string[] = [];
        for (const q of fQuizzes) {
          const m = q.data?.meta || {};
          const id = m.id || q.id;
          itemLines.push(`    - 📝 ${m.title || "امتحان"} (${q.data?.questions?.length || 0} أسئلة) — id: ${id} — https://basmagi-quiz.vercel.app/quiz/${id}`);
        }
        for (const l of fLessons) {
          const lock = l.password_protected ? " 🔒" : "";
          itemLines.push(`    - 📖 ${l.title}${lock} (${l.section_count || 0} أقسام) — id: ${l.id} — https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`);
        }

        const countBadge = `[${fQuizzes.length} امتحان، ${fLessons.length} درس]`;
        if (itemLines.length > 0) {
          output.push(`### 📁 ${pathStr} ${countBadge}\nID: ${f.id}\n${itemLines.join("\n")}`);
        } else {
          output.push(`### 📁 ${pathStr} [فارغ]\nID: ${f.id}`);
        }
      }
    }

    return output.join("\n\n");
  }

  // ── Non-recursive: direct children only ──
  const parts = [course.education_type, course.college, course.year ? `سنة ${course.year}` : null, course.term ? `ترم ${course.term}` : null].filter(Boolean);
  const output: string[] = [`# 🎓 محتوى مادة: ${course.name}\n[${parts.join(" | ")}]\nID: ${courseId}`];

  const [foldersRes, quizzesRes, lessonsRes] = await Promise.all([
    supabase.from("folders").select("id, name").eq("course_id", courseId).is("parent_folder_id", null).order("name", { ascending: true }),
    includeQuizzes
      ? supabase.from("quizzes").select("id, data").eq("course_id", courseId).is("folder_id", null).is("password", null).limit(50)
      : Promise.resolve({ data: [] }),
    includeLessons
      ? supabase.from("lesson_public").select("id, slug, title, password_protected, section_count").eq("course_id", courseId).is("folder_id", null).limit(50)
      : Promise.resolve({ data: [] }),
  ]);

  const folders = foldersRes.data || [];
  const quizzes = quizzesRes.data || [];
  const lessons = lessonsRes.data || [];

  if (isJson) {
    return JSON.stringify({
      course,
      folders,
      quizzes: quizzes.map((q: any) => ({
        id: q.data?.meta?.id || q.id,
        title: q.data?.meta?.title || "امتحان بدون عنوان",
        questionCount: q.data?.questions?.length || 0,
        url: `https://basmagi-quiz.vercel.app/quiz/${q.data?.meta?.id || q.id}`,
      })),
      lessons: lessons.map((l: any) => ({
        ...l,
        url: `https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`,
      })),
    }, null, 2);
  }

  if (folders.length > 0) {
    const lines = folders.map((f: any) => `  - 📁 ${f.name}\n    id: ${f.id}\n    (استخدم get_folder_contents لعرض محتوياته)`);
    output.push(`## المجلدات الرئيسية (${folders.length}):\n\n${lines.join("\n\n")}`);
  } else {
    output.push("## المجلدات الرئيسية\nلا توجد مجلدات رئيسية.");
  }

  if (quizzes.length > 0) {
    const lines = quizzes.map((q: any) => {
      const meta = q.data?.meta || {};
      const id = meta.id || q.id || "unknown";
      const title = meta.title || "امتحان بدون عنوان";
      const qCount = q.data?.questions?.length || 0;
      return `  - 📝 ${title} (${qCount} أسئلة)\n    id: ${id}\n    https://basmagi-quiz.vercel.app/quiz/${id}`;
    });
    output.push(`## الامتحانات المباشرة (${quizzes.length}):\n\n${lines.join("\n\n")}`);
  }

  if (lessons.length > 0) {
    const lines = lessons.map((l: any) => {
      const lock = l.password_protected ? " 🔒" : "";
      return `  - 📖 ${l.title}${lock} (${l.section_count || 0} أقسام)\n    id: ${l.id}\n    https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`;
    });
    output.push(`## الدروس المباشرة (${lessons.length}):\n\n${lines.join("\n\n")}`);
  }

  output.push("💡 *ملاحظة: لجلب جميع الامتحانات والدروس داخل كل المجلدات المتفرعة في هذه المادة دفعة واحدة، مرر recursive: true.*");
  return output.join("\n\n");
}

async function handleGetFolderContentsBase(args: {
  folderId: string;
  recursive?: boolean;
  include_quizzes?: boolean;
  include_lessons?: boolean;
  format?: string;
}) {
  const folderId = (args?.folderId || "").trim();
  if (!folderId) return "الرجاء تحديد معرف المجلد (folderId).";
  if (!isUuid(folderId)) return `لم يتم العثور على مجلد بالمعرف "${folderId}".`;

  const recursive = Boolean(args?.recursive);
  const includeQuizzes = args?.include_quizzes !== false;
  const includeLessons = args?.include_lessons !== false;
  const isJson = args?.format === "json";

  const { data: folder, error: folderErr } = await supabase
    .from("folders")
    .select("id, name, course_id, parent_folder_id")
    .eq("id", folderId)
    .maybeSingle();

  if (folderErr || !folder) return `لم يتم العثور على مجلد بالمعرف "${folderId}".`;

  if (recursive) {
    // ── Recursive: fetch all descendants ──
    const { data: courseFolders } = await supabase
      .from("folders")
      .select("id, name, parent_folder_id")
      .eq("course_id", folder.course_id);

    const allFolders = courseFolders || [];
    const childrenMap = new Map<string, any[]>();
    for (const f of allFolders) {
      const pid = f.parent_folder_id;
      if (pid) {
        if (!childrenMap.has(pid)) childrenMap.set(pid, []);
        childrenMap.get(pid)!.push(f);
      }
    }

    // BFS to find all descendants
    const descendantFolders: any[] = [];
    const descendantIds = new Set<string>([folderId]);
    const queue = [folderId];
    while (queue.length > 0) {
      const currId = queue.shift()!;
      const kids = childrenMap.get(currId) || [];
      for (const k of kids) {
        if (!descendantIds.has(k.id)) {
          descendantIds.add(k.id);
          descendantFolders.push(k);
          queue.push(k.id);
        }
      }
    }

    const folderIdArray = Array.from(descendantIds);
    const [quizzesRes, lessonsRes] = await Promise.all([
      includeQuizzes
        ? supabase.from("quizzes").select("id, data, folder_id").in("folder_id", folderIdArray).is("password", null)
        : Promise.resolve({ data: [] }),
      includeLessons
        ? supabase.from("lesson_public").select("id, slug, title, folder_id, password_protected, section_count").in("folder_id", folderIdArray)
        : Promise.resolve({ data: [] }),
    ]);

    const allQuizzes = quizzesRes.data || [];
    const allLessons = lessonsRes.data || [];

    if (isJson) {
      return JSON.stringify({
        folder,
        totalSubfolders: descendantFolders.length,
        totalQuizzes: allQuizzes.length,
        totalLessons: allLessons.length,
        subfolders: descendantFolders,
        quizzes: allQuizzes.map((q: any) => ({
          id: q.data?.meta?.id || q.id,
          title: q.data?.meta?.title || "امتحان بدون عنوان",
          folder_id: q.folder_id,
          questionCount: q.data?.questions?.length || 0,
          url: `https://basmagi-quiz.vercel.app/quiz/${q.data?.meta?.id || q.id}`,
        })),
        lessons: allLessons.map((l: any) => ({
          ...l,
          url: `https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`,
        })),
      }, null, 2);
    }

    const output: string[] = [
      `# 📁 محتوى مجلد شامل: ${folder.name}\nID: ${folderId} | المادة: ${folder.course_id}\nإجمالي المجلدات الفرعية: ${descendantFolders.length} | إجمالي الامتحانات: ${allQuizzes.length} | إجمالي الدروس: ${allLessons.length}`,
    ];

    // Current folder direct items
    const directQuizzes = allQuizzes.filter((q: any) => q.folder_id === folderId);
    const directLessons = allLessons.filter((l: any) => l.folder_id === folderId);

    if (directQuizzes.length > 0 || directLessons.length > 0) {
      const lines: string[] = [];
      for (const q of directQuizzes) {
        const m = q.data?.meta || {};
        const id = m.id || q.id;
        lines.push(`  - 📝 ${m.title || "امتحان"} (${q.data?.questions?.length || 0} أسئلة) — id: ${id} — https://basmagi-quiz.vercel.app/quiz/${id}`);
      }
      for (const l of directLessons) {
        const lock = l.password_protected ? " 🔒" : "";
        lines.push(`  - 📖 ${l.title}${lock} (${l.section_count || 0} أقسام) — id: ${l.id} — https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`);
      }
      output.push(`## 📂 محتويات المجلد مباشرة (${folder.name}):\n${lines.join("\n")}`);
    }

    // Subfolders items
    if (descendantFolders.length > 0) {
      output.push(`## 📁 المجلدات الفرعية المتفرعة (${descendantFolders.length}):`);
      for (const sub of descendantFolders) {
        const subQuizzes = allQuizzes.filter((q: any) => q.folder_id === sub.id);
        const subLessons = allLessons.filter((l: any) => l.folder_id === sub.id);

        const lines: string[] = [];
        for (const q of subQuizzes) {
          const m = q.data?.meta || {};
          const id = m.id || q.id;
          lines.push(`    - 📝 ${m.title || "امتحان"} (${q.data?.questions?.length || 0} أسئلة) — id: ${id} — https://basmagi-quiz.vercel.app/quiz/${id}`);
        }
        for (const l of subLessons) {
          const lock = l.password_protected ? " 🔒" : "";
          lines.push(`    - 📖 ${l.title}${lock} (${l.section_count || 0} أقسام) — id: ${l.id} — https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`);
        }

        const badge = `[${subQuizzes.length} امتحان، ${subLessons.length} درس]`;
        if (lines.length > 0) {
          output.push(`### 📁 ${sub.name} ${badge}\nID: ${sub.id}\n${lines.join("\n")}`);
        } else {
          output.push(`### 📁 ${sub.name} [فارغ]\nID: ${sub.id}`);
        }
      }
    }

    return output.join("\n\n");
  }

  // ── Non-recursive: immediate children only ──
  const output: string[] = [`# 📁 محتوى المجلد: ${folder.name}\nID: ${folderId}\nالمادة (course_id): ${folder.course_id}`];

  const [subFoldersRes, quizzesRes, lessonsRes] = await Promise.all([
    supabase.from("folders").select("id, name").eq("parent_folder_id", folderId).order("name", { ascending: true }),
    includeQuizzes
      ? supabase.from("quizzes").select("id, data").eq("folder_id", folderId).is("password", null).limit(50)
      : Promise.resolve({ data: [] }),
    includeLessons
      ? supabase.from("lesson_public").select("id, slug, title, password_protected, section_count").eq("folder_id", folderId).limit(50)
      : Promise.resolve({ data: [] }),
  ]);

  const subFolders = subFoldersRes.data || [];
  const quizzes = quizzesRes.data || [];
  const lessons = lessonsRes.data || [];

  if (isJson) {
    return JSON.stringify({
      folder,
      subFolders,
      quizzes: quizzes.map((q: any) => ({
        id: q.data?.meta?.id || q.id,
        title: q.data?.meta?.title || "امتحان بدون عنوان",
        questionCount: q.data?.questions?.length || 0,
        url: `https://basmagi-quiz.vercel.app/quiz/${q.data?.meta?.id || q.id}`,
      })),
      lessons: lessons.map((l: any) => ({
        ...l,
        url: `https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`,
      })),
    }, null, 2);
  }

  if (subFolders.length > 0) {
    const lines = subFolders.map((f: any) => `  - 📁 ${f.name}\n    id: ${f.id}\n    (استخدم get_folder_contents لعرض محتوياته)`);
    output.push(`## المجلدات الفرعية (${subFolders.length}):\n\n${lines.join("\n\n")}`);
  } else {
    output.push("## المجلدات الفرعية\nلا توجد مجلدات فرعية مباشرة.");
  }

  if (quizzes.length > 0) {
    const quizLines = quizzes.map((q: any) => {
      const meta = q.data?.meta || {};
      const id = meta.id || q.id || "unknown";
      const title = meta.title || "امتحان بدون عنوان";
      const qCount = q.data?.questions?.length || 0;
      return `  - 📝 ${title} (${qCount} أسئلة)\n    id: ${id}\n    https://basmagi-quiz.vercel.app/quiz/${id}`;
    });
    output.push(`## الامتحانات (${quizzes.length}):\n\n${quizLines.join("\n\n")}`);
  }

  if (lessons.length > 0) {
    const lines = lessons.map((l: any) => {
      const lock = l.password_protected ? " 🔒" : "";
      return `  - 📖 ${l.title}${lock} (${l.section_count || 0} أقسام)\n    id: ${l.id}\n    https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`;
    });
    output.push(`## الدروس (${lessons.length}):\n\n${lines.join("\n\n")}`);
  }

  output.push("💡 *ملاحظة: لجلب جميع الامتحانات والدروس داخل كل المجلدات المتفرعة تحت هذا المجلد، مرر recursive: true.*");
  return output.join("\n\n");
}

// Notebooks are a third leaf type next to quizzes and lessons. The summary
// output of the course/folder readers gets an appended notebook inventory
// (json format is left untouched to keep its documented shape).
async function notebookInventory(scope: { courseId?: string; folderId?: string }, recursive: boolean): Promise<string> {
  let q = supabase.from("notebook_public").select("id, slug, title, runtime, folder_id, cell_count");
  if (scope.folderId) q = q.eq("folder_id", scope.folderId);
  else if (scope.courseId) q = recursive ? q.eq("course_id", scope.courseId) : q.eq("course_id", scope.courseId).is("folder_id", null);
  const { data } = await q.order("sort_order", { ascending: true, nullsFirst: false }).limit(200);
  if (!data || !data.length) return "";
  const lines = data.map((n: any) => `  - 💻 ${n.title} (${n.runtime}، ${n.cell_count || 0} خلايا) — id: ${n.id} — https://basmagi-quiz.vercel.app/notebook/${encodeURIComponent(n.slug || n.id)}`);
  return `## الدفاتر التفاعلية (${data.length}):\n${lines.join("\n")}`;
}

async function handleGetCourseContents(args: any) {
  const base = await handleGetCourseContentsBase(args);
  if (args?.format === "json" || args?.include_notebooks === false) return base;
  const extra = await notebookInventory({ courseId: String(args?.courseId || "").trim() }, args?.recursive === true);
  return extra ? `${base}\n\n${extra}` : base;
}

async function handleGetFolderContents(args: any) {
  const base = await handleGetFolderContentsBase(args);
  if (args?.format === "json" || args?.include_notebooks === false) return base;
  const extra = await notebookInventory({ folderId: String(args?.folderId || "").trim() }, args?.recursive === true);
  return extra ? `${base}\n\n${extra}` : base;
}

async function handleListFolderTree(args: { courseId: string }) {
  const courseId = (args?.courseId || "").trim();
  if (!courseId) return "الرجاء تحديد معرف المادة (courseId).";
  if (!isUuid(courseId)) return `لم يتم العثور على مادة بالمعرف "${courseId}".`;

  const { data: course, error: cErr } = await supabase
    .from("courses")
    .select("id, name")
    .eq("id", courseId)
    .maybeSingle();

  if (cErr || !course) return `لم يتم العثور على مادة بالمعرف "${courseId}".`;

  const { data: allFolders, error } = await supabase
    .from("folders")
    .select("id, name, parent_folder_id")
    .eq("course_id", courseId)
    .order("name", { ascending: true })
    .limit(500);

  if (error) return `تعذر استرداد مجلدات المادة: ${error.message}`;
  if (!allFolders || allFolders.length === 0) return `# شجرة مجلدات: ${course.name}\n\nلا توجد مجلدات في هذه المادة.`;

  const childrenMap = new Map<string | null, any[]>();
  for (const f of allFolders) {
    const key = f.parent_folder_id || null;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key)!.push(f);
  }

  const [{ data: quizCounts }, { data: lessonCounts }] = await Promise.all([
    supabase.from("quizzes").select("folder_id").eq("course_id", courseId).is("password", null),
    supabase.from("lesson_public").select("folder_id").eq("course_id", courseId),
  ]);

  const quizCountMap = new Map<string, number>();
  for (const q of quizCounts || []) {
    if (q.folder_id) quizCountMap.set(q.folder_id, (quizCountMap.get(q.folder_id) || 0) + 1);
  }
  const lessonCountMap = new Map<string, number>();
  for (const l of lessonCounts || []) {
    if (l.folder_id) lessonCountMap.set(l.folder_id, (lessonCountMap.get(l.folder_id) || 0) + 1);
  }

  function renderTree(parentId: string | null, depth: number): string[] {
    const children = childrenMap.get(parentId) || [];
    const lines: string[] = [];
    const indent = "  ".repeat(depth);
    for (const f of children) {
      const qc = quizCountMap.get(f.id) || 0;
      const lc = lessonCountMap.get(f.id) || 0;
      const counts = [qc > 0 ? `${qc} امتحان` : null, lc > 0 ? `${lc} درس` : null].filter(Boolean).join("، ");
      lines.push(`${indent}📁 ${f.name}${counts ? ` (${counts})` : ""}\n${indent}   id: ${f.id}`);
      lines.push(...renderTree(f.id, depth + 1));
    }
    return lines;
  }

  return `# شجرة مجلدات: ${course.name}\nID: ${courseId} | إجمالي المجلدات: ${allFolders.length}\n\n${renderTree(null, 0).join("\n")}`;
}

async function fetchQuizData(quizId: string): Promise<any | null> {
  let quizData: any = null;

  // Try fast JSONB filter first (data->meta->>id)
  const { data: byMetaId } = await supabase
    .from("quizzes")
    .select("data")
    .is("password", null)
    .filter("data->meta->>id", "eq", quizId)
    .limit(1)
    .maybeSingle();

  if (byMetaId) {
    quizData = byMetaId.data;
  } else if (isUuid(quizId)) {
    // Fallback to primary key UUID
    const { data: byPk } = await supabase
      .from("quizzes")
      .select("data")
      .is("password", null)
      .eq("id", quizId)
      .maybeSingle();
    if (byPk) quizData = byPk.data;
  }

  return quizData;
}

async function handleGetQuiz(args: { quizId?: string; url_or_id?: string; format?: string }) {
  const raw = (args?.quizId || args?.url_or_id || "").trim();
  if (!raw) return "الرجاء تحديد معرف الامتحان المطلوب أو رابطه (quizId).";

  const urlMatch = raw.match(/\/(?:quiz|q)\/([^/?#]+)/);
  const quizId = urlMatch ? decodeURIComponent(urlMatch[1]) : raw;

  const quizData: any = await fetchQuizData(quizId);

  if (!quizData) return `لم يتم العثور على امتحان بالمعرف "${quizId}" (أو قد يكون محمياً بكلمة مرور).`;

  if (args?.format === "json") {
    return JSON.stringify(quizData, null, 2);
  }
  if (args?.format === "outline") {
    return `${outlineQuiz(quizData)}\n\nالمسار: ${quizData.meta?.path || "—"}\nالرابط: ${SITE}/quiz/${quizData.meta?.id || quizId}`;
  }

  const title = quizData.meta?.title || quizData.title || "امتحان";
  const desc = quizData.meta?.description || quizData.description || "";
  const source = quizData.meta?.source || quizData.source || "";
  const questions = quizData.questions || [];

  const formattedQuestions = questions.map((item: any, idx: number) => {
    if (item.questionKind === "complete") {
      return `${idx + 1}. [سؤال إكمال] ${item.q}${item.explanation ? `\n   التفسير: ${item.explanation}` : ""}`;
    }
    const opts = (item.options || [])
      .map((opt: string, oIdx: number) => `    ${oIdx}) ${opt}`)
      .join("\n");
    const correct = Array.isArray(item.correct)
      ? item.correct.join(", ")
      : item.correct !== undefined
      ? item.correct
      : item.answer ? "(سؤال مقالي)" : "(غير محدد)";
    return `${idx + 1}. ${item.q}\n${opts ? opts + "\n" : ""}${opts ? `   الإجابة الصحيحة: ${correct}` : ""}${item.explanation ? `\n   التفسير: ${item.explanation}` : ""}${item.answer ? `\n   نموذج الإجابة: ${item.answer}` : ""}`;
  });

  const id = quizData.meta?.id || quizId;
  const sourceLine = source ? `المصدر: ${source}\n` : "";
  return `# 📝 ${title}\n${desc ? desc + "\n\n" : "\n"}${sourceLine}عدد الأسئلة: ${questions.length}\nالرابط المباشر: https://basmagi-quiz.vercel.app/quiz/${id}\n\n${formattedQuestions.join("\n\n")}`;
}

async function handleGetQuizByUrl(args: { url_or_id: string; format?: string }) {
  const raw = (args?.url_or_id || "").trim();
  if (!raw) return "الرجاء تحديد رابط الامتحان أو معرفه.";

  let quizId = raw;
  const urlMatch = raw.match(/\/(?:quiz|q)\/([^/?#]+)/);
  if (urlMatch) quizId = decodeURIComponent(urlMatch[1]);

  return handleGetQuiz({ quizId, format: args?.format });
}

async function fetchLessonRow(ref: string, cols: string) {
  let req: any = supabase.from("lesson_public").select(cols);
  req = isUuid(ref) ? req.eq("id", ref) : req.eq("slug", ref);
  return await req.maybeSingle();
}

async function handleGetLesson(args: { lessonId: string; format?: string }, defaultFormat: "text" | "metadata" = "text") {
  const lessonId = (args?.lessonId || "").trim();
  if (!lessonId) return "الرجاء تحديد معرف الدرس (lessonId).";

  const fmt = args?.format || defaultFormat;
  if (fmt === "metadata") {
    const { data, error } = await fetchLessonRow(
      lessonId,
      "id, slug, title, description, source, section_count, password_protected, created_at, updated_at",
    );
    if (error || !data) return `لم يتم العثور على الدرس بالمعرف "${lessonId}".`;
    const protectedNote = data.password_protected ? "\n⚠️ هذا الدرس محمي بكلمة مرور." : "";
    return `# 📖 ${data.title}\n\n${data.description || ""}\n\nالمصدر: ${data.source || "منصة بصمجي"}\nعدد الأقسام: ${data.section_count ?? "غير محدد"}${protectedNote}\n\n💡 *للحصول على المحتوى الكامل للدرس، استخدم get_lesson مع format="text".*\nرابط الدرس: https://basmagi-quiz.vercel.app/lesson/${data.slug || data.id}`;
  }

  return handleGetLessonContent({ lessonId, format: fmt });
}

async function handleGetLessonContent(args: { lessonId: string; format?: string }) {
  const lessonId = (args?.lessonId || "").trim();
  if (!lessonId) return "الرجاء تحديد معرف الدرس (lessonId).";

  const { data, error } = await fetchLessonRow(
    lessonId,
    "id, slug, title, description, source, content, password_protected",
  );

  if (error || !data) return `لم يتم العثور على الدرس بالمعرف "${lessonId}".`;

  const lessonUrl = `https://basmagi-quiz.vercel.app/lesson/${data.slug || data.id}`;

  if (data.password_protected) {
    return `# ${data.title}\n\n⚠️ هذا الدرس محمي بكلمة مرور ولا يمكن عرض محتواه.\nرابط الدرس: ${lessonUrl}`;
  }

  if (!data.content) return `# ${data.title}\n\nلا يوجد محتوى متاح لهذا الدرس.\nرابط الدرس: ${lessonUrl}`;

  if (args?.format === "outline") {
    return outlineLesson({ ...data.content, title: data.title, description: data.description, source: data.source });
  }

  if (args?.format === "json") {
    return JSON.stringify({
      id: data.id,
      slug: data.slug,
      title: data.title,
      description: data.description,
      source: data.source,
      content: data.content,
      url: lessonUrl,
    }, null, 2);
  }

  const content = data.content;
  const renderedSections: string[] = [];

  if (Array.isArray(content.sections)) {
    for (const [sIdx, section] of content.sections.entries()) {
      const secTitle = section.title || `قسم ${sIdx + 1}`;
      const hiddenNote = section.defaultHidden ? " (مخفي افتراضياً)" : "";
      const blockLines: string[] = [];

      if (Array.isArray(section.blocks)) {
        for (const block of section.blocks) {
          if (!block) continue;
          if (block.type === "markdown") {
            blockLines.push(block.body || "");
          } else if (block.type === "media") {
            blockLines.push(`[${block.kind || "media"}: ${block.url}${block.alt ? ` - ${block.alt}` : ""}]`);
          } else if (block.type === "question") {
            if (block.questionKind === "complete") {
              blockLines.push(`❓ سؤال إكمال: ${block.prompt}${block.explanation ? `\n   التفسير: ${block.explanation}` : ""}`);
            } else if (block.questionKind === "essay") {
              blockLines.push(`❓ سؤال مقالي: ${block.prompt}\n   الإجابة: ${block.modelAnswer || ""}${block.explanation ? `\n   التفسير: ${block.explanation}` : ""}`);
            } else {
              const opts = (block.options || []).map((o: string, i: number) => `    ${i}) ${o}`).join("\n");
              const correctIdx = Array.isArray(block.correctIndexes)
                ? block.correctIndexes.join(", ")
                : block.correctIndex != null ? block.correctIndex : "?";
              blockLines.push(`❓ سؤال اختياري: ${block.prompt}\n${opts}\n   الإجابة الصحيحة: ${correctIdx}${block.explanation ? `\n   التفسير: ${block.explanation}` : ""}`);
            }
          } else if (block.type === "quizRef") {
            blockLines.push(`[مرجع امتحان: id=${block.quizId}${block.title ? ` - ${block.title}` : ""}]`);
          } else if (block.type === "lesson-reference" || block.type === "lessonRef") {
            blockLines.push(`[مرجع درس: id=${block.lessonId}${block.title ? ` - ${block.title}` : ""}]`);
          } else if (block.type === "notebook-reference" || block.type === "notebookRef") {
            blockLines.push(`[مرجع دفتر: id=${block.notebookId}${block.title ? ` - ${block.title}` : ""}]`);
          } else if (block.type === "folder-reference" || block.type === "folderRef") {
            blockLines.push(`[مرجع مجلد: id=${block.folderId}${block.title ? ` - ${block.title}` : ""}]`);
          } else if (block.type === "course-reference" || block.type === "courseRef") {
            blockLines.push(`[مرجع مادة: id=${block.courseId}${block.title ? ` - ${block.title}` : ""}]`);
          }
        }
      } else if (typeof section.content === "string") {
        blockLines.push(section.content);
      }

      renderedSections.push(`### ${secTitle}${hiddenNote}\n\n${blockLines.join("\n\n")}`);
    }
  } else if (typeof content === "string") {
    renderedSections.push(content);
  }

  const body = renderedSections.length > 0 ? renderedSections.join("\n\n---\n\n") : "(لا يوجد محتوى في الأقسام)";
  return `# 📖 ${data.title}\n\n${data.description ? data.description + "\n\n" : ""}المصدر: ${data.source || "منصة بصمجي"}\nرابط الدرس: ${lessonUrl}\n\n${body}`;
}

const VIDEO_SB_BUCKET = "video-storyboards";
/** VIDEO_STORYBOARD_REMOTE=1: upload the storyboard(s) to a private bucket and return signed URLs (2 h) + sha256, so Claude downloads them with one short curl instead of retyping the JSON.
 *  The sandbox must be allowed to reach the Supabase host. Any failure returns {why} and the caller keeps the inline heredoc. Lessons here are public and non-protected, so nothing private is exposed. */
async function publishStoryboards(files: Record<string, unknown>): Promise<{ map?: Record<string, { url: string; sha256: string }>; why?: string }> {
  if (Deno.env.get("VIDEO_STORYBOARD_REMOTE") === "0") return {};   // on by default: an inline storyboard has to be retyped by the AI
  try {
    const st = supabase.storage;
    await st.createBucket(VIDEO_SB_BUCKET, { public: false }).catch(() => null);   // already exists: fine
    // housekeeping: folders are named <base36 time>-<random>; remove those older than 6 h
    const { data: dirs } = await st.from(VIDEO_SB_BUCKET).list("", { limit: 200 });
    for (const d of dirs || []) {
      const t = parseInt(String(d.name).split("-")[0], 36);
      if (Number.isFinite(t) && Date.now() - t > 6 * 3600_000) {
        const { data: fl } = await st.from(VIDEO_SB_BUCKET).list(d.name, { limit: 100 });
        if (fl?.length) await st.from(VIDEO_SB_BUCKET).remove(fl.map((f) => `${d.name}/${f.name}`));
      }
    }
    const dir = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`, map: Record<string, { url: string; sha256: string }> = {};
    for (const [name, sb] of Object.entries(files)) {
      const bytes = new TextEncoder().encode(JSON.stringify(sb));
      const up = await st.from(VIDEO_SB_BUCKET).upload(`${dir}/${name}`, bytes, { contentType: "application/json", upsert: true });
      if (up.error) throw up.error;
      const { data, error } = await st.from(VIDEO_SB_BUCKET).createSignedUrl(`${dir}/${name}`, 7200);
      if (error || !data?.signedUrl) throw error || new Error("no signed url");
      const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      map[name] = { url: data.signedUrl, sha256: Array.from(h).map((b) => b.toString(16).padStart(2, "0")).join("") };
    }
    return { map };
  } catch (e) { return { why: `storyboard upload failed (${(e as any)?.message || e}); the storyboard is written inline instead.` }; }
}

function buildVoiceScriptsResponse(data: any, opts: any, format: "txt" | "segments", pronMap: Record<string, string>): Response {
  const all = buildAllStoryboards(data, opts, (katex as any).__parse);
  if (all.error === "empty") {
    return new Response(JSON.stringify({ error: "empty", message: "لا توجد أقسام في هذا الدرس." }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  if (all.error || !all.storyboards?.length) {
    return new Response(JSON.stringify({ error: "build_failed", message: all.error || "Failed to build voice script." }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  const sbs = all.storyboards;
  const parts = sbs.map((sb) => {
    const segs = voiceSegments(sb);
    const totalSec = segs.reduce((a, s) => a + s.sec, 0);
    return {
      part: sb.part.i,
      filename: `part${sb.part.i}.txt`,
      segmentCount: segs.length,
      estimatedMinutes: Math.round(totalSec / 6) / 10,
      text: format === "segments" ? formatVoiceScript(sb, "segments") : voiceScriptBody(sb),
      raw: formatVoiceScript(sb, format),
    };
  });
  const totalMinutes = Math.round(parts.reduce((a, p) => a + p.estimatedMinutes, 0) * 10) / 10;
  return new Response(
    JSON.stringify({
      lessonId: data.id || "",
      slug: data.slug || null,
      title: data.title,
      language: sbs[0].lesson.lang,
      mathLang: opts.mathLang,
      partCount: parts.length,
      totalMinutes,
      pronounce: pronMap,
      parts,
    }),
    { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

async function handleVoiceScriptsPostRequest(req: Request, clientIp: string): Promise<Response> {
  const rl = checkRateLimit("voice-scripts", clientIp, 30, 60_000);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({ error: "rate_limited", message: `Rate limit exceeded. Retry after ${rl.retryAfterSec}s.` }),
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec), "Content-Type": "application/json" } },
    );
  }
  let body: any = null;
  try { body = await req.json(); } catch { body = null; }
  if (!body || !body.content || !Array.isArray(body.content.sections) || !body.content.sections.length) {
    return new Response(
      JSON.stringify({ error: "empty", message: "لا توجد أقسام في هذا الدرس." }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
  const language = typeof body.language === "string" && body.language.trim() ? body.language.trim() : "auto";
  const mathLang = body.mathLang === "ar" ? "ar" : "en";
  const includeHidden = body.includeHidden !== false;
  const format = body.format === "segments" ? "segments" : "txt";
  const pron = cleanPronounce(body.pronounce);
  const data = {
    id: String(body.id || "user-lesson").slice(0, 120),
    slug: null,
    title: String(body.title || "درس بدون عنوان").slice(0, 300),
    description: typeof body.description === "string" ? body.description.slice(0, 4000) : "",
    content: body.content,
    password_protected: false,
  };
  const opts = {
    part: 1,
    lessonType: "auto",
    language,
    mathLang,
    includeHidden,
    quality: "720p30",
    backend: "chromium",
    voice: "external",
    pronounce: pron.map,
    courseName: "",
    url: "",
  };
  return buildVoiceScriptsResponse(data, opts, format, pron.map);
}

async function handleVoiceScriptsRequest(lessonIdRaw: string, url: URL, clientIp: string): Promise<Response> {
  const rl = checkRateLimit("voice-scripts", clientIp, 30, 60_000);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({ error: "rate_limited", message: `Rate limit exceeded. Retry after ${rl.retryAfterSec}s.` }),
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec), "Content-Type": "application/json" } },
    );
  }
  let lessonId = "";
  try { lessonId = decodeURIComponent(lessonIdRaw).trim(); } catch { lessonId = lessonIdRaw.trim(); }
  if (!lessonId) {
    return new Response(JSON.stringify({ error: "missing_id", message: "Lesson id is required." }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  const { data, error } = await fetchLessonRow(lessonId, "id, slug, title, description, content, password_protected, course_id");
  if (error || !data) {
    return new Response(JSON.stringify({ error: "not_found", message: "لم يتم العثور على الدرس." }), { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  if (data.password_protected) {
    return new Response(JSON.stringify({ error: "protected", message: "هذا الدرس محمي بكلمة مرور ولا يمكن استخراج سكريبت فيديو منه." }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  if (!data.content) {
    return new Response(JSON.stringify({ error: "empty", message: "لا يوجد محتوى متاح لهذا الدرس." }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
  let courseName = "";
  if (data.course_id) {
    const { data: c } = await supabase.from("courses").select("name").eq("id", data.course_id).maybeSingle();
    courseName = c?.name || "";
  }
  const q = url.searchParams;
  const language = q.get("language") || "auto";
  const mathLang = q.get("mathLang") === "ar" ? "ar" : "en";
  const includeHidden = q.get("includeHidden") !== "false";
  const format = q.get("format") === "segments" ? "segments" : "txt";
  let rawPronounce: unknown = undefined;
  const pronParam = q.get("pronounce");
  if (pronParam) {
    try { rawPronounce = JSON.parse(pronParam); } catch { rawPronounce = undefined; }
  }
  const pron = cleanPronounce(rawPronounce);
  const opts = {
    part: 1,
    lessonType: "auto",
    language,
    mathLang,
    includeHidden,
    quality: "720p30",
    backend: "chromium",
    voice: "external",
    pronounce: pron.map,
    courseName,
    url: `https://basmagi-quiz.vercel.app/lesson/${data.slug || data.id}`,
  };
  return buildVoiceScriptsResponse(data, opts, format, pron.map);
}

async function handleCreateLessonVideo(args: any) {
  const lessonId = String(args?.lessonId || "").trim();
  if (!lessonId) return "الرجاء تحديد معرف الدرس (lessonId).";
  const { data, error } = await fetchLessonRow(lessonId, "id, slug, title, description, content, password_protected, course_id, created_by, question_count");
  if (error || !data) return `لم يتم العثور على الدرس بالمعرف "${lessonId}".`;
  const url = `https://basmagi-quiz.vercel.app/lesson/${data.slug || data.id}`;
  if (data.password_protected) return `# ${data.title}\n\n⚠️ هذا الدرس محمي بكلمة مرور ولا يمكن إنشاء فيديو منه.\nرابط الدرس: ${url}`;
  if (!data.content) return `# ${data.title}\n\nلا يوجد محتوى متاح لهذا الدرس.\nرابط الدرس: ${url}`;
  let courseName = "";
  if (data.course_id) {
    const { data: c } = await supabase.from("courses").select("name").eq("id", data.course_id).maybeSingle();
    courseName = c?.name || "";
  }
  const warnings: string[] = [];
  // creator credit "@handle" (admin_users.handle, nullable): any problem -> no credit, silently
  let creatorHandle: string | null = null;
  const yt = cleanYoutube(args || {});
  if ((yt.enabled || yt.intro || yt.outro) && (data as any).created_by) {
    try {
      const { data: a, error: ae } = await supabase.from("admin_users").select("handle").eq("id", (data as any).created_by).maybeSingle();
      if (!ae) creatorHandle = cleanHandle(a?.handle);
    } catch { /* no credit */ }
  }
  const youtube = { ...yt, creatorHandle, questionCount: Math.max(0, Math.floor(Number((data as any).question_count) || 0)) };
  const bg = cleanBgImages(args?.bgImages);
  if (bg.dropped.length) warnings.push(`bgImages ignored for: ${bg.dropped.join(", ")} (only raw.githubusercontent.com png/jpg/webp URLs keyed by a style name are allowed).`);
  const pron = cleanPronounce(args?.pronounce);
  if (pron.dropped.length) warnings.push(`pronounce ignored for: ${pron.dropped.join(", ")} (keys are identifier-like words, values plain words, at most 60 entries).`);
  const opts = {
    bgImages: bg.map, part: Number(args?.part) || 1, lessonType: args?.lessonType, language: args?.language, mathLang: args?.mathLang,
    includeHidden: args?.includeHidden, quality: args?.quality, backend: args?.backend === "manim" ? "manim" : "chromium",
    writing: args?.writing, pronounce: pron.map, voice: String(args?.voice || "offline"), audioBase: Deno.env.get("VIDEO_AUDIO_BASE") || "", audioExt: Deno.env.get("VIDEO_AUDIO_EXT") || "mp3",
    courseName, url, youtube,
  };
  if (args?.voice_script === true && args?.all_parts === true) {
    const fmt = args?.voice_script_format === "txt" ? "txt" : "segments";
    const all = buildAllStoryboards(data, opts, (katex as any).__parse);
    if (all.error === "empty") return `# ${data.title}\n\nلا توجد أقسام في هذا الدرس.\nرابط الدرس: ${url}`;
    if (all.error || !all.storyboards?.length) return `تعذر إنشاء الفيديو: ${all.error || "empty"}`;
    return all.storyboards.map((sb) => formatVoiceScript(sb, fmt)).join("\n\n---\n\n");
  }
  if (args?.all_parts === true && args?.voice_script !== true) {
    const all = buildAllStoryboards(data, opts, (katex as any).__parse);
    if (all.error === "empty") return `# ${data.title}\n\nلا توجد أقسام في هذا الدرس.\nرابط الدرس: ${url}`;
    if (all.error || !all.storyboards?.length) return `تعذر إنشاء الفيديو: ${all.error || "empty"}`;
    const sbs = all.storyboards;
    const n = sbs.length;
    const first = sbs[0];
    if (n > 1) {
      let why = allPartsBlocker(n, first.voice, sbs.reduce((a, sb) => a + JSON.stringify(sb).length, 0));
      if (!why) {
        const kit = args?.include_kit === false ? null : KIT_FILES;
        const src = { base: Deno.env.get("VIDEO_KIT_BASE") || "", hashes: KIT_HASHES, version: KIT_VERSION, inline: args?.kit_inline === true };
        const pub = args?.storyboard_inline === true ? {} : await publishStoryboards(Object.fromEntries(sbs.map((sb, k) => [`storyboard_${k + 1}.json`, sb])));
        if (pub.why) warnings.push(pub.why);
        return formatAllPartsResult(sbs, kit, [...warnings, ...(all.warnings || [])], { ...src, storyboards: pub.map });
      }
      warnings.push(why);
    }
    const reqPart = Math.max(1, Math.min(n, Number(args?.part) || 1));
    const sb = sbs[reqPart - 1];
    const kit = args?.include_kit === false ? null : KIT_FILES;
    const src = { base: Deno.env.get("VIDEO_KIT_BASE") || "", hashes: KIT_HASHES, version: KIT_VERSION, inline: args?.kit_inline === true };
    const pub1 = args?.storyboard_inline === true ? {} : await publishStoryboards({ "storyboard.json": sb });
    if (pub1.why) warnings.push(pub1.why);
    return formatVideoResult(sb, kit, [...warnings, ...(all.warnings || [])], { ...src, storyboards: pub1.map });
  }
  const r = buildStoryboard(data, opts, (katex as any).__parse);
  if (r.error === "empty") return `# ${data.title}\n\nلا توجد أقسام في هذا الدرس.\nرابط الدرس: ${url}`;
  if (r.error) return `تعذر إنشاء الفيديو: ${r.error}`;
  if (args?.voice_script === true) {
    const fmt = args?.voice_script_format === "txt" ? "txt" : "segments";
    return formatVoiceScript(r.storyboard, fmt);
  }
  const kit = args?.include_kit === false ? null : KIT_FILES;
  const src = { base: Deno.env.get("VIDEO_KIT_BASE") || "", hashes: KIT_HASHES, version: KIT_VERSION, inline: args?.kit_inline === true };
  const pub1 = args?.storyboard_inline === true ? {} : await publishStoryboards({ "storyboard.json": r.storyboard });
  if (pub1.why) warnings.push(pub1.why);
  return formatVideoResult(r.storyboard, kit, [...warnings, ...(r.warnings || [])], { ...src, storyboards: pub1.map });
}

async function handleListRecentContent(args: { limit?: number; type?: string }) {
  const cap = Math.min(Math.max(1, args?.limit || 15), 50);
  const type = args?.type || "all";
  const output: string[] = ["# أحدث المحتويات المضافة في منصة بصمجي:"];

  if (type === "all" || type === "quizzes") {
    const { data: quizzes } = await supabase
      .from("quizzes")
      .select("id, data, created_at")
      .is("password", null)
      .order("created_at", { ascending: false })
      .limit(cap);

    if (quizzes && quizzes.length > 0) {
      const lines = quizzes.map((q: any) => {
        const m = q.data?.meta || {};
        const id = m.id || q.id;
        const title = m.title || "امتحان بدون عنوان";
        const date = q.created_at ? new Date(q.created_at).toLocaleDateString("ar-EG") : "";
        return `- 📝 ${title} (${q.data?.questions?.length || 0} أسئلة) ${date ? `[${date}]` : ""}\n  id: ${id} — https://basmagi-quiz.vercel.app/quiz/${id}`;
      });
      output.push(`## أحدث الامتحانات:\n${lines.join("\n")}`);
    }
  }

  if (type === "all" || type === "lessons") {
    const { data: lessons } = await supabase
      .from("lesson_public")
      .select("id, slug, title, created_at, section_count, password_protected")
      .order("created_at", { ascending: false })
      .limit(cap);

    if (lessons && lessons.length > 0) {
      const lines = lessons.map((l: any) => {
        const lock = l.password_protected ? " 🔒" : "";
        const date = l.created_at ? new Date(l.created_at).toLocaleDateString("ar-EG") : "";
        return `- 📖 ${l.title}${lock} (${l.section_count || 0} أقسام) ${date ? `[${date}]` : ""}\n  id: ${l.id} — https://basmagi-quiz.vercel.app/lesson/${l.slug || l.id}`;
      });
      output.push(`## أحدث الدروس:\n${lines.join("\n")}`);
    }
  }

  if (type === "all" || type === "notebooks") {
    const { data: notebooks } = await supabase
      .from("notebook_public")
      .select("id, slug, title, runtime, created_at, cell_count")
      .order("created_at", { ascending: false })
      .limit(cap);

    if (notebooks && notebooks.length > 0) {
      const lines = notebooks.map((n: any) => {
        const date = n.created_at ? new Date(n.created_at).toLocaleDateString("ar-EG") : "";
        return `- 💻 ${n.title} (${n.runtime}، ${n.cell_count || 0} خلايا) ${date ? `[${date}]` : ""}\n  id: ${n.id} — https://basmagi-quiz.vercel.app/notebook/${encodeURIComponent(n.slug || n.id)}`;
      });
      output.push(`## أحدث الدفاتر:\n${lines.join("\n")}`);
    }
  }

  return output.join("\n\n");
}

async function handleGetPlatformStats() {
  const [coursesCount, foldersCount, quizzesCount, lessonsCount, notebooksCount, collegesCount] = await Promise.all([
    supabase.from("courses").select("*", { count: "exact", head: true }),
    supabase.from("folders").select("*", { count: "exact", head: true }),
    supabase.from("quizzes").select("*", { count: "exact", head: true }).is("password", null),
    supabase.from("lesson_public").select("*", { count: "exact", head: true }),
    supabase.from("notebook_public").select("*", { count: "exact", head: true }),
    supabase.from("colleges").select("*", { count: "exact", head: true }),
  ]);

  return `# 📊 إحصائيات منصة بصمجي التعليمية:
- 🎓 إجمالي المواد الدراسية: ${coursesCount.count ?? "غير متوفر"}
- 📁 إجمالي المجلدات: ${foldersCount.count ?? "غير متوفر"}
- 📝 إجمالي الامتحانات العامة: ${quizzesCount.count ?? "غير متوفر"}
- 📖 إجمالي الدروس العامة: ${lessonsCount.count ?? "غير متوفر"}
- 💻 إجمالي الدفاتر التفاعلية العامة: ${notebooksCount.count ?? "غير متوفر"}
- 🏛️ إجمالي الكليات والمؤسسات: ${collegesCount.count ?? "غير متوفر"}

المنصة مجانية ومفتوحة لجميع الطلاب والمعلمين: https://basmagi-quiz.vercel.app`;
}

function handleGetPrompts(args: { name: string }) {
  return formatPromptsText(args?.name);
}

function formatIssues(what: string, v: { errors: string[]; warnings: string[] }) {
  const lines: string[] = [];
  if (v.errors.length) lines.push(`❌ لم يُحفظ شيء — ${what} يحتوي على ${v.errors.length} خطأ. صحّحها وأعد الاستدعاء:\n` + v.errors.map((e) => `  - ${e}`).join("\n"));
  if (v.warnings.length) lines.push(`⚠️ تنبيهات:\n` + v.warnings.map((w) => `  - ${w}`).join("\n"));
  return lines.join("\n\n");
}

function base64Link(kind: "quiz" | "lesson" | "notebook", data: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const binary = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  const b64 = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_");
  return `${SITE}/create-${kind}#data=base64,${b64}`;
}

// Stores the validated payload and returns the short link (or a base64 fallback).
async function saveDraft(kind: "quiz" | "lesson" | "notebook", data: unknown): Promise<{ url: string; short: boolean }> {
  try {
    const nowIso = new Date().toISOString();
    await supabase.from("import_drafts").delete().lt("expires_at", nowIso); // opportunistic cleanup
    await purgeDraftAssets(); // …and of their temporary files
    const { count } = await supabase.from("import_drafts").select("*", { count: "exact", head: true });
    if ((count ?? 0) > 5000) throw new Error("draft store is full");
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = makeDraftCode();
      const { error } = await supabase.from("import_drafts").insert({
        code, kind, payload: data,
        expires_at: new Date(Date.now() + DRAFT_TTL_HOURS * 3600_000).toISOString(),
      });
      if (!error) return { url: draftUrl(kind, code), short: true };
      if (error.code !== "23505") throw error; // 23505 = code collision → retry
    }
  } catch (_) { /* fall through */ }
  return { url: base64Link(kind, data), short: false };
}

const NOTEBOOK_NOTE: Record<string, string> = { matlab: "ملاحظة: يعمل الدفتر داخل متصفح المتعلم فقط (مفسّر تعليمي بأسلوب MATLAB وليس MATLAB الأصلي)، ولا يُحفظ عمل المتعلم على الخادم.", cpp: "ملاحظة: يُرسل كود C++ إلى مترجم عبر الإنترنت لتشغيله ولا يُخزّن؛ يتطلب الإنترنت، بينما يبقى عمل الدفتر على جهاز المتعلم." };

async function fetchNotebook(ref: string) {
  const id = String(ref || "").trim();
  const slug = decodeURIComponent(id.match(/\/notebook\/([^/?#]+)/)?.[1] || id);
  if (!slug) return null;
  // Only the public view is read: unavailable/non-public data is never returned.
  let req: any = supabase.from("notebook_public")
    .select("id, slug, title, description, source, runtime, content, cell_count");
  req = isUuid(slug) ? req.eq("id", slug) : req.eq("slug", slug);
  const { data, error } = await req.maybeSingle();
  if (error || !data) return null;
  return data;
}

// ── YouTube: import links (all users) and published read tools ─────────────
// The helpers below stay small: payload building and text live in the shared
// youtube-mcp-model.js; this part only talks to YouTube and to Supabase.
const YT_SITE = "https://basmagi-quiz.vercel.app";
const PUBLISHED_COLS = "id, kind, youtube_id, playlist_id, title, channel_title, description, duration_seconds, item_count, total_count, partial, items";
const PUBLISHED_COLS_LITE = "id, kind, youtube_id, playlist_id, title, channel_title, item_count, total_count, partial";

async function ytGet(path: string, params: Record<string, string>): Promise<any> {
  const key = Deno.env.get("YOUTUBE_DATA_API_KEY") || "";
  if (!key) throw new Error("YOUTUBE_NOT_CONFIGURED");
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key })}`);
  if (!res.ok) throw new Error(`YOUTUBE_HTTP_${res.status}`);
  return res.json();
}

/** Stores a YouTube draft (no fallback link: the payload must be saved). */
async function saveYoutubeDraft(kind: "youtube_video" | "youtube_playlist", data: unknown): Promise<string> {
  await supabase.from("import_drafts").delete().lt("expires_at", new Date().toISOString());
  await purgeDraftAssets();
  const { count } = await supabase.from("import_drafts").select("*", { count: "exact", head: true });
  if ((count ?? 0) > 5000) throw new Error("YOUTUBE_DRAFT_STORE_FULL");
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = makeDraftCode();
    const { error } = await supabase.from("import_drafts").insert({
      code, kind, payload: data,
      expires_at: new Date(Date.now() + DRAFT_TTL_HOURS * 3600_000).toISOString(),
    });
    if (!error) return `${YT_SITE}/my-content?draft=${code}`;
    if (error.code !== "23505") throw new Error("YOUTUBE_DRAFT_SAVE_FAILED"); // 23505 = code collision → retry
  }
  throw new Error("YOUTUBE_DRAFT_SAVE_FAILED");
}

function ytErrorText(err: any): string {
  const msg = String(err?.message || err);
  if (msg === "YOUTUBE_NOT_CONFIGURED") return "خدمة يوتيوب غير مُفعّلة على الخادم حالياً.";
  if (msg === "YOUTUBE_DRAFT_STORE_FULL") return "مخزن المسودات ممتلئ مؤقتاً. حاول لاحقاً.";
  if (msg === "YOUTUBE_DRAFT_SAVE_FAILED") return "تعذّر حفظ مسودة يوتيوب مؤقتاً. حاول مرة أخرى.";
  if (msg.startsWith("YOUTUBE_HTTP_429")) return "تم تجاوز حصة يوتيوب اليومية. حاول لاحقاً.";
  if (!msg.startsWith("YOUTUBE_HTTP_")) return msg; // validation messages from youtube-mcp-model.js are already user-facing
  return "تعذّر الاتصال بيوتيوب. حاول مرة أخرى بعد قليل.";
}

async function handleCreateYoutubeImportLink(args: { url?: string }) {
  const parsed = parseYoutubeInput(String(args?.url || ""));
  if (parsed.kind === "invalid") return "الرابط غير صالح. أرسل رابط فيديو أو قائمة تشغيل من يوتيوب.";
  try {
    if (parsed.kind === "video") {
      const data = await ytGet("videos", { part: "snippet,contentDetails,status", id: parsed.videoId });
      const item = data.items?.[0];
      if (!item) return "هذا الفيديو غير متاح (محذوف أو خاص أو غير موجود).";
      const payload = videoImportPayload(item);
      const url = await saveYoutubeDraft("youtube_video", payload);
      return `رابط إضافة الفيديو «${payload.meta.title}» إلى «محتواي» (صالح 72 ساعة، بدون تسجيل دخول):\n${url}\n\nعند فتحه يُحفظ الفيديو مباشرة في «محتواي» داخل المتصفح.`;
    }
    const meta = await ytGet("playlists", { part: "snippet,contentDetails", id: parsed.playlistId });
    const plist = meta.items?.[0];
    if (!plist) return "لم يتم العثور على قائمة التشغيل.";
    const rows: any[] = [];
    let token = "";
    do {
      const page: any = await ytGet("playlistItems", {
        part: "snippet,contentDetails", playlistId: parsed.playlistId, maxResults: "50",
        ...(token ? { pageToken: token } : {}),
      });
      for (const it of page.items || []) {
        const videoId = it.contentDetails?.videoId || "";
        const title = it.snippet?.title || "";
        const unavailable = !isValidVideoId(videoId) || title === "Deleted video" || title === "Private video";
        rows.push({
          videoId: unavailable ? "" : videoId,
          title: unavailable ? "" : title,
          thumbnailUrl: unavailable ? "" : pickThumbnail(it.snippet?.thumbnails),
          unavailable,
        });
      }
      token = page.nextPageToken || "";
    } while (token && rows.length < YOUTUBE_LIMITS.playlistItemsMax);

    const ids = rows.filter((r) => !r.unavailable).slice(0, YOUTUBE_LIMITS.playlistItemsMax).map((r) => r.videoId);
    const durations = new Map<string, number | null>();
    for (let i = 0; i < ids.length; i += YOUTUBE_LIMITS.detailBatchMax) {
      const d: any = await ytGet("videos", { part: "contentDetails", id: ids.slice(i, i + YOUTUBE_LIMITS.detailBatchMax).join(",") });
      for (const v of d.items || []) durations.set(v.id, parseIsoDuration(v.contentDetails?.duration));
    }
    const payload = playlistImportPayload({ playlist: plist, items: rows, durations });
    const url = await saveYoutubeDraft("youtube_playlist", payload);
    return `رابط إضافة قائمة التشغيل «${payload.playlist.title}» إلى «محتواي» (صالح 72 ساعة، بدون تسجيل دخول):\n${url}\n\nتُحفظ القائمة كبطاقة واحدة (حتى ${YOUTUBE_LIMITS.playlistItemsMax} فيديو) عند فتح الرابط.`;
  } catch (err) {
    return ytErrorText(err);
  }
}

function clampLimit(limit: unknown): number {
  const n = Number(limit);
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), 25) : 10;
}

async function handleSearchYoutubePublished(args: { query?: string; kind?: string; limit?: number }) {
  const q = escapePostgrestLike(args?.query, 100);
  if (!q) return "الرجاء كتابة كلمة للبحث (query).";
  let req: any = supabase.from("youtube_public").select(PUBLISHED_COLS_LITE)
    .eq("is_published", true).ilike("title", `%${q}%`).limit(clampLimit(args?.limit));
  if (args?.kind === "video" || args?.kind === "playlist") req = req.eq("kind", args.kind);
  const { data, error } = await req;
  if (error) return "تعذّر البحث في المحتوى المنشور حالياً.";
  return formatPublishedList(data || [], `نتائج البحث عن «${q}»`);
}

async function handleGetYoutubePublished(args: { id?: string; url?: string }) {
  const ref = String(args?.url || args?.id || "").trim();
  if (!ref) return "الرجاء تحديد المعرّف (id) أو الرابط (url).";
  const parsed = parseYoutubeInput(ref);
  let req: any = supabase.from("youtube_public").select(PUBLISHED_COLS).eq("is_published", true);
  if (parsed.kind === "video") req = req.eq("kind", "video").eq("youtube_id", parsed.videoId);
  else if (parsed.kind === "playlist") req = req.eq("kind", "playlist").eq("playlist_id", parsed.playlistId);
  else if (isUuid(ref)) req = req.eq("id", ref);
  else return "لم يتم العثور على محتوى منشور بهذا المعرّف أو الرابط.";
  const { data, error } = await req.maybeSingle();
  if (error || !data) return "لم يتم العثور على محتوى منشور بهذا المعرّف أو الرابط.";
  return formatPublishedDetail(data);
}

async function handleListRecentYoutubePublished(args: { kind?: string; limit?: number }) {
  let req: any = supabase.from("youtube_public").select(PUBLISHED_COLS_LITE)
    .eq("is_published", true).order("created_at", { ascending: false }).limit(clampLimit(args?.limit));
  if (args?.kind === "video" || args?.kind === "playlist") req = req.eq("kind", args.kind);
  const { data, error } = await req;
  if (error) return "تعذّر تحميل المحتوى المنشور حالياً.";
  return formatPublishedList(data || [], "أحدث المحتوى المنشور من يوتيوب");
}

async function handleGetNotebook(args: { notebookId: string; format?: string }, defaultFormat: "text" | "metadata" = "text") {
  if (!String(args?.notebookId || "").trim()) return "الرجاء تحديد معرف الدفتر (notebookId).";
  const fmt = args?.format || defaultFormat;
  if (fmt === "metadata") {
    const d = await fetchNotebook(args.notebookId);
    if (!d) return `لم يتم العثور على الدفتر بالمعرف "${args.notebookId}".`;
    return `# 💻 ${d.title}\n\n${d.description || ""}\n\nالمصدر: ${d.source || "منصة بصمجي"}\nبيئة التشغيل: ${d.runtime}\nعدد الخلايا: ${d.cell_count ?? "غير محدد"}\n\n${NOTEBOOK_NOTE[d.runtime] || NOTEBOOK_NOTE.matlab}\n💡 للمحتوى الكامل استخدم get_notebook مع format="text".\nرابط الدفتر: https://basmagi-quiz.vercel.app/notebook/${encodeURIComponent(d.slug || d.id)}`;
  }
  return handleGetNotebookContent({ notebookId: args.notebookId, format: fmt });
}

async function handleGetNotebookContent(args: { notebookId: string; format?: string }) {
  if (!String(args?.notebookId || "").trim()) return "الرجاء تحديد معرف الدفتر (notebookId).";
  const d = await fetchNotebook(args.notebookId);
  if (!d) return `لم يتم العثور على الدفتر بالمعرف "${args.notebookId}".`;
  const url = `https://basmagi-quiz.vercel.app/notebook/${encodeURIComponent(d.slug || d.id)}`;
  if (!d.content?.cells) return `# ${d.title}\n\nلا يوجد محتوى متاح لهذا الدفتر.\nرابط الدفتر: ${url}`;
  if (args?.format === "outline") return outlineNotebook({ ...d, cells: d.content.cells });
  if (args?.format === "json") {
    return JSON.stringify({ id: d.id, slug: d.slug, title: d.title, description: d.description, source: d.source, runtime: d.runtime, url, content: d.content }, null, 2);
  }
  const body = d.content.cells.map((c: any) => {
    if (c.type !== "code") return c.source;
    const code = `\`\`\`${d.runtime === "rust" ? "rust" : d.runtime === "cpp" ? "cpp" : d.runtime === "python" ? "python" : "matlab"}\n${c.source}\n\`\`\``;
    const ch = c.challenge;
    if (!ch) return code;
    return [`🏁 تحدي برمجي (التقييم على الناتج فقط · matchMode=${ch.matchMode || "trimmed"})`, code, `الناتج المتوقع:\n\`\`\`text\n${ch.expectedOutput}\n\`\`\``,
      ch.testStdin ? `مدخلات الاختبار:\n\`\`\`text\n${ch.testStdin}\n\`\`\`` : "", ch.hint ? `تلميح: ${ch.hint}` : "",
      ch.solution ? `الحل النموذجي:\n\`\`\`${d.runtime === "rust" ? "rust" : d.runtime === "cpp" ? "cpp" : d.runtime === "python" ? "python" : "matlab"}\n${ch.solution}\n\`\`\`` : ""].filter(Boolean).join("\n\n");
  }).join("\n\n");
  return `# 💻 ${d.title}\n\n${d.description ? d.description + "\n\n" : ""}بيئة التشغيل: ${d.runtime}\nرابط الدفتر: ${url}\n\n${body}`;
}

async function handleCreateNotebookImportLink(args: any) {
  const v = validateNotebook(args);
  if (!v.ok) return formatIssues("الدفتر", v);
  if (args?.dry_run) return [`✅ (تجربة فقط — لم يُحفظ شيء) الدفتر صالح: ${JSON.stringify(v.stats)}`, formatIssues("الدفتر", v)].filter(Boolean).join("\n\n");
  const { url, short } = await saveDraft("notebook", v.data);
  const s = v.stats!;
  const head = `✅ تم التحقق من الدفتر: ${s.cells} خلية (كود ${s.code} · نص ${s.markdown}${s.challenges ? ` · تحديات ${s.challenges}` : ""}).`;
  const how = short
    ? `🔗 رابط قصير صالح ${DRAFT_TTL_HOURS} ساعة (بلا تسجيل دخول). عند فتحه يُحفظ الدفتر مباشرة في «محتواي» ويظهر مميّزاً بشارة «جديد» (بدون مراجعة مشرف):\n${url}`
    : `🔗 تعذّر إنشاء رابط قصير فاستُخدم رابط الاستيراد الطويل (انسخه كاملاً دون تعديل):\n${url}`;
  return [head, how, formatIssues("الدفتر", v)].filter(Boolean).join("\n\n");
}

async function handleCreateQuizImportLink(args: any) {
  const v = validateQuiz(args);
  if (!v.ok) return formatIssues("الامتحان", v);
  if (args?.dry_run) return [`✅ (تجربة فقط — لم يُحفظ شيء) الامتحان صالح: ${JSON.stringify(v.stats)}`, formatIssues("الامتحان", v)].filter(Boolean).join("\n\n");
  const { url, short } = await saveDraft("quiz", v.data);
  const s = v.stats!;
  const head = `✅ تم التحقق من الامتحان: ${s.questions} سؤال (اختيار فردي ${s.mcq} · متعدد ${s.multiSelect} · مقالي ${s.essay}${s.complete ? ` · إكمال ${s.complete}` : ""}).`;
  const how = short
    ? `🔗 رابط قصير صالح ${DRAFT_TTL_HOURS} ساعة (بلا تسجيل دخول). عند فتحه يُحفظ الامتحان مباشرة في «محتواي» ويظهر مميّزاً بشارة «جديد»:\n${url}`
    : `🔗 تعذّر إنشاء رابط قصير فاستُخدم رابط الاستيراد الطويل (انسخه كاملاً دون تعديل):\n${url}`;
  return [head, how, formatIssues("الامتحان", v)].filter(Boolean).join("\n\n");
}

async function handleCreateLessonImportLink(args: any) {
  const v = validateLesson(args);
  if (!v.ok) return formatIssues("الدرس", v);
  if (args?.dry_run) return [`✅ (تجربة فقط — لم يُحفظ شيء) الدرس صالح: ${JSON.stringify(v.stats)}`, formatIssues("الدرس", v)].filter(Boolean).join("\n\n");
  const { url, short } = await saveDraft("lesson", v.data);
  const s = v.stats!;
  const head = `✅ تم التحقق من الدرس: ${s.sections} قسم، ${s.blocks} عنصر، ${s.questions} سؤال.`;
  const how = short
    ? `🔗 رابط قصير صالح ${DRAFT_TTL_HOURS} ساعة (بلا تسجيل دخول). عند فتحه يُحفظ الدرس مباشرة في «محتواي» ويظهر مميّزاً بشارة «جديد»:\n${url}`
    : `🔗 تعذّر إنشاء رابط قصير فاستُخدم رابط الاستيراد الطويل (انسخه كاملاً دون تعديل):\n${url}`;
  return [head, how, formatIssues("الدرس", v)].filter(Boolean).join("\n\n");
}


function extractCode(raw: string): string {
  const m = String(raw || "").match(/draft=([2-9a-hj-km-np-z]{10})/i) || String(raw || "").trim().match(/^([2-9a-hj-km-np-z]{10})$/i);
  return m ? m[1].toLowerCase() : "";
}

async function loadDraft(code: string) {
  const { data, error } = await supabase.from("import_drafts").select("kind, payload, expires_at").eq("code", code).maybeSingle();
  if (error || !data || new Date(data.expires_at).getTime() < Date.now()) return null;
  return data as { kind: DraftKind; payload: any; expires_at: string };
}

const NO_DRAFT = "❌ المسودة غير موجودة أو انتهت صلاحيتها (72 ساعة). أنشئ مسودة جديدة بـ create_*_import_link أو clone_to_draft.";

async function handleGetImportDraft(args: { code: string; format?: string }) {
  const code = extractCode(args?.code);
  if (!code) return "الرجاء تمرير كود المسودة (10 أحرف) أو رابطها الكامل.";
  const d = await loadDraft(code);
  if (!d) return NO_DRAFT;
  const link = draftUrl(d.kind, code);
  if (args?.format === "json") return JSON.stringify({ kind: d.kind, link, expires_at: d.expires_at, content: d.payload }, null, 2);
  const label = d.kind === "quiz" ? "امتحان"
    : d.kind === "notebook" ? "دفتر"
    : d.kind === "youtube_video" ? "فيديو يوتيوب"
    : d.kind === "youtube_playlist" ? "قائمة تشغيل يوتيوب"
    : "درس";
  const outline = d.kind === "quiz" ? outlineQuiz(d.payload)
    : d.kind === "notebook" ? outlineNotebook(d.payload)
    : (d.kind === "youtube_video" || d.kind === "youtube_playlist") ? outlineYoutubeDraft(d.kind, d.payload)
    : outlineLesson(d.payload);
  return `# مسودة ${label} — ${link}\nتنتهي: ${d.expires_at}\n\n${outline}`;
}

async function handleUpdateImportDraft(args: { code: string; patch: any }) {
  const code = extractCode(args?.code);
  if (!code) return "الرجاء تمرير كود المسودة (10 أحرف) أو رابطها الكامل.";
  const d = await loadDraft(code);
  if (!d) return NO_DRAFT;
  if (d.kind === "youtube_video" || d.kind === "youtube_playlist") {
    return "❌ مسودات يوتيوب تُجلب من يوتيوب مباشرة ولا يمكن تعديلها.";
  }

  const res = applyDraftPatch(d.kind, d.payload, args?.patch);
  if (res.error) return `❌ لم يتغير شيء — ${res.error}`;
  const v: any = d.kind === "quiz" ? validateQuiz({ ...res.data.meta, questions: res.data.questions })
    : d.kind === "notebook" ? validateNotebook(res.data) : validateLesson(res.data);
  if (!v.ok) return formatIssues("المسودة بعد التعديل", v);

  const { error } = await supabase.from("import_drafts").update({
    payload: v.data,
    expires_at: new Date(Date.now() + DRAFT_TTL_HOURS * 3600_000).toISOString(),
  }).eq("code", code);
  if (error) return "❌ تعذّر حفظ التعديل، حاول مجدداً.";

  const link = draftUrl(d.kind, code);
  const stats = d.kind === "quiz" ? `${v.stats.questions} سؤال` : d.kind === "notebook" ? `${v.stats.cells} خلية` : `${v.stats.sections} قسم، ${v.stats.questions} سؤال`;
  return [
    `✅ تم تطبيق ${res.applied!.length} تعديل (${res.applied!.join("، ")}). المسودة الآن: ${stats}.`,
    `🔗 نفس الرابط (صلاحيته جُدّدت ${DRAFT_TTL_HOURS} ساعة) — التعديل يظهر عند فتح الرابط (إن كان المستخدم قد فتحه من قبل فقد أصبح العنصر في «محتواي» ولن يتأثر — أنشئ مسودة جديدة):\n${link}`,
    formatIssues("المسودة", v),
  ].filter(Boolean).join("\n\n");
}

async function handleCloneToDraft(args: { type: string; id: string }) {
  const id = String(args?.id || "").trim();
  if (!id) return "الرجاء تحديد id.";
  let input: any, kind: "quiz" | "lesson" | "notebook";
  if (args?.type === "quiz") {
    kind = "quiz";
    const m = id.match(/\/(?:quiz|q)\/([^/?#]+)/);
    const qd = await fetchQuizData(m ? decodeURIComponent(m[1]) : id);
    if (!qd) return `لم يتم العثور على امتحان عام بالمعرف "${id}" (أو أنه محمي بكلمة مرور).`;
    input = quizToDraftInput(qd);
  } else if (args?.type === "lesson") {
    kind = "lesson";
    const slug = decodeURIComponent(id.match(/\/lesson\/([^/?#]+)/)?.[1] || id);
    const { data, error } = await fetchLessonRow(
      slug,
      "title, description, source, content, password_protected",
    );
    if (error || !data) return `لم يتم العثور على الدرس "${id}".`;
    if (data.password_protected) return "هذا الدرس محمي بكلمة مرور ولا يمكن نسخه.";
    input = lessonToDraftInput(data);
  } else if (args?.type === "notebook") {
    kind = "notebook";
    const data = await fetchNotebook(id);
    if (!data) return `لم يتم العثور على الدفتر "${id}".`;
    input = notebookToDraftInput(data);
  } else return "type يجب أن يكون quiz أو lesson أو notebook.";

  const v: any = kind === "quiz" ? validateQuiz(input) : kind === "notebook" ? validateNotebook(input) : validateLesson(input);
  if (!v.ok) return `❌ المحتوى الأصلي لا يجتاز التحقق الحالي، لذا لم تُنشأ مسودة:\n${v.errors.map((e: string) => `  - ${e}`).join("\n")}`;
  const { url, short } = await saveDraft(kind, v.data);
  return [
    `✅ نُسخ ${kind === "quiz" ? "الامتحان" : kind === "notebook" ? "الدفتر" : "الدرس"} إلى مسودة جديدة (الأصل لم يتغيّر — MCP لا يعدّل الدفاتر المنشورة).`,
    short ? `🔗 ${url}` : `🔗 (رابط طويل) ${url}`,
    "عدّل بـ update_import_draft أو راجع المحتوى بـ get_import_draft.",
    "الملخص:\n" + (kind === "quiz" ? outlineQuiz(v.data) : kind === "notebook" ? outlineNotebook(v.data) : outlineLesson(v.data)),
    formatIssues("المسودة", v),
  ].filter(Boolean).join("\n\n");
}

function handleGetAuthoringGuide(args: { topic?: string }) {
  const topic = (args?.topic || "all").trim();
  if (topic === "all") return Object.values(AUTHORING_GUIDE).join("\n\n---\n\n");
  return AUTHORING_GUIDE[topic] || `topic غير معروف. المتاح: all, ${Object.keys(AUTHORING_GUIDE).join(", ")}`;
}

function handleGetCreatorInfo(args: { section?: string }) {
  const section = (args?.section || "all").trim();
  if (section === "all") return `# منصة إمتحانات بصمجي — المطوّر والمنصة\n\n` + Object.values(CREATOR_INFO).join("\n\n");
  return CREATOR_INFO[section] || `section غير معروف. المتاح: all, ${Object.keys(CREATOR_INFO).join(", ")}`;
}

// GET /draft/<code> → the stored payload (used by the creator pages).
async function handleDraftRequest(code: string, kind: string | null) {
  const json = (obj: unknown, status: number) =>
    new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } });
  if (!DRAFT_CODE_RE.test(code)) return json({ error: "invalid_code" }, 400);
  const { data, error } = await supabase.from("import_drafts").select("kind, payload, expires_at").eq("code", code).maybeSingle();
  if (error) return json({ error: "lookup_failed" }, 500);
  if (!data || new Date(data.expires_at).getTime() < Date.now()) return json({ error: "not_found_or_expired" }, 404);
  if (kind && data.kind !== kind) return json({ error: "wrong_kind", kind: data.kind }, 409);
  let assets: unknown[] = [];
  if (data.kind === "notebook") {
    const files = await listDraftAssets(code);
    if (files.length) {
      const { data: signed } = await supabase.storage.from(DRAFT_ASSET_BUCKET).createSignedUrls(files.map((f) => `${code}/${f.name}`), 3600);
      assets = files.map((f, i) => ({ path: f.name, size: f.size, mime: sanitizeAssetName(f.name).ok ? (sanitizeAssetName(f.name) as any).mime : "", url: signed?.[i]?.signedUrl || "" })).filter((a) => a.url);
    }
  }
  return json({ kind: data.kind, payload: data.payload, expires_at: data.expires_at, assets }, 200);
}

// ── Notebook draft workspace files (temporary Storage, expire with the draft) ──

type AssetResult = { ok: true; name: string; size: number } | { ok: false; error: string };

async function liveNotebookDraft(code: string): Promise<boolean> {
  if (!DRAFT_CODE_RE.test(code)) return false;
  const { data } = await supabase.from("import_drafts").select("kind, expires_at").eq("code", code).maybeSingle();
  return !!data && data.kind === "notebook" && new Date(data.expires_at).getTime() > Date.now();
}

async function listDraftAssets(code: string): Promise<{ name: string; size: number }[]> {
  const { data } = await supabase.from("storage_objects").select("path, size").eq("bucket", DRAFT_ASSET_BUCKET).like("path", `${code}/%`);
  return (data || []).map((r: any) => ({ name: String(r.path).slice(code.length + 1), size: Number(r.size) }));
}

async function storeDraftAsset(code: string, rawName: string, bytes: Uint8Array): Promise<AssetResult> {
  if (!(await liveNotebookDraft(code))) return { ok: false, error: "Draft not found, expired, or not a notebook draft." };
  const n = sanitizeAssetName(rawName);
  if (!n.ok) return n;
  if (bytes.length < 1) return { ok: false, error: DRAFT_REASONS.empty_file };
  if (bytes.length > DRAFT_ASSET_MAX_BYTES) return { ok: false, error: DRAFT_REASONS.file_too_large };
  if (sniffImageMime(bytes) !== n.mime) return { ok: false, error: `The file content is not a real ${n.mime} image.` };
  const path = `${code}/${n.name}`;
  await supabase.rpc("storage_release", { p_bucket: DRAFT_ASSET_BUCKET, p_paths: [path] }); // same name = replace
  await supabase.storage.from(DRAFT_ASSET_BUCKET).remove([path]);
  const { data: r, error } = await supabase.rpc("storage_reserve", { p_bucket: DRAFT_ASSET_BUCKET, p_path: path, p_size: bytes.length, p_kind: "draft", p_owner: "mcp" });
  if (error) return { ok: false, error: "Storage is temporarily unavailable." };
  if (!r.ok) return { ok: false, error: DRAFT_REASONS[r.reason] || "Could not reserve storage." };
  const up = await supabase.storage.from(DRAFT_ASSET_BUCKET).upload(path, bytes, { contentType: n.mime, upsert: true });
  if (up.error) {
    await supabase.rpc("storage_release", { p_bucket: DRAFT_ASSET_BUCKET, p_paths: [path] });
    return { ok: false, error: "Upload failed." };
  }
  return { ok: true, name: n.name, size: bytes.length };
}

async function assetSummary(code: string, added: AssetResult) {
  if (!added.ok) return `❌ ${added.error}`;
  const all = await listDraftAssets(code);
  const total = all.reduce((s, a) => s + a.size, 0);
  return `✅ ${added.name} (${Math.round(added.size / 1024)} KB) added to the draft workspace. Files now: ${all.map((a) => a.name).join(", ")} (${(total / 1048576).toFixed(1)} MB of 20 MB). They are temporary (expire with the draft) and are copied into the user's browser workspace when they open the link.`;
}

async function handleAddAssetB64(args: { code: string; filename: string; base64: string }) {
  const code = extractCode(args?.code);
  if (!code) return "الرجاء تمرير كود المسودة.";
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(String(args?.base64 || "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0)); }
  catch { return "❌ base64 is not valid."; }
  return assetSummary(code, await storeDraftAsset(code, args?.filename, bytes));
}

async function handleAddAssetUrl(args: { code: string; url: string; filename?: string }) {
  const code = extractCode(args?.code);
  if (!code) return "الرجاء تمرير كود المسودة.";
  let url = safeFetchUrl(driveDirectUrl(String(args?.url || "")));
  if (!url) return "❌ URL must be a public https link (no localhost / IP addresses).";
  const name = args?.filename || decodeURIComponent(url.pathname.split("/").pop() || "");
  let res: Response | null = null;
  for (let hop = 0; hop < 4 && url; hop++) {
    try { res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { "User-Agent": "BasmagiMCP/1.0" } }); }
    catch { return "❌ Could not download the URL."; }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) { url = safeFetchUrl(new URL(res.headers.get("location")!, url).toString()); res = null; continue; }
    break;
  }
  if (!res || !url) return "❌ Download blocked (unsafe redirect) or failed.";
  if (!res.ok) return `❌ The URL returned HTTP ${res.status} (is it public?).`;
  if (Number(res.headers.get("content-length") || 0) > DRAFT_ASSET_MAX_BYTES) return `❌ ${DRAFT_REASONS.file_too_large}`;
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = []; let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > DRAFT_ASSET_MAX_BYTES) { await reader.cancel(); return `❌ ${DRAFT_REASONS.file_too_large}`; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total); let o = 0; for (const c of chunks) { bytes.set(c, o); o += c.length; }
  return assetSummary(code, await storeDraftAsset(code, name, bytes));
}

async function handleRequestUpload(args: { code: string; filename: string }) {
  const code = extractCode(args?.code);
  if (!code) return "الرجاء تمرير كود المسودة.";
  if (!(await liveNotebookDraft(code))) return "❌ Draft not found, expired, or not a notebook draft.";
  const n = sanitizeAssetName(args?.filename);
  if (!n.ok) return `❌ ${n.error}`;
  const token = await signUploadToken(Deno.env.get("MCP_UPLOAD_SECRET") || SUPABASE_KEY, { code, name: n.name });
  const proxyUrl = `${SITE}/api/mcp/upload?t=${token}`;
  const directUrl = SUPABASE_URL ? `${SUPABASE_URL.replace(/\/+$/, "")}/functions/v1/mcp/upload?t=${token}` : "";
  const fallbackNote = directUrl ? ` Direct Supabase fallback URL (if needed): "${directUrl}".` : "";
  return `Run this in a shell where the file exists (valid ${UPLOAD_TOKEN_TTL_MIN} min, ONE file named ${n.name}, ≤10 MB):\n\ncurl -sS -X PUT --data-binary @/path/to/${n.name} "${proxyUrl}"\n\nExpected reply: {"ok":true,...}.${fallbackNote} If curl cannot connect (network blocked), tell the user to add the file in the notebook workspace manually or import it from Google Drive.`;
}

async function handleAddWorkspaceAsset(args: { code: string; filename?: string; base64?: string; url?: string; request_upload?: boolean }, clientIp: string) {
  if (args?.url) {
    const rl = checkRateLimit("asset-url", clientIp, 15, 60_000);
    if (!rl.allowed) return `❌ طلبات تنزيل كثيرة في وقت قصير. انتظر ${rl.retryAfterSec} ثانية ثم حاول مجدداً.`;
    return await handleAddAssetUrl({ code: args.code, url: args.url, filename: args.filename });
  }
  if (args?.base64) {
    const rl = checkRateLimit("asset-write", clientIp, 30, 60_000);
    if (!rl.allowed) return `❌ طلبات رفع كثيرة في وقت قصير. انتظر ${rl.retryAfterSec} ثانية ثم حاول مجدداً.`;
    if (!args?.filename) return "❌ filename مطلوب مع base64.";
    return await handleAddAssetB64({ code: args.code, filename: args.filename, base64: args.base64 });
  }
  if (args?.request_upload || args?.filename) {
    if (!args?.filename) return "❌ filename مطلوب عند طلب رابط الرفع.";
    return await handleRequestUpload({ code: args.code, filename: args.filename });
  }
  return "❌ مرّر base64 أو url أو request_upload: true مع filename.";
}

async function handleUploadPut(req: Request, clientIp: string): Promise<Response> {
  const json = (obj: unknown, status: number, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, ...extra, "Content-Type": "application/json" } });
  const rl = checkRateLimit("asset-write", clientIp, 30, 60_000);
  if (!rl.allowed) {
    return json({ ok: false, error: "rate_limited", retry_after: rl.retryAfterSec }, 429, { "Retry-After": String(rl.retryAfterSec) });
  }
  const t = await verifyUploadToken(Deno.env.get("MCP_UPLOAD_SECRET") || SUPABASE_KEY, new URL(req.url).searchParams.get("t") || "");
  if (!t) return json({ ok: false, error: "invalid_or_expired_token" }, 401);
  if (Number(req.headers.get("content-length") || 0) > DRAFT_ASSET_MAX_BYTES) return json({ ok: false, error: DRAFT_REASONS.file_too_large }, 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > DRAFT_ASSET_MAX_BYTES) return json({ ok: false, error: DRAFT_REASONS.file_too_large }, 413);
  const r = await storeDraftAsset(t.code, t.name, bytes);
  return r.ok ? json({ ok: true, name: r.name, size: r.size }, 200) : json({ ok: false, error: r.error }, 400);
}

/** Deletes a draft with its files (called by the editor after the notebook was saved/published). */
async function handleDraftDelete(code: string): Promise<Response> {
  const json = (obj: unknown, status: number) => new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  if (!DRAFT_CODE_RE.test(code)) return json({ error: "invalid_code" }, 400);
  const { data } = await supabase.from("import_drafts").select("kind").eq("code", code).maybeSingle();
  if (!data) return json({ ok: true }, 200);
  if (data.kind !== "notebook") {
    await supabase.from("import_drafts").delete().eq("code", code);
    return json({ ok: true, removed: 0 }, 200);
  }
  const files = await listDraftAssets(code);
  const paths = files.map((f) => `${code}/${f.name}`);
  if (paths.length) { await supabase.storage.from(DRAFT_ASSET_BUCKET).remove(paths); await supabase.rpc("storage_release", { p_bucket: DRAFT_ASSET_BUCKET, p_paths: paths }); }
  await supabase.from("import_drafts").delete().eq("code", code);
  return json({ ok: true, removed: paths.length }, 200);
}

/** Expired/orphaned draft files (also run by the daily cron in api/admin.js). */
async function purgeDraftAssets() {
  const { data } = await supabase.rpc("draft_assets_to_purge");
  const paths = (data || []).map((r: any) => r.path);
  if (!paths.length) return;
  await supabase.storage.from(DRAFT_ASSET_BUCKET).remove(paths);
  await supabase.rpc("storage_release", { p_bucket: DRAFT_ASSET_BUCKET, p_paths: paths });
}

function getClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim() || "unknown";
  return req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || "unknown";
}

function checkDraftRateLimit(clientIp: string): string | null {
  const min = checkRateLimit("draft-min", clientIp, 30, 60_000);
  if (!min.allowed) return `طلبات إنشاء مسودات كثيرة في وقت قصير. انتظر ${min.retryAfterSec} ثانية ثم حاول مجدداً.`;
  const hr = checkRateLimit("draft-hr", clientIp, 120, 3_600_000);
  if (!hr.allowed) return `تم تجاوز الحد الساعي لإنشاء المسودات مؤقتاً. انتظر ${hr.retryAfterSec} ثانية ثم حاول مجدداً.`;
  return null;
}

// ── MCP JSON-RPC Handler ────────────────────────────────────────────────────

async function handleRpcRequest(reqBody: any, clientIp = "unknown"): Promise<any> {
  if (!reqBody || typeof reqBody !== "object" || Array.isArray(reqBody)) {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  }

  const { jsonrpc, id, method, params } = reqBody;
  const hasId = Object.prototype.hasOwnProperty.call(reqBody, "id") && id !== undefined;
  const isNotification = !hasId || (typeof method === "string" && method.startsWith("notifications/"));

  if (jsonrpc !== "2.0" || typeof method !== "string" || !method) {
    if (!hasId) return null;
    return { jsonrpc: "2.0", id: id ?? null, error: { code: -32600, message: "Invalid Request: must be JSON-RPC 2.0" } };
  }

  if (isNotification) {
    return null;
  }

  switch (method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
          capabilities: { tools: {}, prompts: {} },
          serverInfo: { name: "Basmagi Quiz Connector", version: SERVER_VERSION },
          instructions: "Basmagi Quiz creates short links: when the user opens one it saves the item directly into their personal «محتواي» (private to their browser, highlighted as new); nothing is published to the public platform. Before creating any quiz, lesson or notebook, call get_authoring_guide (not needed for create_lesson_video, which only reads a lesson). When the user asks to convert existing files or a whole folder (for example a shared Google Drive folder), call get_authoring_guide(topic=\"convert\") first: it explains how to decide per file between quiz, lesson and MATLAB/C++ notebook, when to confirm the plan with the user, and how to report the results.",
        },
      };

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };

    case "tools/call": {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      let resultText = "";
      let isError = false;

      try {
        switch (toolName) {
          case "search_catalog":            resultText = await handleSearchCatalog(toolArgs);       break;
          case "list_courses":              resultText = await handleListCourses(toolArgs);         break;
          case "list_colleges":             resultText = await handleListColleges(toolArgs);        break;
          case "get_course_contents":       resultText = await handleGetCourseContents(toolArgs);   break;
          case "get_folder_contents":       resultText = await handleGetFolderContents(toolArgs);   break;
          case "list_folder_tree":          resultText = await handleListFolderTree(toolArgs);      break;
          case "get_quiz":                  resultText = await handleGetQuiz(toolArgs);                     break;
          case "get_quiz_by_url":           resultText = await handleGetQuizByUrl(toolArgs);                break;
          case "get_lesson":                resultText = await handleGetLesson(toolArgs, "text");           break;
          case "get_lesson_content":        resultText = await handleGetLessonContent(toolArgs);            break;
          case "create_lesson_video":       resultText = await handleCreateLessonVideo(toolArgs);           break;
          case "list_recent_content":       resultText = await handleListRecentContent(toolArgs);           break;
          case "get_platform_stats":        resultText = await handleGetPlatformStats();                    break;
          case "get_prompts":               resultText = handleGetPrompts(toolArgs);                        break;
          case "create_quiz_import_link": {
            const limited = toolArgs?.dry_run ? null : checkDraftRateLimit(clientIp);
            if (limited) { isError = true; resultText = limited; break; }
            resultText = await handleCreateQuizImportLink(toolArgs);
            break;
          }
          case "create_lesson_import_link": {
            const limited = toolArgs?.dry_run ? null : checkDraftRateLimit(clientIp);
            if (limited) { isError = true; resultText = limited; break; }
            resultText = await handleCreateLessonImportLink(toolArgs);
            break;
          }
          case "create_notebook_import_link": {
            const limited = toolArgs?.dry_run ? null : checkDraftRateLimit(clientIp);
            if (limited) { isError = true; resultText = limited; break; }
            resultText = await handleCreateNotebookImportLink(toolArgs);
            break;
          }
          case "create_youtube_import_link": {
            const limited = checkDraftRateLimit(clientIp);
            if (limited) { isError = true; resultText = limited; break; }
            resultText = await handleCreateYoutubeImportLink(toolArgs);
            break;
          }
          case "search_youtube_published":      resultText = await handleSearchYoutubePublished(toolArgs);  break;
          case "get_youtube_published":         resultText = await handleGetYoutubePublished(toolArgs);     break;
          case "list_recent_youtube_published": resultText = await handleListRecentYoutubePublished(toolArgs); break;
          case "get_notebook":              resultText = await handleGetNotebook(toolArgs, "text");         break;
          case "get_notebook_content":      resultText = await handleGetNotebookContent(toolArgs);          break;
          case "get_creator_info":          resultText = handleGetCreatorInfo(toolArgs);                    break;
          case "get_import_draft":          resultText = await handleGetImportDraft(toolArgs);              break;
          case "add_workspace_asset":       resultText = await handleAddWorkspaceAsset(toolArgs, clientIp); break;
          case "add_workspace_asset_from_url": {
            const rl = checkRateLimit("asset-url", clientIp, 15, 60_000);
            if (!rl.allowed) { isError = true; resultText = `طلبات تنزيل كثيرة في وقت قصير. انتظر ${rl.retryAfterSec} ثانية ثم حاول مجدداً.`; break; }
            resultText = await handleAddAssetUrl(toolArgs);
            break;
          }
          case "request_asset_upload":      resultText = await handleRequestUpload(toolArgs);               break;
          case "update_import_draft":       resultText = await handleUpdateImportDraft(toolArgs);           break;
          case "clone_to_draft": {
            const limited = checkDraftRateLimit(clientIp);
            if (limited) { isError = true; resultText = limited; break; }
            resultText = await handleCloneToDraft(toolArgs);
            break;
          }
          case "get_authoring_guide":       resultText = handleGetAuthoringGuide(toolArgs);                 break;
          default:
            isError = true;
            resultText = `Unknown tool: ${toolName}`;
        }
      } catch (err: any) {
        isError = true;
        resultText = `Tool execution error in ${toolName}: ${err?.message || err}`;
      }

      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: resultText }], isError },
      };
    }

    case "prompts/list":
      return { jsonrpc: "2.0", id, result: { prompts: listPrompts() } };

    case "prompts/get": {
      const got = getPrompt(params?.name, params?.arguments);
      if ("error" in got) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: got.error } };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: got.description,
          messages: [{ role: "user", content: { type: "text", text: got.text } }],
        },
      };
    }

    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

// ── HTTP Entrypoint ─────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const clientIp = getClientIp(req);

  {
    const u = new URL(req.url);
    if ((req.method === "PUT" || req.method === "POST") && /\/upload\/?$/.test(u.pathname)) return await handleUploadPut(req, clientIp);
    if (req.method === "POST" && /\/voice-scripts\/?$/.test(u.pathname)) return await handleVoiceScriptsPostRequest(req, clientIp);
    if (req.method === "DELETE") {
      const dm = u.pathname.match(/\/draft\/([^/]+)\/?$/);
      if (dm) return await handleDraftDelete(dm[1]);
    }
  }

  if (req.method === "GET") {
    const url = new URL(req.url);
    const m = url.pathname.match(/\/draft\/([^/]+)\/?$/);
    if (m) return await handleDraftRequest(m[1], url.searchParams.get("kind"));

    const vs = url.pathname.match(/\/voice-scripts\/([^/]+)\/?$/);
    if (vs) return await handleVoiceScriptsRequest(vs[1], url, clientIp);

    // Per MCP Streamable HTTP spec, servers that do not offer a standalone SSE stream on GET must return 405.
    const accept = req.headers.get("accept") || "";
    if (/text\/event-stream/i.test(accept) && !/application\/json/i.test(accept)) {
      return new Response("SSE stream not supported on GET", {
        status: 405,
        headers: { ...corsHeaders, Allow: "POST, OPTIONS" },
      });
    }

    return new Response(
      JSON.stringify({
        status: "ok",
        protocol: "mcp-jsonrpc-2.0",
        supportedProtocolVersions: SUPPORTED_MCP_VERSIONS,
        name: "Basmagi Quiz Model Context Protocol (MCP) Server",
        version: SERVER_VERSION,
        homepage: "https://basmagi-quiz.vercel.app",
        toolsCount: TOOLS.length,
        toolsAvailable: TOOLS.map((t) => t.name),
      }, null, 2),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  if (req.method === "POST") {
    const postRl = checkRateLimit("mcp-post", clientIp, 120, 60_000);
    if (!postRl.allowed) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: `Rate limit exceeded. Retry after ${postRl.retryAfterSec}s.` } }),
        { status: 429, headers: { ...corsHeaders, "Retry-After": String(postRl.retryAfterSec), "Content-Type": "application/json" } }
      );
    }
    try {
      const body = await req.json();
      if (Array.isArray(body)) {
        if (body.length === 0) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: empty batch" } }),
            { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        const results = (await Promise.all(body.map((item) => handleRpcRequest(item, clientIp)))).filter((r) => r !== null);
        if (results.length === 0) return new Response(null, { status: 202, headers: corsHeaders });
        return new Response(JSON.stringify(results), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const rpcResponse = await handleRpcRequest(body, clientIp);
      if (rpcResponse === null) return new Response(null, { status: 202, headers: corsHeaders });
      return new Response(JSON.stringify(rpcResponse), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    } catch (err: any) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${err?.message}` } }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  return new Response("Method not allowed", { status: 405, headers: corsHeaders });
});
