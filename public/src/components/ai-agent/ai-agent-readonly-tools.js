// =============================================================================
// public/src/components/ai-agent/ai-agent-readonly-tools.js
// Read-only AI Agent tool-call handlers: search_library, parse_item_info,
// get_user_activity. Extracted out of user-content-view.js so that any
// chat panel wired with HOME_PAGE_SYSTEM_PROMPT (which tells the model
// these three tools exist — see ai-agent-default-prompts.js) can actually
// answer them, without needing user-content-view.js's own write-side tools
// (create_quiz/edit_quiz/delete_quiz/create_folder/create_course/
// move_item), which depend on page-local state (folder tree context,
// re-rendering the grid) that only makes sense on the home page itself.
//
// Kept dependency-free of both user-content-view.js and
// ai-agent-attach-launcher.js/ai-agent.js — only pulls in the already
// DOM-free, headless helpers (ai-agent-library-search.js,
// ai-agent-item-lookup.js, storage-helpers.js), the same pattern
// ai-agent-item-lookup.js's own header comment documents for avoiding a
// three-file import cycle back into ai-agent-chat.js.
// =============================================================================

import { getFromStorage } from "../../shared/storage-helpers.js";
import { searchLibrary, resolveLibraryItemById } from "./ai-agent-library-search.js";
import { listRecentUserItems, resolveUserItemById } from "./ai-agent-item-lookup.js";
import { paginateResult } from "./ai-agent-attachment-tools.js";
import { lintQuizQuestions } from "./core/quiz-lint.js";

/**
 * Handles `search_library` — see api/ai-agent/_tools.js's own comment on
 * why this (and parse_item_info/get_user_activity below) are resolved
 * entirely client-side rather than on the server: half the data
 * (basmagi_library) only exists in this browser's localStorage, and the
 * other half (platform courses/quizzes) is already fully
 * client-resolvable via the manifest with no server round-trip needed.
 *
 * Formats a compact, model-readable listing rather than raw JSON —
 * matches fetch_attached_quiz's own precedent of returning readable text
 * (see openAIAgentWithAttachment in ai-agent-attach-launcher.js) rather
 * than a JSON blob the model would have to re-parse conceptually anyway.
 * @param {{name: string, input: {query: string, scope?: string}}} toolCall
 * @returns {Promise<string>}
 */
// English labels: the model reads these results, and Arabic headers around the data would pull its reply towards Arabic.
const KIND_LABELS = { quiz: "quiz", course: "course", folder: "folder", lesson: "lesson", notebook: "notebook", youtube_video: "youtube_video", youtube_playlist: "youtube_playlist" };

/** "notebook" for a notebook (kind "lesson" + itemType "notebook"), "youtube_video" for a video, … */
function kindLabel(item) {
    if (item?.itemType === "notebook") return KIND_LABELS.notebook;
    return KIND_LABELS[item?.itemType] || KIND_LABELS[item?.kind] || item?.kind || "item";
}

export async function handleSearchLibraryToolCall(toolCall) {
    const { query, scope } = toolCall?.input || {};
    if (!query || !query.trim()) {
        const err = new Error("search_library called without a query");
        err.userMessage = "الرجاء تحديد كلمة بحث.";
        throw err;
    }

    const { mine, platform } = await searchLibrary(query.trim(), { scope });

    const formatSection = (label, items) => {
        if (!items.length) return `${label}: no results.`;
        const lines = items.map((it) => {
            const where = it.location ? ` — ${it.location}` : "";
            return `  - [${kindLabel(it)}] ${it.title} (id: ${it.id})${where}`;
        });
        return `${label}:\n${lines.join("\n")}`;
    };

    const sections = [];
    if (scope !== "platform") sections.push(formatSection("Results from the user's library", mine));
    if (scope !== "mine") sections.push(formatSection("Results from the platform's main page", platform));

    return `Search results for "${query.trim()}":\n\n${sections.join("\n\n")}`;
}

