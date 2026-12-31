// =============================================================================
// api/ai-agent/_tools.js
// Shared tool schema(s) the AI Helper backend can offer to providers. Kept
// provider-agnostic here; each provider adapter in _providerClients.js
// translates this into its own native tool/function-calling shape.
// =============================================================================
import { AI_GRADING_GUIDE, QUESTION_ITEM_SCHEMA, LESSON_BLOCK_SCHEMA, LESSON_SECTION_SCHEMA } from "./_schemas.js";

// Mirrors the JSON shape parseQuizJson()/buildUserQuizEntry() (in
// public/src/shared/quiz-json.js and public/src/features/home/quiz-schema.js)
// already expect — no new parsing code needed on the save side.
export const CREATE_QUIZ_TOOL = {
  name: "create_quiz",
  description:
    "Create a new quiz and save it directly in the user's library («محتواي»). Execute immediately when the user's request to create a quiz is clear; do not ask for confirmation or propose a draft first unless critical details are missing. " +
    "For MCQ/True-False questions, `correct` MUST always be an array of 0-based option indices — use a single-element array like [2] for one correct answer, or multiple indices like [0, 2] if more than one option is correct. Omit `correct` (and `options`) entirely for essay/free-text questions and use `answer` instead. " +
    "For fill-in-the-blank (complete) questions set `questionKind` to \"complete\" and write each blank inline in `q` as {{answer}} or {{answer|alternative|alternative}} (all accepted answers, separated by |); omit `options`, `correct` and `answer`. Use 1-20 blanks; `strictMatch: true` makes matching case/diacritics-sensitive (default lenient). " +
    "`multiSelect` controls whether the quiz-taker sees checkboxes (true) or radio buttons (false) — it is independent of how many indices are in `correct`. Default to `false` unless the user specifically wants a \"choose one or more\" question or `correct` has more than one index (in which case set it to `true`). " +
    "Math must always be LaTeX ($...$ inline, $$...$$ display) in `q`, options, `answer` and `explanation` — never plain text like x^2, sqrt(x), 1/2, x² or ≤. " +
    "True/False options must be in the quiz's language: [\"صح\",\"خطأ\"] for Arabic, [\"True\",\"False\"] for English. " +
    "To embed an image, audio, or video in a question, do NOT use dedicated fields — embed it directly inline inside `q` (or `explanation`/`answer`) using markdown bracket syntax: `![alt text](url)` for an image, `![audio](url)` for audio, `![video](url)` for video (YouTube links auto-embed). Place the tag on its own line, typically after the question text. " +
    "`folder` is the exact title of an existing folder or course (from the folder tree listing already given to you) to place the new quiz directly inside, e.g. so the user can ask for it under \"math/algebra\" instead of always landing at the top level — omit it (or pass null) to save at the top level, alongside courses.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      folder: { type: "string" },
      questions: {
        type: "array",
        items: QUESTION_ITEM_SCHEMA,
      },
    },
    required: ["title", "questions"],
  },
};

// Same question-shape rules as CREATE_QUIZ_TOOL above. `currentTitle` is how
// the model identifies which existing quiz to modify — it's read out of the
// contextSummary list already given to it (see user-content-view.js). Every
// field besides currentTitle is optional so the model can send only what
// actually changes (e.g. just `title` to rename, without resending all
// questions).
export const EDIT_QUIZ_TOOL = {
  name: "edit_quiz",
  description:
    "Edit an existing quiz's title, description, or replace its entire question list. Execute immediately when the requested edit is clear. " +
    "Identify the quiz using `currentTitle`, matched exactly against one of the titles already given to you. Only include the fields that actually change — omit `questions` entirely if only the title/description changed. " +
    "If `questions` is included, it REPLACES the quiz's entire question list, so include every question that should remain, not just the changed ones. " +
    "Prefer `edit_item` with `patch.ops` (including batched `set_questions`) whenever modifying a subset of questions, rather than rewriting the whole quiz here. " +
    "`multiSelect` controls whether the quiz-taker sees checkboxes (true) or radio buttons (false) — it is independent of how many indices are in `correct`. Default to `false` unless the user specifically wants a \"choose one or more\" question or `correct` has more than one index. " +
    "To embed an image, audio, or video in a question, do NOT use dedicated fields — embed it directly inline inside `q` (or `explanation`/`answer`) using markdown bracket syntax: `![alt text](url)` for an image, `![audio](url)` for audio, `![video](url)` for video (YouTube links auto-embed).",
  input_schema: {
    type: "object",
    properties: {
      currentTitle: { type: "string" },
      title: { type: "string" },
      description: { type: "string" },
      questions: {
        type: "array",
        items: QUESTION_ITEM_SCHEMA,
      },
    },
    required: ["currentTitle"],
  },
};

export const DELETE_QUIZ_TOOL = {
  name: "delete_quiz",
  description:
    "Delete a quiz (it is moved to the trash and can be restored from the tool card's undo button or the trash panel). Call this tool DIRECTLY when the user asks to delete a specific quiz by name — do NOT ask for text confirmation first in chat, because the UI automatically shows an inline confirmation card (تأكيد التنفيذ / إلغاء) before executing.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string" },
    },
    required: ["title"],
  },
};

// Create-quiz page only (see chat.js's TOOLS_BY_NAME / toolNames request
// field). Same edit semantics/question-shape as EDIT_QUIZ_TOOL above, but
// deliberately has NO currentTitle field at all — that page has exactly
// one quiz in scope (the one currently in the editor form), so there's
// nothing to disambiguate.
export const EDIT_CURRENT_QUIZ_TOOL = {
  name: "edit_quiz",
  description:
    "Edit the single quiz currently open in this page's editor — its title, description, and/or questions. There is only one quiz in scope on this page, so no identifier is needed. Execute immediately when the requested edit is clear. " +
    "Only include the fields that actually change — omit `questions` entirely if only the title/description changed. " +
    "If `questions` is included, it REPLACES the quiz's entire question list, so include every question that should remain (not just new/changed ones) — this is also how you fully replace the current quiz with a different one in a single call, without a separate reset step. " +
    "`multiSelect` controls whether the quiz-taker sees checkboxes (true) or radio buttons (false) — it is independent of how many indices are in `correct`. Default to `false` unless the user specifically wants a \"choose one or more\" question or `correct` has more than one index. " +
    "To embed an image, audio, or video in a question, do NOT use dedicated fields — embed it directly inline inside `q` (or `explanation`/`answer`) using markdown bracket syntax: `![alt text](url)` for an image, `![audio](url)` for audio, `![video](url)` for video (YouTube links auto-embed).",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      questions: {
        type: "array",
        items: QUESTION_ITEM_SCHEMA,
      },
    },
  },
};

export const CREATE_FOLDER_TOOL = {
  name: "create_folder",
  description:
    "Create a new folder to organize the user's content in «محتواي». Execute immediately when the user's intent to create a folder is clear. " +
    "`parentFolder` is the exact title of an existing folder or course to nest the new folder inside, matched against the folder tree listing already given to you — omit it (or pass null) to create the new folder at the top level, alongside courses. " +
    "Unlike courses, folders CAN be nested inside other folders (or inside a course) to any depth.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string" },
      parentFolder: { type: "string" },
    },
    required: ["name"],
  },
};

export const CREATE_COURSE_TOOL = {
  name: "create_course",
  description:
    "Create a new course — a top-level subject grouping in «محتواي» (e.g. \"تشريح\", \"فسيولوجيا\"). Execute immediately when the user's intent to create a course is clear. " +
    "Courses always live at the top level and can never be nested inside a folder or another course — there is no parent to specify, unlike create_folder.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string" },
    },
    required: ["name"],
  },
};

export const MOVE_ITEM_TOOL = {
  name: "move_item",
  description:
    "Move an existing quiz, lesson, notebook, folder, or course to a different location in the user's folder tree. Execute immediately when the user's intent is clear. " +
    "`itemName` is the exact title of the item to move, matched against the folder tree listing and titles already given to you. `destinationFolder` is the exact title of the folder or course to move it into, matched the same way — omit it (or pass null) to move the item to the top level. " +
    "A course can never be moved into a folder (courses only exist at the top level) and nothing can be moved into itself or one of its own descendants — if the user asks for either, tell them it isn't possible instead of calling this tool.",
  input_schema: {
    type: "object",
    properties: {
      itemName: { type: "string" },
      destinationFolder: { type: "string" },
    },
    required: ["itemName"],
  },
};

export const RESET_QUIZ_PAGE_TOOL = {
  name: "reset_quiz_page",
  description:
    "Clear the quiz currently being edited on this page — its title, description, and every question. Call this tool DIRECTLY when the user asks to clear the page — do NOT ask for text confirmation first, because the UI automatically displays an inline confirmation card before clearing. Do NOT use this tool if the user wants to replace the current quiz with a different one — call edit_quiz once with the new title, description and all the new questions instead.",
  input_schema: {
    type: "object",
    properties: {},
  },
};

export const FETCH_ATTACHED_QUIZ_TOOL = {
  name: "fetch_attached_quiz",
  description:
    "Fetch the questions and answers for one quiz (an attached quiz, or a node with kind \"quiz\" in an attached course/folder hierarchy). Use the exact quiz ID from the attachment, and only when the user asks for details that the hierarchy does not contain. For large quizzes, use `start`/`end` (1-based question range) or `part` (1-based chunk) to read the full quiz cleanly.",
  input_schema: {
    type: "object",
    properties: {
      quizId: { type: "string" },
      part: { type: "integer", description: "Only for very long results: which numbered part to read (1-based). The result tells you when more parts exist." },
      start: { type: "integer", description: "Optional 1-based first question index to return." },
      end: { type: "integer", description: "Optional 1-based last question index to return (inclusive)." },
    },
    required: ["quizId"],
  },
};

export const FETCH_ATTACHED_LESSON_TOOL = {
  name: "fetch_attached_lesson",
  description:
    "Fetch the full readable content and metadata for one lesson OR one notebook (an attached lesson/notebook, or a node with kind \"lesson\" or \"notebook\" in an attached course/folder hierarchy — notebooks hold the lecture code, cell by cell). Use the exact ID from the attachment, and only when the user asks about details not already included in the attachment summary. To find which item mentions a topic, fetch the candidate items one after another instead of asking the user to paste anything. Protected lessons cannot be unlocked by this tool; ask the user to open/unlock the lesson first.",
  input_schema: {
    type: "object",
    properties: { lessonId: { type: "string" }, part: { type: "integer", description: "Only for very long lessons/notebooks: which numbered part to read (1-based). The result tells you when more parts exist." } },
    required: ["lessonId"],
  },
};

export const SEARCH_ATTACHED_CONTENT_TOOL = {
  name: "search_attached_content",
  description:
    "Search INSIDE the lessons and notebooks of everything attached to the conversation (a folder/course attachment lists them in its tree). Returns which items mention the word or phrase, with short snippets and cell/section positions — use it for questions like \"which lecture covers X?\" or \"where is the code that does Y?\" instead of fetching every item one by one, then call fetch_attached_lesson only for the items that matched. Any one of the space-separated words may match.",
  input_schema: {
    type: "object",
    properties: { query: { type: "string", description: "Word(s) to look for, e.g. \"crop\" or \"imcrop\" or \"histogram\"." } },
    required: ["query"],
  },
};

export const SEARCH_LIBRARY_TOOL = {
  name: "search_library",
  description:
    "Search both the user's personal library and the platform's main-page content by keyword: courses, folders, quizzes, lessons, notebooks, and YouTube videos/playlists. Use this when the user asks a conversational question about content that isn't already attached (e.g. \"find some quizzes about data structures\"), instead of asking them to attach something manually. " +
    "Returns a handful of matches from each source, with kind/id/title. Call parse_item_info afterward with a specific result's id if you need its full contents rather than just its title.",
  input_schema: {
    type: "object",
    properties: {
      query: { type: "string" },
      scope: {
        type: "string",
        enum: ["mine", "platform", "both"],
        description: "\"mine\" searches only the user's own library, \"platform\" only the main-page content, \"both\" (default) searches everything.",
      },
    },
    required: ["query"],
  },
};

export const PARSE_ITEM_INFO_TOOL = {
  name: "parse_item_info",
  description:
    "Fetch contents and metadata for one specific quiz, folder, course, lesson, notebook, or YouTube video/playlist by id — from either the user's own library or the platform's catalog. A folder or course returns its whole tree (subfolders, quizzes, lessons, notebooks, YouTube items). Defaults to format 'outline' (compact 1-line-per-item numbered list with a deterministic quality lint summary for quizzes). Use 'text' or 'json' for full details, with `start`/`end` (1-based question range for quizzes) or `part` (1-based chunk) for large items.",
  input_schema: {
    type: "object",
    properties: {
      id: { type: "string" },
      kind: { type: "string", enum: ["quiz", "folder", "course", "lesson", "notebook", "youtube"] },
      format: { type: "string", enum: ["outline", "text", "json"], description: "Defaults to 'outline' for cheap, structured inspection before editing." },
      part: { type: "integer", description: "Only for very long results: which numbered part to read (1-based). The result tells you when more parts exist." },
      start: { type: "integer", description: "Optional 1-based first question index (quizzes only)." },
      end: { type: "integer", description: "Optional 1-based last question index, inclusive (quizzes only)." },
    },
    required: ["id"],
  },
};