function clipLine(str, max = 100) {
    const s = String(str || "").replace(/\s+/g, " ").trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function questionKindTag(q) {
    if (q?.questionKind === "complete") return "COMPLETE";
    const opts = Array.isArray(q?.options) ? q.options : [];
    if (!opts.length) return "ESSAY";
    if (opts.length === 2) {
        const joined = opts.map((o) => String(o || "").trim().toLowerCase()).join("|");
        if (joined === "true|false" || joined === "false|true" || joined === "صح|خطأ" || joined === "خطأ|صح") {
            return "TF";
        }
    }
    return "MCQ";
}

function formatQuestionAnswer(q) {
    if (q?.questionKind === "complete") return "inline";
    if (Array.isArray(q?.correct)) return `[${q.correct.join(",")}]`;
    if (Number.isInteger(q?.correct)) return `[${q.correct}]`;
    return q?.answer ? "text" : "none";
}

/**
 * Formats a compact, ~1-line-per-item numbered outline for a quiz, lesson,
 * notebook, folder, or course so large items fit easily in a single call.
 * Pure helper (no DOM).
 */
export function formatItemOutline(item, { start, end } = {}) {
    const payload = item?.payload;
    if (!payload) return item?.summary || "(no further details are available)";
    const label = kindLabel(item);

    if (label === "quiz" || Array.isArray(payload.questions)) {
        const questions = Array.isArray(payload.questions) ? payload.questions : [];
        if (!questions.length) return "Quiz has 0 questions.";
        const s = Math.max(1, Math.min(Number.isInteger(start) && start >= 1 ? start : 1, questions.length));
        const e = Math.max(s, Math.min(Number.isInteger(end) && end >= 1 ? end : questions.length, questions.length));
        const lines = [];
        for (let i = s - 1; i < e; i++) {
            const q = questions[i] || {};
            const tag = questionKindTag(q);
            const prompt = clipLine(q.q || q.question || q.prompt || "");
            const ans = formatQuestionAnswer(q);
            const exp = q.explanation && String(q.explanation).trim() ? "yes" : "no";
            lines.push(`${i + 1}. [${tag}] ${prompt} | ans: ${ans} | exp: ${exp}`);
        }
        const header = e - s + 1 < questions.length
            ? `Showing questions ${s}-${e} of ${questions.length}:`
            : `Total: ${questions.length} question${questions.length === 1 ? "" : "s"}.`;
        const lint = lintQuizQuestions(questions).summary;
        return [header, ...(lint ? [lint] : []), ...lines].join("\n");
    }

    if (label === "notebook" || Array.isArray(payload?.content?.cells) || Array.isArray(payload?.cells)) {
        const cells = payload?.content?.cells || payload?.cells || [];
        if (!cells.length) return "Notebook has 0 cells.";
        const lines = cells.map((c, i) => {
            const type = c?.type === "code" ? "CODE" : "MD";
            const preview = clipLine(c?.source || "", 90);
            const chal = c?.challenge ? " | challenge" : "";
            return `${i + 1}. [${type}] ${preview}${chal}`;
        });
        return `Total: ${cells.length} cell${cells.length === 1 ? "" : "s"}.\n${lines.join("\n")}`;
    }

    if (label === "lesson" || Array.isArray(payload?.content?.sections) || Array.isArray(payload?.sections)) {
        const sections = payload?.content?.sections || payload?.sections || [];
        if (!sections.length) return "Lesson has 0 sections.";
        const lines = sections.map((sec, i) => {
            const blocks = Array.isArray(sec?.blocks) ? sec.blocks : [];
            const qCount = blocks.filter((b) => b?.type === "question").length;
            const info = blocks.length ? `${blocks.length} block${blocks.length === 1 ? "" : "s"}${qCount ? `, ${qCount} Q` : ""}` : "text";
            return `${i + 1}. ${clipLine(sec?.title || "Untitled section", 80)} (${info})`;
        });
        return `Total: ${sections.length} section${sections.length === 1 ? "" : "s"}.\n${lines.join("\n")}`;
    }

    return item?.summary || JSON.stringify(payload);
}

/**
 * Formats readable plain text for an item (more detail than outline, lighter than JSON).
 */
export function formatItemText(item, { start, end } = {}) {
    const payload = item?.payload;
    if (!payload) return item?.summary || "(no further details are available)";
    const label = kindLabel(item);

    if (label === "quiz" || Array.isArray(payload.questions)) {
        const questions = Array.isArray(payload.questions) ? payload.questions : [];
        if (!questions.length) return "Quiz has 0 questions.";
        const s = Math.max(1, Math.min(Number.isInteger(start) && start >= 1 ? start : 1, questions.length));
        const e = Math.max(s, Math.min(Number.isInteger(end) && end >= 1 ? end : questions.length, questions.length));
        const blocks = [];
        for (let i = s - 1; i < e; i++) {
            const q = questions[i] || {};
            const lines = [`Q${i + 1}. ${q.q || q.question || q.prompt || ""}`];
            if (Array.isArray(q.options) && q.options.length) {
                q.options.forEach((opt, oi) => lines.push(`  [${oi}] ${opt}`));
            }
            lines.push(`  Answer: ${formatQuestionAnswer(q)}${q.answer ? ` (${q.answer})` : ""}`);
            if (q.explanation) lines.push(`  Explanation: ${q.explanation}`);
            blocks.push(lines.join("\n"));
        }
        const lint = lintQuizQuestions(questions).summary;
        const header = `Questions ${s}-${e} of ${questions.length}:`;
        return [header, ...(lint ? [lint] : []), "", blocks.join("\n\n")].join("\n");
    }

    return formatItemOutline(item, { start, end });
}

/**
 * Handles `parse_item_info` — resolves an id against the user's own
 * library first (instant, no network), falling back to platform content
 * (see resolveLibraryItemById's own doc comment).
 * Supports format: "outline" (default, compact numbered list), "text", or "json",
 * plus `part` pagination and optional `start`/`end` 1-based range for quizzes.
 * @param {{name: string, input: {id: string, kind?: string, format?: string, part?: number, start?: number, end?: number}}} toolCall
 * @returns {Promise<string>}
 */
export async function handleParseItemInfoToolCall(toolCall) {
    const { id, kind, format = "outline", part, start, end } = toolCall?.input || {};
    if (!id) {
        const err = new Error("parse_item_info called without an id");
        err.userMessage = "لم يتم تحديد العنصر المطلوب.";
        throw err;
    }

    const item = await resolveLibraryItemById(id, kind);
    if (!item) {
        const err = new Error(`parse_item_info: no item with id "${id}" found`);
        err.userMessage = "تعذر العثور على العنصر المطلوب.";
        throw err;
    }

    const range = {
        start: Number.isInteger(Number(start)) && Number(start) >= 1 ? Number(start) : undefined,
        end: Number.isInteger(Number(end)) && Number(end) >= 1 ? Number(end) : undefined,
    };

    let body;
    if (format === "json") {
        const payload = item.payload;
        if (payload && Array.isArray(payload.questions) && (range.start || range.end)) {
            const total = payload.questions.length;
            const s = Math.max(1, Math.min(range.start || 1, total));
            const e = Math.max(s, Math.min(range.end || total, total));
            const sliced = { ...payload, questions: payload.questions.slice(s - 1, e) };
            const lint = lintQuizQuestions(payload.questions).summary;
            body = `[Questions ${s}-${e} of ${total}]${lint ? `\n${lint}` : ""}\n${JSON.stringify(sliced)}`;
        } else {
            const lint = payload && Array.isArray(payload.questions) ? lintQuizQuestions(payload.questions).summary : "";
            body = `${lint ? `${lint}\n` : ""}${payload ? JSON.stringify(payload) : (item.summary || "(no further details are available)")}`;
        }
    } else if (format === "text") {
        body = formatItemText(item, range);
    } else {
        body = formatItemOutline(item, range);
    }

    return paginateResult(`[${kindLabel(item)}: ${item.title}]\n${body}`, part);
}

/**
 * Handles `get_user_activity`. "last_created" is a straightforward
 * listRecentUserItems(limit=1) read; "last_taken_or_result" reads the
 * single `last_quiz_result` localStorage key (see quiz.js's own write
 * site) — this device tracks only the most recent attempt, not a full
 * history (quiz_state_{id} is just in-progress state, cleared on
 * completion, not a log), which GET_USER_ACTIVITY_TOOL's own description
 * already tells the model up front so it doesn't need to be told again
 * here as an apology — this handler just answers plainly from what
 * exists.
 * @param {{name: string, input: {which: string}}} toolCall
 * @returns {Promise<string>}
 */
export async function handleGetUserActivityToolCall(toolCall) {
    const { which } = toolCall?.input || {};

    if (which === "last_created") {
        const [latest] = listRecentUserItems("", 1);
        if (!latest) return "The user has not created any quiz yet.";
        const item = resolveUserItemById(latest.id);
        return `Last created quiz: ${item?.title || latest.title}${item?.summary ? ` — ${item.summary}` : ""}`;
    }

    if (which === "last_taken_or_result") {
        let result = null;
        try {
            result = JSON.parse(getFromStorage("last_quiz_result", "null"));
        } catch {
            result = null;
        }
        if (!result) return "The user has not taken any quiz on this device yet.";
        return `Last quiz taken: ${result.examTitle || "quiz"} — score: ${result.score ?? "?"}/${result.total ?? "?"} — questions: ${result.totalQuestions ?? result.questions?.length ?? 0}`;
    }

    const err = new Error(`get_user_activity called with unknown which="${which}"`);
    err.userMessage = "طلب غير معروف.";
    throw err;
}

/**
 * Dispatches by tool name across all three read-only tools. Any caller
 * wiring up toolNames: [..., "search_library", "parse_item_info",
 * "get_user_activity"] can pass this straight through (or fold it into a
 * bigger switch, as user-content-view.js's handleQuizToolCall does) rather
 * than re-listing the three cases itself.
 * @param {{name: string, input: object}} toolCall
 * @returns {Promise<string>}
 */
export async function handleReadOnlyLibraryToolCall(toolCall) {
    switch (toolCall?.name) {
        case "search_library":
            return handleSearchLibraryToolCall(toolCall);
        case "parse_item_info":
            return handleParseItemInfoToolCall(toolCall);
        case "get_user_activity":
            return handleGetUserActivityToolCall(toolCall);
        default: {
            const err = new Error(`Unknown tool call: ${toolCall?.name}`);
            err.userMessage = "أداة غير معروفة.";
            throw err;
        }
    }
}

/** Tool names this module can handle — shared by every caller's toolNames array. */
// Defined in ai-agent-page-tools.js (dependency-free, so tests can import it).
export { READONLY_LIBRARY_TOOL_NAMES } from "./ai-agent-page-tools.js";