export const GET_USER_ACTIVITY_TOOL = {
  name: "get_user_activity",
  description:
    "Look up the user's own recent activity on this device: their last created quiz, or the quiz they last took (including its score). Use when the user asks conversationally (e.g. \"how did I do on my last quiz?\" or \"what was the last quiz I made?\") instead of attaching it manually via @-mention. " +
    "Note: \"last taken\" and \"last result\" both come from the same stored record (this device only tracks the single most recent attempt, not a full history) — if the user asks either question, answer from whichever fields are relevant (quiz identity vs. score). For attempt history or weak topics use get_quiz_history.",
  input_schema: {
    type: "object",
    properties: {
      which: { type: "string", enum: ["last_created", "last_taken_or_result"] },
    },
    required: ["which"],
  },
};

export const CHECK_USAGE_TOOL = {
  name: "check_usage",
  description:
    "Check the current platform AI API-key pool usage and reset timer (read-only). Use when the user asks how much quota or usage is left, or when limits reset.",
  input_schema: {
    type: "object",
    properties: {},
    required: [],
  },
};

export const LIST_TRASH_TOOL = {
  name: "list_trash",
  description:
    "List items currently inside the user's local trash («سلة المهملات» in «محتواي»), newest deletion first, with batchId, label, itemCount, deletedAt, and expiresAt. Read-only. Call restore_trash_item to restore one.",
  input_schema: {
    type: "object",
    properties: {},
    required: [],
  },
};

export const RESTORE_TRASH_ITEM_TOOL = {
  name: "restore_trash_item",
  description:
    "Restore a deleted item/batch from the user's local trash back into «محتواي». Identify it by exact `batchId` or `label` from list_trash. Execute immediately when the user asks to restore a specific item.",
  input_schema: {
    type: "object",
    properties: {
      batchId: { type: "string", description: "Exact batchId returned by list_trash." },
      label: { type: "string", description: "Exact label/title of the trashed item if batchId is omitted." },
    },
  },
};

export const GET_CREATOR_INFO_TOOL = {
  name: "get_creator_info",
  description: "Read the full public profile and contact links of Basamgy's creator, Belal Amr Mohamed, from the site's About page. Use to answer factual questions about the creator; this is public creator information, not private information about the current chat user.",
  input_schema: { type: "object", properties: {}, required: [] },
};

export const DISPLAY_CREATOR_CARD_TOOL = {
  name: "display_creator_card",
  description: "Display an interactive in-chat card with the creator's real profile photo, portfolio thumbnail, and links. Use when the user asks to see or visit the creator's portfolio, YouTube, social profiles, or contact options.",
  input_schema: {
    type: "object",
    properties: { section: { type: "string", enum: ["all", "portfolio", "social", "contact"] } },
    required: [],
  },
};

export const CREATE_FLASHCARDS_TOOL = {
  name: "create_flashcards",
  description: "Create an interactive flashcard deck from the currently open lesson. Return concise, accurate question/answer pairs grounded only in that lesson. Aim for 6–12 cards unless the user requests another count, and include at least two useful cards. The website renders them as clickable flip cards in the current chat; do not save them as a quiz or lesson.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: "A short title for the review deck." },
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            question: { type: "string", description: "One concise recall prompt." },
            answer: { type: "string", description: "A clear, accurate answer grounded in the lesson." },
          },
          required: ["question", "answer"],
        },
      },
    },
    required: ["title", "cards"],
  },
};

// Create-lesson page only.
export const ADD_LESSON_QUESTION_TOOL = {
  name: "add_lesson_question",
  description: "Insert one embedded question into the current lesson. Execute immediately when the creator's request is clear. Use questionKind 'complete' for fill-in-the-blank (write each blank inline in prompt as {{answer}} or {{answer|alt}}; no options or modelAnswer; optional strictMatch). Use questionKind 'essay' with a complete modelAnswer and an explanation; the reader sees an approximate 0-5 self-check rating. For MCQ, provide 2-8 options, an explanation, and a zero-based correctIndexes array; use one index for a single-answer question and set multiSelect true when there is more than one correct option. Represent true/false as two options. sectionTitle must exactly match a section supplied in the current lesson summary, or omit it to use the first section.",
  input_schema: {
    type: "object",
    properties: {
      sectionTitle: { type: "string" },
      questionKind: { type: "string", enum: ["mcq", "essay", "complete"] },
      prompt: { type: "string" },
      options: { type: "array", items: { type: "string" } },
      correctIndexes: { type: "array", items: { type: "integer" } },
      multiSelect: { type: "boolean" },
      modelAnswer: { type: "string" },
      strictMatch: { type: "boolean" },
      aiGrading: { type: "boolean", description: AI_GRADING_GUIDE },
      explanation: { type: "string" },
    },
    required: ["prompt"],
  },
};

export const CREATE_LESSON_TOOL = {
  name: "create_lesson",
  description: "Create a lesson with ordered sections containing a blocks array and save it in «محتواي». Execute immediately when the user's intent to create a lesson is clear; do not ask for confirmation or propose a draft first unless critical details are missing. Use {type:'markdown',body} for lesson content and {type:'question',questionKind:'mcq'|'essay'|'complete',prompt,...} (a 'complete' question writes blanks inline in prompt as {{answer|alt}} with no options) for embedded questions. MCQs require 2-8 options, an explanation, a zero-based correctIndex (single answer) or correctIndexes (multiple answers), and multiSelect:true for multiple answers; represent true/false as a two-option MCQ. Essays require a complete modelAnswer and explanation; readers see an approximate 0-5 self-check rating, not an overall lesson grade. Keep title, description, section titles, Markdown, and question data in this structured JSON shape.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      folder: { type: "string", description: "Optional folder or course title to place the lesson inside." },
      sections: {
        type: "array",
        items: LESSON_SECTION_SCHEMA,
      },
    },
    required: ["title", "sections"],
  },
};

export const ADD_LESSON_SECTION_TOOL = {
  name: "add_lesson_section",
  description: "Append one section to the lesson currently open in the lesson editor. The section content is Markdown. Execute immediately when the requested section is clear.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      content: { type: "string" },
    },
    required: ["title", "content"],
  },
};

// ── Notebook page tools (executed client-side by notebook-agent.js) ─────────
// Cells are addressed by their 1-based number as shown in the notebook context the
// page sends along; the page re-validates everything against the shared content rules.
const NOTEBOOK_CHALLENGE_SCHEMA = {
  type: "object",
  description: "Turns a code cell into a graded coding challenge. Grading compares what the program PRINTS (stdout) with expectedOutput, never the code text. The cell's source is the learner's starter code.",
  properties: {
    expectedOutput: { type: "string", description: "Exact text the correct program prints. For matchMode=regex: a regular expression matching the whole output." },
    matchMode: { type: "string", enum: ["trimmed", "exact", "numeric", "regex"], description: "Default trimmed (ignores CRLF, indentation and spacing, and blank lines; words and numbers must match). numeric: numbers within tolerance, words exact." },
    tolerance: { type: "number", description: "numeric mode only (default 1e-6)." },
    testStdin: { type: "string", description: "C++ notebooks only: input fed to cin when graded." },
    hint: { type: "string" },
    solution: { type: "string", description: "Optional model solution CODE the learner can reveal." },
  },
  required: ["expectedOutput"],
};

const NOTEBOOK_CELL_ITEM_SCHEMA = {
  type: "object",
  properties: {
    type: { type: "string", enum: ["markdown", "code"] },
    source: { type: "string", description: "Cell markdown or code source." },
    stdin: { type: "string", description: "C++ only: input for cin." },
    challenge: NOTEBOOK_CHALLENGE_SCHEMA,
  },
  required: ["type", "source"],
};

export const NOTEBOOK_ADD_CELL_TOOL = {
  name: "notebook_add_cell",
  description: "Insert one cell into the notebook currently open. type 'markdown' for explanations (Markdown, math in LaTeX) or 'code' for runnable code in the notebook's language. Use position to insert before an existing cell number; omit it to append at the end. Execute immediately when the user's request is clear.",
  input_schema: {
    type: "object",
    properties: {
      type: { type: "string", enum: ["markdown", "code"] },
      source: { type: "string", description: "Cell text or code." },
      position: { type: "integer", description: "1-based cell number the new cell is inserted BEFORE. Omit to append." },
      challenge: NOTEBOOK_CHALLENGE_SCHEMA,
    },
    required: ["type", "source"],
  },
};

export const NOTEBOOK_EDIT_CELL_TOOL = {
  name: "notebook_edit_cell",
  description: "Edit an existing cell (fix a bug, improve code, rewrite an explanation, change type/stdin, or move it). Give the cell number exactly as listed in the notebook context, and when changing source provide the COMPLETE new source (not a diff). Optionally set/remove its challenge or move it to a new 1-based position. Execute immediately when the user's request is clear.",
  input_schema: {
    type: "object",
    properties: {
      cell: { type: "integer", description: "1-based cell number." },
      type: { type: "string", enum: ["markdown", "code"], description: "Optional new cell type." },
      source: { type: "string", description: "Complete new source for the cell." },
      stdin: { type: "string", description: "C++ only: input for cin." },
      position: { type: "integer", description: "Optional new 1-based position to move the cell to." },
      challenge: { ...NOTEBOOK_CHALLENGE_SCHEMA, description: NOTEBOOK_CHALLENGE_SCHEMA.description + " Omit to leave the cell's challenge unchanged." },
      removeChallenge: { type: "boolean", description: "true to turn a challenge cell back into an ordinary code cell." },
    },
    required: ["cell"],
  },
};

export const NOTEBOOK_DELETE_CELL_TOOL = {
  name: "notebook_delete_cell",
  description: "Delete one cell from the open notebook by its 1-based number. Call this tool directly when the user specifies which cell to delete — do NOT ask for text confirmation first, because the UI automatically shows an inline confirmation card.",
  input_schema: {
    type: "object",
    properties: { cell: { type: "integer", description: "1-based cell number." } },
    required: ["cell"],
  },
};

export const NOTEBOOK_RUN_CELL_TOOL = {
  name: "notebook_run_cell",
  description: "Run one code cell of the open notebook (earlier cells replay automatically where the language needs it) and report what it printed. Use it to check a fix or a challenge. Safe: it only executes code already in the notebook.",
  input_schema: {
    type: "object",
    properties: { cell: { type: "integer", description: "1-based cell number of a code cell." } },
    required: ["cell"],
  },
};

export const NOTEBOOK_SET_CELLS_TOOL = {
  name: "notebook_set_cells",
  description: "Replace the entire cell list of the open notebook at once (1–200 cells). Use when restructuring, translating, reordering, or rewriting the whole notebook. Execute immediately when the user's request is clear (the user has a 1-click Undo button on the tool card).",
  input_schema: {
    type: "object",
    properties: {
      cells: {
        type: "array",
        description: "Complete ordered list of cells (1–200).",
        items: NOTEBOOK_CELL_ITEM_SCHEMA,
      },
    },
    required: ["cells"],
  },
};

export const NOTEBOOK_RUN_ALL_TOOL = {
  name: "notebook_run_all",
  description: "Run all code cells in the open notebook in order and report each cell's output, errors, and challenge status.",
  input_schema: {
    type: "object",
    properties: {},
  },
};

export const NOTEBOOK_CLEAR_OUTPUTS_TOOL = {
  name: "notebook_clear_outputs",
  description: "Clear printed outputs from one code cell (when cell is given) or from all cells in the open notebook (when cell is omitted).",
  input_schema: {
    type: "object",
    properties: {
      cell: { type: "integer", description: "Optional 1-based cell number. Omit to clear all cells." },
    },
  },
};

export const NOTEBOOK_LIST_FILES_TOOL = {
  name: "notebook_list_files",
  description: "List all files currently in the notebook's virtual workspace (uploaded images, data files, helper scripts, and published assets).",
  input_schema: {
    type: "object",
    properties: {},
  },
};

export const NOTEBOOK_READ_FILE_TOOL = {
  name: "notebook_read_file",
  description: "Read a text file from the notebook's virtual workspace (e.g. .m, .cpp, .txt, .csv, .json). For binary/image files, returns file metadata (name, mime, size).",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Filename or path in the workspace (e.g. 'data.txt' or 'helper.m')." },
    },
    required: ["path"],
  },
};

export const NOTEBOOK_WRITE_FILE_TOOL = {
  name: "notebook_write_file",
  description: "Create or overwrite a text file in the notebook's virtual workspace (e.g. 'input.txt', 'helper.m', 'data.csv').",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Filename or path in the workspace." },
      content: { type: "string", description: "Text content to write to the file." },
      mime: { type: "string", description: "Optional MIME type (defaults to 'text/plain')." },
    },
    required: ["path", "content"],
  },
};

export const NOTEBOOK_DELETE_FILE_TOOL = {
  name: "notebook_delete_file",
  description: "Delete a file from the notebook's virtual workspace (Current Folder). Call directly when the user specifies the file — do NOT ask for text confirmation first, because the UI automatically shows an inline confirmation card.",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Filename in the workspace to delete." },
    },
    required: ["path"],
  },
};

export const NOTEBOOK_RENAME_FILE_TOOL = {
  name: "notebook_rename_file",
  description: "Rename a file in the notebook's virtual workspace (Current Folder).",
  input_schema: {
    type: "object",
    properties: {
      from: { type: "string", description: "Current filename." },
      to: { type: "string", description: "New filename (no slashes)." },
    },
    required: ["from", "to"],
  },
};

export const NOTEBOOK_LIST_SAMPLES_TOOL = {
  name: "notebook_list_samples",
  description: "List the built-in platform sample images available in Current Folder -> Samples, showing which ones are already loaded and which can be added.",
  input_schema: {
    type: "object",
    properties: {},
  },
};

export const NOTEBOOK_ADD_FROM_SAMPLES_TOOL = {
  name: "notebook_add_from_samples",
  description: "Add one or more built-in platform sample images from Current Folder -> Samples into the active notebook workspace so code cells can use them (e.g. imread).",
  input_schema: {
    type: "object",
    properties: {
      names: { type: "array", items: { type: "string" }, description: "Sample filenames to add (e.g. ['pepper.png'])." },
      all: { type: "boolean", description: "Set true to add all missing sample images at once." },
    },
  },
};

export const NOTEBOOK_SEARCH_CELLS_TOOL = {
  name: "notebook_search_cells",
  description: "Search for a keyword, variable name, or regex across all cells in the open notebook (useful when a large notebook exceeds context limits). Returns matching cell numbers, types, line numbers, and snippets.",
  input_schema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Text or regular expression to search for." },
      caseSensitive: { type: "boolean", description: "Match case (default false)." },
      regexp: { type: "boolean", description: "Treat query as regular expression (default false)." },
      cellType: { type: "string", enum: ["all", "code", "markdown"], description: "Filter by cell type (default 'all')." },
    },
    required: ["query"],
  },
};

// ── Authoring & Management Tools (Parity with MCP) ──────────────────────────

export const CREATE_NOTEBOOK_TOOL = {
  name: "create_notebook",
  description:
    "Create a new interactive executable notebook (MATLAB or C++) and save it directly in the user's library («محتواي»). " +
    "The code is run once after saving; fix any reported verification error with edit_item before concluding. " +
    "Execute immediately when the user asks to create a notebook; do not ask for confirmation or propose a draft first. " +
    "runtime MUST be 'matlab', 'cpp', 'python' or 'rust'. language is 'ar' or 'en' (defaults to 'ar'). " +
    "Alternate short Markdown cells (explanations) with runnable code cells. Each cell must be clear and self-contained. " +
    "Math in Markdown must always be LaTeX ($...$ inline, $$...$$ display). " +
    "Optional 'challenge' object on code cells turns them into graded coding challenges evaluated on program stdout. " +
    "Optional 'folder' specifies the exact title of an existing folder or course to save inside.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Notebook title (1-200 chars)." },
      description: { type: "string", description: "Short summary of the notebook." },
      runtime: { type: "string", enum: ["matlab", "cpp", "python", "rust"], description: "Execution environment ('rust' for Rust online, 'matlab' for web MATLAB, 'cpp' for C++, 'python' for Python)." },
      language: { type: "string", enum: ["ar", "en"], description: "Language for markdown explanations. Defaults to 'ar'." },
      source: { type: "string", description: "Direct URL to source material, or empty string." },
      folder: { type: "string", description: "Exact title of an existing folder or course to place the notebook inside." },
      cells: {
        type: "array",
        description: "Ordered cells (1-200 cells).",
        items: NOTEBOOK_CELL_ITEM_SCHEMA,
      },
    },
    required: ["title", "runtime", "cells"],
  },
};

export const EDIT_ITEM_TOOL = {
  name: "edit_item",
  description:
    "Edit an existing quiz, lesson, notebook, folder, or course in «محتواي». Preferred tool for targeted or batched edits without rewriting the entire item. " +
    "Execute immediately when the user's requested edit is clear. " +
    "Identify the item using `targetTitle` (matched exactly against one of the titles in the user's library). " +
    "To rename or update description, pass `newTitle` and/or `description`. " +
    "To modify questions, sections, blocks, or cells without resending the entire item, pass atomic operations in `patch.ops`: " +
    "For quizzes: set_question{at, question}, set_questions{updates:[{at, question}, ...]} (batched update), insert_question{at, question}, append_questions{questions}, delete_question{at}, move_question{at, to}. " +
    "For notebooks: set_cell{at, cell}, insert_cell{at, cell}, append_cells{cells}, delete_cell{at}, move_cell{at, to}. " +
    "For lessons: set_section{at, section}, insert_section{at, section}, append_sections{sections}, delete_section{at}, move_section{at, to}, set_block{section, at, block}, insert_block{section, at, block}, append_blocks{section, blocks}, delete_block{section, at}, move_block{section, at, to}. " +
    "For all items: replace_text{find, replace} to search and replace text across all strings in the item. Positions are 1-based.",
  input_schema: {
    type: "object",
    properties: {
      targetTitle: { type: "string", description: "Exact title of the existing item to edit." },
      newTitle: { type: "string", description: "Optional new title to rename the item." },
      description: { type: "string", description: "Optional new description." },
      patch: {
        type: "object",
        description: "Atomic patch operations object: { meta?: {title, description, source, runtime}, ops?: [...] }",
        properties: {
          meta: {
            type: "object",
            properties: {
              title: { type: "string" },
              description: { type: "string" },
              source: { type: "string" },
              runtime: { type: "string" },
            },
          },
          ops: {
            type: "array",
            items: {
              type: "object",
              properties: {
                op: { type: "string" },
                at: { type: "integer" },
                to: { type: "integer" },
                section: { type: "integer" },
                find: { type: "string" },
                replace: { type: "string" },
                question: QUESTION_ITEM_SCHEMA,
                questions: { type: "array", items: QUESTION_ITEM_SCHEMA },
                updates: {
                  type: "array",
                  description: "For set_questions: list of {at, question} batched replacements (1-based `at`).",
                  items: {
                    type: "object",
                    properties: {
                      at: { type: "integer" },
                      question: QUESTION_ITEM_SCHEMA,
                    },
                    required: ["at", "question"],
                  },
                },
                cell: NOTEBOOK_CELL_ITEM_SCHEMA,
                cells: { type: "array", items: NOTEBOOK_CELL_ITEM_SCHEMA },
                sectionItem: LESSON_SECTION_SCHEMA,
                sections: { type: "array", items: LESSON_SECTION_SCHEMA },
                block: LESSON_BLOCK_SCHEMA,
                blocks: { type: "array", items: LESSON_BLOCK_SCHEMA },
              },
              required: ["op"],
            },
          },
        },
      },
      questions: { type: "array", items: QUESTION_ITEM_SCHEMA, description: "Optional full questions replacement for a quiz." },
      sections: { type: "array", items: LESSON_SECTION_SCHEMA, description: "Optional full sections replacement for a lesson." },
      cells: { type: "array", items: NOTEBOOK_CELL_ITEM_SCHEMA, description: "Optional full cells replacement for a notebook." },
    },
    required: ["targetTitle"],
  },
};

export const GET_AUTHORING_GUIDE_TOOL = {
  name: "get_authoring_guide",
  description:
    "Retrieve authoritative guidelines, specifications, quality rules, and JSON schemas for authoring or converting quizzes, lessons, and notebooks in Basmagi platform. Call topic='convert' when converting existing files or Google Drive folders.",
  input_schema: {
    type: "object",
    properties: {
      topic: {
        type: "string",
        enum: ["all", "workflow", "convert", "quiz", "lesson", "notebook", "markdown"],
        description: "Guide topic. Defaults to 'all'.",
      },
    },
  },
};

// YouTube tools (the in-app AI agent only: personal content lives in the browser,
// so the server never sees it). Handled client-side by youtube-agent-tools.js.
export const SEARCH_YOUTUBE_TOOL = {
  name: "search_youtube",
  description:
    "Search YouTube for videos and return up to 10 results with title, channel, and watch URL. Read-only. " +
    "Use it when the user wants to find a video; save one with add_youtube only when the user asks to save it.",
  input_schema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Search text, up to 100 characters." },
    },
    required: ["query"],
  },
};

export const LIST_YOUTUBE_TOOL = {
  name: "list_youtube",
  description:
    "List the YouTube videos and playlists saved in the user's library («محتواي»), optionally filtered by kind or by title text. Read-only.",
  input_schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["video", "playlist", "all"], description: "Default \"all\"." },
      query: { type: "string", description: "Optional text to match against titles." },
    },
  },
};

export const SUMMARIZE_YOUTUBE_TOOL = {
  name: "summarize_youtube",
  description:
    "Read a YouTube video's actual content so you can summarize it, explain it, or build a lesson/quiz from it. Give a YouTube URL, a bare video ID, or the title of a video saved in the user's library. " +
    "It returns the video's transcript with timestamps (human captions when available, otherwise auto-generated), in parts for long videos: pass `part` (1, 2, …) to read the next part, and read all parts before writing a full summary. " +
    "If the video has no transcript it returns the title and description only and says so — then tell the user the summary is based on the description, and never invent what was said. " +
    "Read-only. To keep the result, offer create_lesson (or create_quiz) afterwards; do not save anything unless the user asks.",
  input_schema: {
    type: "object",
    properties: {
      video: { type: "string", description: "A YouTube watch, youtu.be, or Shorts URL, a bare 11-character video ID, or the exact title of a saved video." },
      part: { type: "integer", description: "Which part of a long transcript to read. Default 1." },
      language: { type: "string", description: "Preferred caption language code, e.g. \"ar\" or \"en\". Optional." },
    },
    required: ["video"],
  },
};

export const REMOVE_YOUTUBE_TOOL = {
  name: "remove_youtube",
  description:
    "Remove a saved YouTube video or playlist from the user's library («محتواي»). It moves to the trash and the user can undo it from the tool card. " +
    "Identify it by its exact title (as shown by list_youtube) or its YouTube URL/ID. Call this tool directly when the user asks to remove it — do NOT ask for text confirmation first, because the UI automatically shows an inline confirmation card. Use move_item (not this) to move it to another folder.",
  input_schema: {
    type: "object",
    properties: {
      item: { type: "string", description: "Exact title, YouTube URL, video ID or playlist ID of the saved item." },
    },
    required: ["item"],
  },
};

export const ADD_YOUTUBE_TOOL = {
  name: "add_youtube",
  description:
    "Save a YouTube video or playlist into the user's library («محتواي») in the current folder. Give a YouTube URL or a bare video ID. " +
    "A playlist URL is saved as ONE card (up to 200 items), not one card per video. A watch URL that also has a list parameter is saved as the single video. " +
    "Titles, channels, and thumbnails come from YouTube and are read-only. Only call this when the user asks to save something.",
  input_schema: {
    type: "object",
    properties: {
      url: { type: "string", description: "A YouTube watch, youtu.be, Shorts, or playlist URL, or a bare 11-character video ID." },
    },
    required: ["url"],
  },
};

export const CREATE_FILE_TOOL = {
  name: "create_file",
  description:
    "Create a standalone downloadable and previewable text-based file card in the chat (e.g., .txt, .md, .js, .ts, .py, .m, .html, .css, .json, .csv, .sql, .cpp, .c, .xml, .yaml, etc.). " +
    "Use this when the user asks to create, write, or export a text/code/markdown/html file. " +
    "Do NOT use this for .pdf files (use create_pdf instead) and do NOT use this to write files inside an open Notebook workspace (use notebook_write_file for that).",
  input_schema: {
    type: "object",
    properties: {
      filename: {
        type: "string",
        description: "File name including extension, e.g. 'summary.md', 'solver.py', 'matrix.m', 'page.html', 'notes.txt'.",
      },
      content: {
        type: "string",
        description: "Full UTF-8 text content of the file.",
      },
      title: {
        type: "string",
        description: "Optional short display title for the file card.",
      },
      language: {
        type: "string",
        description: "Optional language or format hint (e.g., 'markdown', 'python', 'matlab', 'javascript', 'html').",
      },
    },
    required: ["filename", "content"],
  },
};

export const EDIT_PDF_TOOL = {
  name: "edit_pdf",
  description:
    "Change part of a PDF you already created in this conversation without resending its whole Markdown. " +
    "Prefer this over create_pdf for any modification.",
  input_schema: {
    type: "object",
    properties: {
      filename: { type: "string", description: "File name of the existing PDF." },
      edits: {
        type: "array",
        description: "Replacements applied in order to the PDF's Markdown source.",
        items: {
          type: "object",
          properties: {
            old_str: { type: "string", description: "Exact text that occurs once in the source." },
            new_str: { type: "string", description: "Replacement text (empty to delete)." },
          },
          required: ["old_str", "new_str"],
        },
      },
    },
    required: ["filename", "edits"],
  },
};

export const LOAD_SKILL_TOOL = {
  name: "load_skill",
  description:
    "Load the full instructions (SKILL.md) and list of bundled reference files for an enabled skill listed in <session_context> -> Available skills. Call this when a user request matches a skill's description or trigger, before drafting your response.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Exact skill name from the Available skills list." },
    },
    required: ["name"],
  },
};

export const READ_SKILL_RESOURCE_TOOL = {
  name: "read_skill_resource",
  description:
    "Read a bundled reference, template, or asset file inside an installed skill (e.g. 'references/checklist.md'). Use the file paths returned by load_skill.",
  input_schema: {
    type: "object",
    properties: {
      skillName: { type: "string", description: "Exact skill name." },
      path: { type: "string", description: "Relative path inside the skill bundle." },
    },
    required: ["skillName", "path"],
  },
};

export const CREATE_SKILL_TOOL = {
  name: "create_skill",
  description:
    "Create and install a new reusable custom skill (Claude Code / Claude.ai SKILL.md format) directly into the user's Skills library. Use when the user asks you to create, save, or distill a skill from the conversation, workflow, or experience. It becomes immediately available in the «المهارات» panel and as a /skill-name slash command.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Short slug identifier, e.g. 'exam-math-formatter'." },
      displayName: { type: "string", description: "Human-readable display title (Arabic or English)." },
      description: { type: "string", description: "Concise 1-2 sentence summary of when to use this skill." },
      body: { type: "string", description: "Complete Markdown instructions for SKILL.md." },
      allowedTools: { type: "array", items: { type: "string" }, description: "Optional recommended tool names." },
      resources: { type: "object", description: "Optional map of relative path -> text content (e.g. templates/rubric.md)." },
    },
    required: ["name", "description", "body"],
  },
};

export const EDIT_SKILL_TOOL = {
  name: "edit_skill",
  description:
    "Update an EXISTING custom skill (never use create_skill for this). Call load_skill first to read the current SKILL.md. Prefer small 'edits' for targeted changes; pass 'body' only to rewrite it. Fields you omit are kept. Built-in skills are read-only.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Exact name of the existing skill." },
      edits: {
        type: "array",
        description: "Search-and-replace edits applied to SKILL.md in order.",
        items: {
          type: "object",
          properties: {
            oldText: { type: "string", description: "Text that occurs exactly once in SKILL.md." },
            newText: { type: "string", description: "Replacement text." },
          },
          required: ["oldText", "newText"],
        },
      },
      body: { type: "string", description: "Complete new SKILL.md instructions (full rewrite)." },
      displayName: { type: "string", description: "New display title." },
      description: { type: "string", description: "New short description." },
      allowedTools: { type: "array", items: { type: "string" }, description: "Replaces the recommended tool names." },
      resources: { type: "object", description: "Map of relative path -> text to add or overwrite." },
    },
    required: ["name"],
  },
};

export const SUGGEST_PLUGIN_TOOL = {
  name: "suggest_plugin",
  description:
    "Recommend one built-in code plugin when running code would clearly help the request: python (data, plots, image processing), " +
    "matlab (MATLAB code on images) or cpp. Shows a card; only the user can turn the plugin on or download it. Suggest each at most once per conversation.",
  input_schema: {
    type: "object",
    properties: {
      plugin: { type: "string", enum: ["python", "matlab", "cpp", "rust", "sql"] },
      reason: { type: "string", description: "One short sentence, in the user's language, on why it helps." },
    },
    required: ["plugin"],
  },
};

export const RUN_PYTHON_TOOL = {
  name: "run_python",
  description:
    "Run Python in the user's browser and show the output, plots and files in the chat. Use it whenever a real computation, " +
    "data analysis, plot or image operation is needed instead of guessing the result. NumPy, Matplotlib and Pillow are available; " +
    "SciPy, scikit-image, OpenCV, pandas and scikit-learn only if the user downloaded them. No internet, no pip, no input(). " +
    "Files attached or created in this chat are in the working folder, open them by name. Variables persist between calls. " +
    "Use plt.show(), img.show() or cv2.imshow() to show images, and write files to hand them to the user.",
  input_schema: {
    type: "object",
    properties: { code: { type: "string", description: "Complete Python code to run." } },
    required: ["code"],
  },
};

export const RUN_MATLAB_TOOL = {
  name: "run_matlab",
  description:
    "Run MATLAB code in the browser (an educational subset focused on image processing) and show printed output, figures and written images in the chat. " +
    "Images attached to the chat are readable with imread by file name, as are samples such as cameraman.tif and peppers.png. " +
    "Variables persist between calls. No camera, video or input().",
  input_schema: { type: "object", properties: { code: { type: "string", description: "MATLAB code to run." } }, required: ["code"] },
};

export const RUN_CPP_TOOL = {
  name: "run_cpp",
  description:
    "Compile and run one C++17 program and show its output in the chat. Give a complete program with main(). It cannot prompt the user: pass all input in stdin. " +
    "Text files of the chat can be opened by name when the local compiler is used.",
  input_schema: {
    type: "object",
    properties: { code: { type: "string", description: "Complete C++ program." }, stdin: { type: "string", description: "Everything the program reads from cin." } },
    required: ["code"],
  },
};

export const RUN_RUST_TOOL = {
  name: "run_rust",
  description:
    "Compile and run one Rust program (standard library only, no crates) with the online compiler and show its output in the chat. Give a complete program with fn main(). It cannot prompt the user: pass all input in stdin.",
  input_schema: {
    type: "object",
    properties: { code: { type: "string", description: "Complete Rust program." }, stdin: { type: "string", description: "Everything the program reads from stdin." } },
    required: ["code"],
  },
};

export const RUN_SQL_TOOL = {
  name: "run_sql",
  description:
    "Run SQLite statements in the user's browser and show the result tables. Attached .db files are opened, .sql files executed, and each .csv becomes a table named after the file. The database persists within the chat.",
  input_schema: { type: "object", properties: { code: { type: "string", description: "SQL statements." } }, required: ["code"] },
};

export const ASK_USER_TOOL = {
  name: "ask_user",
  description:
    "Ask the user 1–5 structured interactive questions in chat (single choice, multi-select, or free-text essay) with clickable option cards and an optional custom answer field. Use this whenever the user says 'ask me the context you need first' or when critical details are missing — prefer this over asking plain-text questions.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Optional short heading for the question card." },
      questions: {
        type: "array",
        description: "Ordered list of questions (1–5).",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "Short unique id for the question." },
            question: { type: "string", description: "Clear question text. Markdown allowed; wrap math in $...$." },
            type: { type: "string", enum: ["single", "multi", "text"], description: "single = radio buttons, multi = checkboxes, text = free-text essay." },
            options: { type: "array", items: { type: "string" }, description: "Clickable choices for single/multi questions." },
            allowCustom: { type: "boolean", description: "Allow a custom typed answer (default true for single/multi)." },
            placeholder: { type: "string", description: "Optional placeholder for text/custom input." },
          },
          required: ["question", "type"],
        },
      },
    },
    required: ["questions"],
  },
};

export const CREATE_PDF_TOOL = {
  name: "create_pdf",
  description:
    "Create a downloadable and previewable PDF file by writing structured Markdown that is converted to PDF. " +
    "Use this whenever the user asks to create, generate, or export a PDF document (summaries, study guides, cheat sheets, reports, etc.).",
  input_schema: {
    type: "object",
    properties: {
      filename: {
        type: "string",
        description: "Desired PDF file name (e.g., 'study-guide.pdf'). '.pdf' is appended automatically if omitted.",
      },
      title: {
        type: "string",
        description: "Document title shown on the file card and at the top of the PDF.",
      },
      markdown: {
        type: "string",
        description: "Structured Markdown content (headings, paragraphs, bullet/numbered lists, code blocks, bold/italic, tables) to convert into PDF.",
      },
      direction: {
        type: "string",
        enum: ["auto", "rtl", "ltr"],
        description: "Text direction for the PDF layout. Defaults to 'auto'.",
      },
      theme: {
        type: "string",
        enum: ["light", "dark"],
        description: "Page background theme. Defaults to 'light'.",
      },
    },
    required: ["filename", "title", "markdown"],
  },
};

export const ACTIVATE_TOOLS_TOOL = {
  name: "activate_tools",
  description:
    "Load extra tools before using them. The available groups are listed in <session_context>. The loaded tools are available from your next step.",
  input_schema: {
    type: "object",
    properties: { groups: { type: "array", items: { type: "string" }, description: "Group ids to load, e.g. [\"youtube\"]." } },
    required: ["groups"],
  },
};

export const UPDATE_PLAN_TOOL = {
  name: "update_plan",
  description:
    "Show and track a short checklist. Use for requests with 3 or more steps. Send the FULL list every time and update it as you finish each step (max 20 steps).",
  input_schema: {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: { title: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "done", "blocked"] } },
          required: ["title", "status"],
        },
      },
    },
    required: ["steps"],
  },
};

export const SAVE_MEMORY_TOOL = {
  name: "save_memory",
  description:
    "Remember a durable study fact the user stated (goal, preferred style or difficulty, exam date, weak topic, course) for future chats. Memory is organised by topic: reuse an existing topic title from the learner profile when the fact belongs there. Save only what the user said themselves; never passwords, keys, health or other sensitive data.",
  input_schema: {
    type: "object",
    properties: {
      topic: { type: "string", description: "Short topic title, e.g. a subject or 'Preferences'." },
      fact: { type: "string", description: "One short sentence (max 300 characters). Include dates as YYYY-MM-DD." },
      summary: { type: "string", description: "Updated one-sentence summary of the whole topic." },
      replaces: { type: "string", description: "Exact existing line this fact replaces." },
    },
    required: ["topic", "fact"],
  },
};

export const DELETE_MEMORY_TOOL = {
  name: "delete_memory",
  description: "Forget something when the user asks or it is no longer true. Pass the topic id shown in the learner profile; add `fact` (the exact line) to remove only that line.",
  input_schema: { type: "object", properties: { id: { type: "string" }, fact: { type: "string" } }, required: ["id"] },
};

export const RUN_SUBAGENT_TOOL = {
  name: "run_subagent",
  description:
    "Delegate a self-contained research or reading task to a sub-agent with its own context and read-only tools; only its report returns to you. Use it for work that needs several searches or long reads. Call it several times in one step to run sub-agents in parallel. It cannot see this conversation, so the task must include every id, name and requirement it needs.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string", description: "Short label shown to the user." },
      task: { type: "string", description: "Complete instructions and what to report back." },
    },
    required: ["title", "task"],
  },
};

export const VIEW_IMAGE_TOOL = {
  name: "view_image",
  description:
    "Look at one image inside a lesson, quiz or notebook, or one page of a PDF in this chat, attached by the user or generated by create_pdf/edit_pdf (source=pdf: index is the page number, name is the file name). Call it only when you need to see the picture. source=lesson or quiz needs id (also use lesson for a saved platform notebook). source=notebook_markdown or notebook_output reads the notebook open on this page and takes the 1-based cell number; notebook_output is for figures a run produced (run the cell first).",
  input_schema: {
    type: "object",
    properties: {
      source: { type: "string", enum: ["lesson", "quiz", "notebook_markdown", "notebook_output", "pdf"] },
      name: { type: "string", description: "PDF file name in this chat (default: the latest PDF)." },
      id: { type: "string", description: "Lesson or quiz id." },
      cell: { type: "integer", description: "1-based notebook cell number." },
      index: { type: "integer", description: "1-based image number inside that item or cell (default 1)." },
    },
    required: ["source"],
  },
};

export const OCR_IMAGE_TOOL = {
  name: "ocr_image",
  description:
    "Extract text from an image (Arabic + English OCR) inside a lesson, quiz, notebook, PDF page, or an image attached in this chat. Use this when reading text from screenshots, handwritten/printed notes, or images on text-only models (like DeepSeek).",
  input_schema: {
    type: "object",
    properties: {
      source: { type: "string", enum: ["attachment", "lesson", "quiz", "notebook_markdown", "notebook_output", "pdf"] },
      name: { type: "string", description: "Attachment or PDF file name in this chat (optional; defaults to latest)." },
      id: { type: "string", description: "Lesson or quiz id." },
      cell: { type: "integer", description: "1-based notebook cell number." },
      index: { type: "integer", description: "1-based image number inside that item or cell (default 1)." },
      lang: { type: "string", description: "OCR languages (default \"ara+eng\")." },
    },
    required: ["source"],
  },
};

export const GET_QUIZ_HISTORY_TOOL = {
  name: "get_quiz_history",
  description:
    "Read the user's quiz attempts on this device: recent scores, per-quiz averages, weakest quizzes and recently missed questions. Call it before advising what to study or review. Optional query filters by title, category or question text.",
  input_schema: {
    type: "object",
    properties: { limit: { type: "integer", description: "Attempts to list (default 10, max 30)." }, query: { type: "string" } },
  },
};

export const DIGEST_SOURCE_TOOL = {
  name: "digest_source",
  description:
    "Read a long source (YouTube video, attached quiz, or attached lesson/notebook) in full and get back a compact fact sheet. Prefer it for long sources; use the fetch/summarize tools when you need the exact wording. id is the video link/title or the attached item's id.",
  input_schema: {
    type: "object",
    properties: {
      sourceType: { type: "string", enum: ["youtube", "quiz", "lesson"] },
      id: { type: "string" },
      focus: { type: "string", description: "What to extract." },
    },
    required: ["sourceType", "id"],
  },
};
