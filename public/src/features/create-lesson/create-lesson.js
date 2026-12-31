import { LIBRARY_KEY } from "../../shared/library-key.js";
import { handleReadOnlyLibraryToolCall } from "../../components/ai-agent/ai-agent-readonly-tools.js";
// =============================================================================
// public/src/features/create-lesson/create-lesson.js
// LESSON AUTHORING — /create-lesson page logic.
// =============================================================================
// See docs/plans/lessons-feature-plan.md's Phase 3.
//
// This page is deliberately a sibling of create-quiz.js and behaves like it:
//   * Lessons are created for EVERYONE (no admin gate) and are saved into the
//     user's own workspace "محتواي" — the `basmagi_library` localStorage list —
//     exactly like a quiz. There is no course/folder picker: placement inside
//     «محتواي» is done afterwards with the workspace's own move/organize UI.
//   * Auto-save keeps a draft row in `basmagi_library` (meta.type = "draft" while
//     work-in-progress, promoted to meta.type = "lesson" on حفظ), the same
//     lifecycle create-quiz uses.
//   * A single fixed global Markdown + LaTeX bar (#globalMdBar) formats
//     whichever .md-source textarea was focused last.
//   * Structural undo / redo (whole-lesson snapshots), Ctrl+S save, and a
//     rename-from-the-title-bar flow all match create-quiz.
//
// It does NOT import create-quiz.js (per the plan's explicit ⚠️): the few
// pieces that are shared in spirit (replaceTextareaRange, the
// global-bar dispatcher, the media-upload helper) are ported here.
//
// Content shape is the one lesson-schema.js's normalizeLessonContent() and
// api/_validateLesson.js define — `{ sections: [{ id, title, defaultHidden,
// blocks: [...] }] }` — so a local lesson can later be published server-side
// with no conversion. Embedded questions support BOTH kinds the validator
// knows: `questionKind: "mcq"` (options + correctIndex) and
// `questionKind: "essay"` (modelAnswer).
//
// ⚠️ Lessons are never scored: nothing in this file touches points / level /
// passed_quizzes_count.
// =============================================================================

import "../../shared/text-direction-sync.js";
import { getToken, isAdminAuthenticated } from "../../shared/adminAuth.js";
import { reserveStorage, releaseStorage } from "../../shared/storage-guard.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { courseHref, buildFolderEntry } from "../lesson/lesson-embeds.js";
import { getManifest, invalidateManifestCache } from "../../shared/quizManifest.js";
import { renderMarkdown } from "../../shared/markdown.js";
import { isYouTubeUrl } from "../../shared/media-resolve.js";
import { clearEditorDrafts, readEditorDrafts, upsertEditorDraft, removeEditorDraft, migrateWorkspaceDrafts } from "../../shared/editor-drafts.js";
import { escapeHtml } from "../home/escape-html.js";
import {
    showNotification,
    _confirm,
    _prompt,
    _alert,
} from "../../components/notifications/notifications.js";
import { normalizeLessonContent, hasLessonLevelCollision } from "../lesson/lesson-schema.js";
import { normalizeLessonJson, normalizeLessonDraft } from "../lesson/lesson-json.js";
import { checkLesson, stripLegacySource } from "../../shared/content-rules.js";
import { parseComplete, completeToFirstAnswers, completeToPlain } from "../../shared/complete-question.js";
import { FONT_CHOICES, normalizeFontId, applyReaderPrefs } from "../lesson/lesson-reader-prefs.js";
import { sha256Hex, validateLessonPasswordInput } from "../lesson/lesson-access.js";
import { setupGlobalMarkdownToolbar } from "../../shared/global-markdown-toolbar.js";
import { applyMarkdownToolbarAction } from "../../shared/markdown-toolbar-actions.js";
import { createAIAgentFab } from "../../components/ai-agent/ai-agent-lazy.js";
import { CREATE_LESSON_PAGE_SYSTEM_PROMPT } from "../../components/ai-agent/ai-agent-default-prompts.js";
import { CREATE_LESSON_PAGE_TOOL_NAMES } from "../../components/ai-agent/ai-agent-page-tools.js";
import { CREATE_LESSON_PAGE_SUGGESTED_PROMPTS } from "../../components/ai-agent/ai-agent-suggested-prompts.js";
import { downloadLesson } from "../home/lesson-download.js";
import { mountSourceField } from "../../shared/rich-input/source-field.js";
import { fetchImportDraft } from "../../shared/import-draft.js";
import { guideOptions, GUIDE_TOAST_SECONDS } from "../../shared/guide-links.js";


// Matches the canonical published-lesson id shape used across the lesson
// feature (lesson-view.js, lesson-schema.js): a Supabase UUID. Local-only
// lessons/drafts use a different id shape, so this also doubles as the
// local-vs-published discriminator for lesson-reference validation below.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// =============================================================================
// STATE
// =============================================================================

/**
 * The lesson being authored. `fontId` is the author's optional reader
 * default (saved as reader_prefs_default); it is edited
 * from the Markdown bar, not from a form card.
 */
let lessonData = emptyLessonData();

/** id of the current draft row in basmagi_library (meta.type === "draft"), or null. */
let currentDraftId = null;
/** id of an already-saved local lesson row being edited (?edit=<id>), or null. */
let editingLessonId = null;
/** Target folder ID if passed via URL (?folder=<id> or ?parentId=<id>). */
let targetFolderId = new URLSearchParams(window.location.search).get("folder") || new URLSearchParams(window.location.search).get("parentId") || null;

/** Published Supabase lesson currently open in the editor, if any. */
let publishedLessonId = null;

/** Public lesson rows used for the admin publishing picker and edit deep links. */
let sharedLessons = [];
/** Published lessons (public metadata) offered by the lesson-reference picker — loaded for EVERY visitor, unlike `sharedLessons` which feeds the admin-only entry tiles. */
let referenceLessons = [];
/** category key -> display name, so quiz search results can show where a quiz lives. */
let quizCategoryNames = {};
/** category key -> full path segments ([course, folder, subfolder...]). */
let quizCategoryPaths = {};

/** `examList` from getManifest(), used by the quiz-reference picker. */
let quizExamList = [];

/** Set once on DOMContentLoaded — gates only media *upload* (links are for all). */
let isAdmin = false;

let autosaveTimeout = null;
let lessonPasswordDraft = "";
let lessonPasswordHashJob = 0;
let lessonPasswordHashPromise = Promise.resolve(null);

function newLocalId(prefix) {
    return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function emptyLessonData() {
    return {
        title: "",
        description: "",
        source: "",
        fontId: "default",
        passwordHash: null,
        passwordProtected: false,
        sections: [{ id: newLocalId("s"), title: "", defaultHidden: false, blocks: [] }],
    };
}

// Timestamp of the last programmatic dropdown open — used to ignore the scroll
// event that the browser fires as a side effect of that same tap on a
// horizontally-scrolling bar (identical guard to create-quiz.js).
let _lastMenuOpenAt = 0;
function _armMenuOpenGuard() {
    _lastMenuOpenAt = Date.now();
}
const _menuKeyboardCleanup = new WeakMap();
function _cleanupMenuKeyboard(dropdown) {
    _menuKeyboardCleanup.get(dropdown)?.();
}

// =============================================================================
// LOCAL STORAGE MODEL — the "محتواي" workspace
// =============================================================================
// Rows live in the same `basmagi_library` array quizzes/folders/courses use, so
// the workspace's collision, move, rename and trash machinery treats a lesson
// like any other item:
//
//   { id, meta: { type: "lesson" | "draft-lesson", title, parentId, createdAt,
//                 updatedAt, readerPrefs? }, lesson: { sections: [...] } }
//
// Drafts are tagged "draft-lesson" (not plain "draft") so create-quiz's entry
// screen — which lists every meta.type === "draft" row as a quiz draft —
// never mistakes an unfinished lesson for an unfinished quiz.

const USER_ITEMS_KEY = LIBRARY_KEY;
const LESSON_TYPE = "lesson";
const LESSON_DRAFT_TYPE = "draft-lesson";

function _readUserItems() {
    try {
        const parsed = JSON.parse(localStorage.getItem(USER_ITEMS_KEY) || "[]");
        if (!Array.isArray(parsed)) return [];
        let changed = false;
        const cleaned = parsed.map((row) => {
            if (!row || (row.meta?.type !== LESSON_TYPE && row.meta?.type !== LESSON_DRAFT_TYPE) || row.meta?.readerPrefs?.highlightId == null) {
                return row;
            }
            const meta = { ...row.meta, readerPrefs: { ...row.meta.readerPrefs } };
            delete meta.readerPrefs.highlightId;
            changed = true;
            return { ...row, meta };
        });
        if (changed) localStorage.setItem(USER_ITEMS_KEY, JSON.stringify(cleaned));
        return cleaned;
    } catch {
        return [];
    }
}

function _writeUserItems(items) {
    localStorage.setItem(USER_ITEMS_KEY, JSON.stringify(items));
}

function _generateId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Strip editor-only keys (_localId) so what's persisted is the clean, validated shape. */
function serializeContent(data = lessonData) {
    return {
        sections: data.sections.map((section) => ({
            id: section.id,
            title: section.title,
            defaultHidden: Boolean(section.defaultHidden),
            blocks: section.blocks.map((block) => {
                const { _localId, ...clean } = block;
                return clean;
            }),
        })),
    };
}

function readerPrefsFromData(data = lessonData) {
    return { fontId: normalizeFontId(data.fontId) };
}

/** Number of embedded questions — shown on the workspace tile like a question count. */
function countQuestions(data = lessonData) {
    let n = 0;
    for (const s of data.sections) for (const b of s.blocks) if (b.type === "question") n++;
    return n;
}

function buildRow(id, type, existing) {
    const now = new Date().toISOString();
    const content = serializeContent();
    return {
        ...(existing || {}),
        id,
        meta: {
            ...(existing?.meta || {}),
            type,
            title: lessonData.title.trim(),
            parentId: existing?.meta?.parentId ?? targetFolderId ?? null,
            createdAt: existing?.meta?.createdAt || new Date().toLocaleString("en-US"),
            updatedAt: now,
            readerPrefs: readerPrefsFromData(),
            description: lessonData.description || "",
            source: lessonData.source || "",
            passwordProtected: Boolean(lessonData.passwordProtected || lessonData.passwordHash),
        },
        stats: { questionCount: countQuestions(), sectionCount: lessonData.sections.length },
        lesson: content,
        passwordHash: lessonData.passwordHash || null,
        // `questions` stays an (empty) array so any workspace code that reads
        // `quiz.questions.length` on every row never throws on a lesson row.
        questions: [],
    };
}

// =============================================================================
// UNDO / REDO — whole-lesson snapshots (same mechanism as create-quiz.js)
// =============================================================================
// Scoped to STRUCTURAL edits only (add/remove/move a section or block, change
// a question's type/correct answer, toggle hidden, undo-worthy reader-default
// changes). Per-keystroke text edits are excluded on purpose: they would
// explode the stack and fight the textarea's own native Ctrl+Z, which already
// handles text-level undo.

const UNDO_STACK_LIMIT = 50;
let undoStack = [];
let redoStack = [];
let isRestoringHistory = false;

function cloneLessonData() {
    return JSON.parse(JSON.stringify(lessonData));
}

/** Call BEFORE mutating lessonData for a structural change. */
function pushHistorySnapshot() {
    if (isRestoringHistory) return;
    undoStack.push(cloneLessonData());
    if (undoStack.length > UNDO_STACK_LIMIT) undoStack.shift();
    redoStack = [];
    updateUndoRedoButtons();
}

// Text-level history: the browser keeps a native undo stack per text field
// (toolbar formatting goes through execCommand, so it is in that stack too).
// The header buttons drive that stack for the last focused field and fall back
// to the structural stack above when the field has nothing to undo.
let lastTextField = null;

/** The text field an event target belongs to (rich source fields report their inner editor as the target). */
function historyFieldOf(el) {
    return el?.closest?.(".rmci-host.md-source") || el;
}

function isHistoryTextField(el) {
    return el?.classList?.contains("rmci-host") ||
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement && /^(text|search|url|)$/.test(el.type));
}

function textHistoryAvailable(kind) {
    if (!lastTextField || !document.body.contains(lastTextField)) return false;
    if (typeof lastTextField.canHistory === "function") return lastTextField.canHistory(kind); // rich field: its own history
    try {
        const active = document.activeElement;
        if (active !== lastTextField) {
            // Never pull focus away from another editable element (the app-bar title,
            // an input...). Doing so blurred the title right after it was clicked,
            // which ended the rename before anything could be typed.
            if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return false;
            lastTextField.focus({ preventScroll: true });
        }
        return document.queryCommandEnabled(kind);
    } catch (_) {
        return false;
    }
}

function updateUndoRedoButtons() {
    const undoBtn = document.getElementById("undoBtn");
    const redoBtn = document.getElementById("redoBtn");
    if (undoBtn) undoBtn.disabled = undoStack.length === 0 && !textHistoryAvailable("undo");
    if (redoBtn) redoBtn.disabled = redoStack.length === 0 && !textHistoryAvailable("redo");
}

document.addEventListener("focusin", (e) => {
    const f = historyFieldOf(e.target);
    if (isHistoryTextField(f)) lastTextField = f;
    updateUndoRedoButtons();
});
document.addEventListener("input", (e) => {
    const f = historyFieldOf(e.target);
    if (isHistoryTextField(f)) { lastTextField = f; updateUndoRedoButtons(); }
});
// Keep focus in the field when a history button is pressed so execCommand
// targets it.
document.addEventListener("mousedown", (e) => {
    if (e.target.closest?.("#undoBtn, #redoBtn")) e.preventDefault();
});

function resetHistory() {
    undoStack = [];
    redoStack = [];
    updateUndoRedoButtons();
}

function refreshEditorAfterHistoryChange() {
    renderSections();
    updateSectionNavigator();
    updateAppTitleBar();
    // Undoing/redoing a reader-default change restores lessonData.fontId, but
    // the <select> in the Markdown bar is not part of renderSections() — sync
    // it or the control keeps showing the pre-undo value.
    syncReaderDefaultsBar();
}

window.performUndo = function () {
    if (textHistoryAvailable("undo")) {
        lastTextField.focus({ preventScroll: true });
        if (typeof lastTextField.runHistory === "function") lastTextField.runHistory("undo");
        else document.execCommand("undo");
        updateUndoRedoButtons();
        return;
    }
    if (undoStack.length === 0) return;
    const previous = undoStack.pop();
    redoStack.push(cloneLessonData());
    if (redoStack.length > UNDO_STACK_LIMIT) redoStack.shift();

    isRestoringHistory = true;
    lessonData = previous;
    refreshEditorAfterHistoryChange();
    isRestoringHistory = false;

    updateUndoRedoButtons();
    autosave();
};

window.performRedo = function () {
    if (textHistoryAvailable("redo")) {
        lastTextField.focus({ preventScroll: true });
        if (typeof lastTextField.runHistory === "function") lastTextField.runHistory("redo");
        else document.execCommand("redo");
        updateUndoRedoButtons();
        return;
    }
    if (redoStack.length === 0) return;
    const next = redoStack.pop();
    undoStack.push(cloneLessonData());
    if (undoStack.length > UNDO_STACK_LIMIT) undoStack.shift();

    isRestoringHistory = true;
    lessonData = next;
    refreshEditorAfterHistoryChange();
    isRestoringHistory = false;

    updateUndoRedoButtons();
    autosave();
};

// =============================================================================
// AUTOSAVE — debounced write of the working lesson into basmagi_library
// =============================================================================
// Same lifecycle as create-quiz.js:
//   * a brand-new lesson autosaves as a "draft-lesson" row (currentDraftId);
//   * editing an already-saved lesson (?edit=<id> / opened from the entry
//     grid) autosaves straight back onto THAT row (editingLessonId), keeping
//     its type "lesson", its parentId (so it stays where the user filed it)
//     and its createdAt — so a refresh never loses edits and never demotes a
//     saved lesson back to a draft.
// "حفظ الدرس" then promotes a draft to a real lesson (with the same-level name
// collision check) and returns to the entry grid.

function autosave() {
    clearTimeout(autosaveTimeout);
    updateAutosaveIndicator("saving");

    autosaveTimeout = setTimeout(() => {
        try {
            // Published lessons are only written through the authenticated
            // admin action on an explicit save/publish. Never silently turn
            // a shared lesson edit into a private browser draft.
            if (publishedLessonId) {
                updateAutosaveIndicator("saved");
                return;
            }
            const items = _readUserItems();

            if (editingLessonId) {
                const idx = items.findIndex((r) => r.id === editingLessonId);
                if (idx >= 0) {
                    items[idx] = buildRow(editingLessonId, items[idx].meta?.type || LESSON_TYPE, items[idx]);
                    // An existing lesson's autosave must not fail just because
                    // the title is temporarily blank/duplicate mid-edit — the
                    // collision check is enforced on the explicit save.
                    _writeUserItems(items);
                }
            } else {
                if (!currentDraftId) currentDraftId = _generateId("draft-lesson");
                const existing = readEditorDrafts().find((r) => r.id === currentDraftId);
                upsertEditorDraft(buildRow(currentDraftId, LESSON_DRAFT_TYPE, existing));
            }
            updateAutosaveIndicator("saved");
        } catch (error) {
            console.error("Autosave error:", error);
            updateAutosaveIndicator("error");
        }
    }, 1000);
}

function updateAutosaveIndicator(status) {
    const indicator = document.getElementById("autosaveIndicator");
    if (!indicator) return;
    indicator.classList.remove("saving", "error");
    const label = indicator.querySelector(".save-text");
    if (status === "saving") {
        indicator.classList.add("saving");
        if (label) label.textContent = "يُحفظ..";
    } else if (status === "saved") {
        if (label) label.textContent = "محفوظ";
    } else if (status === "error") {
        indicator.classList.add("error");
        if (label) label.textContent = "خطأ في الحفظ";
    }
}

/** Flush a pending debounce immediately (used before leaving the editor). */
function flushAutosave() {
    if (!autosaveTimeout) return;
    clearTimeout(autosaveTimeout);
    autosaveTimeout = null;
    try {
        if (publishedLessonId) {
            updateAutosaveIndicator("saved");
            return;
        }
        const items = _readUserItems();
        if (editingLessonId) {
            const idx = items.findIndex((r) => r.id === editingLessonId);
            if (idx >= 0) {
                items[idx] = buildRow(editingLessonId, items[idx].meta?.type || LESSON_TYPE, items[idx]);
                _writeUserItems(items);
            }
        } else {
            if (!currentDraftId) currentDraftId = _generateId("draft-lesson");
            const existing = readEditorDrafts().find((r) => r.id === currentDraftId);
            upsertEditorDraft(buildRow(currentDraftId, LESSON_DRAFT_TYPE, existing));
        }
        updateAutosaveIndicator("saved");
    } catch (error) {
        console.error("Autosave flush error:", error);
        updateAutosaveIndicator("error");
    }
}

// Persist any pending edit if the tab is closed / navigated away within the
// 1s debounce window — autosave() alone would lose those last keystrokes.
window.addEventListener("pagehide", flushAutosave);
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAutosave();
});

// =============================================================================
// PRELOADED IMPORT FROM URL (1-Click Claude / ChatGPT Connector)
// =============================================================================

/**
 * Decodes UTF-8 string from Base64 safely in browser (supports Arabic, Unicode, Base64URL,
 * percent-encoded %20/%2B, unpadded strings, and soft line-breaks from ChatGPT/markdown).
 */
export function decodeBase64Utf8(str) {
    let raw = String(str || "").trim();

    // 1. Decode percent-encoding (%20, %2B, %2F, %3D, etc.) if present
    if (/%[0-9a-fA-F]{2}/.test(raw)) {
        try {
            raw = decodeURIComponent(raw);
        } catch (_) {
            raw = raw.replace(/%20/gi, " ");
        }
    }

    // 2. ChatGPT and markdown renderers often insert soft-wrap whitespace/newlines
    // into long URLs. In Base64, whitespace is never a valid character.
    // Strategy A (Preferred): Strip all whitespace completely.
    // Strategy B (Query param fallback): Replace whitespace with '+' (where URLSearchParams converted '+' to ' ').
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
                } catch (_) { }
            } else {
                return decoded;
            }
        } catch (_) { }
    }

    let cleaned = candidateStrip;
    while (cleaned.length % 4 !== 0) {
        cleaned += "=";
    }
    try {
        const binary = atob(cleaned);
        const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
        return new TextDecoder().decode(bytes);
    } catch (e) {
        return atob(cleaned);
    }
}

/**
 * Checks URL hash (#data=... or #import=...) or query params (?data=... or ?import=...)
 * for pre-generated lesson JSON (e.g. from Claude or ChatGPT connector 1-click links).
 * If valid, loads it directly into the editor and bypasses the entry screen.
 */
// Short MCP link (?draft=<code>) → JSON string, or null (also null + toast on failure).
async function loadDraftJsonSafely() {
    try {
        return await fetchImportDraft("lesson");
    } catch (err) {
        showNotification("تعذّر فتح الرابط", err.message, "error", GUIDE_TOAST_SECONDS, guideOptions(err));
        return null;
    }
}

function handlePreloadedLessonFromUrl(draftJson = null) {
    let rawData = null;

    // 1. Check URL hash first (preferred — never sent to server, no URL length limits on server)
    if (window.location.hash && window.location.hash.length > 1) {
        const hash = window.location.hash.slice(1);
        if (hash.startsWith("data=") || hash.startsWith("import=")) {
            rawData = hash.slice(hash.indexOf("=") + 1);
            const ampIdx = rawData.indexOf("&");
            if (ampIdx !== -1) rawData = rawData.slice(0, ampIdx);
        } else if (hash.startsWith("{") || hash.startsWith("%7B")) {
            rawData = hash;
        } else {
            const match = hash.match(/(?:^|&)(?:data|import)=([^&]+)/);
            if (match) {
                rawData = match[1];
            } else {
                const params = new URLSearchParams(hash);
                rawData = params.get("data") || params.get("import");
            }
        }
    }

    // 2. Check query params fallback
    if (!rawData && window.location.search) {
        const search = window.location.search.slice(1);
        if (search.startsWith("data=") || search.startsWith("import=")) {
            rawData = search.slice(search.indexOf("=") + 1);
            const ampIdx = rawData.indexOf("&");
            if (ampIdx !== -1) rawData = rawData.slice(0, ampIdx);
        } else {
            const params = new URLSearchParams(window.location.search);
            rawData = params.get("data") || params.get("import");
        }
    }

    if (!rawData && !draftJson) return false;

    try {
        let jsonString = rawData;
        if (draftJson) {
            jsonString = draftJson; // short ?draft= link: already plain JSON
        } else if (rawData.startsWith("base64,")) {
            jsonString = decodeBase64Utf8(rawData.slice(7));
        } else {
            try {
                jsonString = decodeURIComponent(rawData);
            } catch (e) {
                jsonString = rawData;
            }
            if (!jsonString.trim().startsWith("{")) {
                try {
                    const decoded = decodeBase64Utf8(jsonString);
                    if (decoded.trim().startsWith("{")) jsonString = decoded;
                } catch (e) { /* ignore */ }
            }
        }

        const parsedJson = JSON.parse(jsonString);
        // Lenient: never throws away an AI draft over fixable content problems —
        // they are listed after loading (same checks as save/upload).
        const normalized = normalizeLessonDraft(parsedJson);
        if (!normalized || !Array.isArray(normalized.sections) || !normalized.sections.length) {
            showNotification("تعذّر استيراد الدرس", "البيانات المستوردة لا تحتوي على أقسام.", "error");
            return false;
        }

        lessonData = emptyLessonData();
        currentDraftId = null;
        editingLessonId = null;
        publishedLessonId = null;
        lessonPasswordDraft = "";

        lessonData.title = normalized.title || "درس جديد";
        lessonData.description = normalized.description || "";
        // `source` is a link only (normalized.source is already cleaned) — never a made-up sentence.
        lessonData.source = normalized.source || "";
        lessonData.sections = normalized.sections.map((section) => ({
            ...section,
            id: newLocalId("s"),
            blocks: section.blocks.map((block) => ({
                ...block,
                id: block.id || newLocalId("q"),
                _localId: newLocalId("b"),
            })),
        }));

        resetHistory();
        renderLessonForm();
        showLessonForm();
        autosave();

        // Clean URL hash/query without reloading
        const cleanUrl = window.location.pathname;
        try {
            history.replaceState(null, "", cleanUrl);
        } catch (e) { /* ignore */ }

        showNotification(
            "تم استيراد الدرس!",
            `تم استيراد الدرس «${lessonData.title}» (${lessonData.sections.length} قسم/أقسام) بنجاح من الرابط المباشر.`,
            "success"
        );
        const importIssues = [...normalized.issues];
        if (normalized.droppedSource) importIssues.push("تم تجاهل «المصدر» لأنه ليس رابطاً (يجب أن يكون https://...).");
        if (importIssues.length) {
            showNotification(
                `${importIssues.length} ملاحظة تحتاج مراجعة`,
                importIssues.slice(0, 4).join(" • ") + (importIssues.length > 4 ? ` • … و${importIssues.length - 4} أخرى` : ""),
                "warning"
            );
        }
        return true;
    } catch (err) {
        console.warn("[create-lesson] Failed to parse preloaded lesson from URL:", err);
        showNotification(
            "تعذّر استيراد الدرس",
            `البيانات المستوردة غير صالحة: ${err?.message || err}. اطلب رابطاً جديداً أو أصلح الملف.`,
            "error"
        );
        return false;
    }
}

// =============================================================================
// INIT
// =============================================================================

document.addEventListener("DOMContentLoaded", async () => {
    migrateWorkspaceDrafts();
    isAdmin = isAdminAuthenticated();

    const urlParams = new URLSearchParams(window.location.search);
    const editId = urlParams.get("edit");

    setupGlobalMdBar();
    setupMenuBarListeners();
    setupKeyboardShortcuts();
    setupEntryItemMenuListeners();
    setupSectionNavigatorToggle();
    setupReaderDefaultsBar();
    updateUndoRedoButtons();
    loadQuizExamList();
    loadReferenceLessons();
    loadEmbedReferenceRows();

    // Wrapped defensively: an old-schema/corrupt draft (e.g. a block shape
    // that predates this feature) can throw while normalizing or rendering.
    // Routing fix (vercel.json) stops the *wrong-page* symptom (browser nav
    // to /create-lesson was being caught by the SPA catch-all and bounced to
    // "/"), but a genuinely bad row can still throw client-side once we're
    // on the right page — this catch is what sends that case to the entry
    // screen instead of leaving a half-rendered/broken editor.
    let openedOk = false;
    if (editId) {
        try {
            openedOk = openLessonById(editId);
            if (!openedOk && isAdmin) openedOk = await openPublishedLessonById(editId);
        } catch (err) {
            console.error("Failed to open lesson for editing:", err);
            openedOk = false;
        }
    } else if (handlePreloadedLessonFromUrl(await loadDraftJsonSafely())) {
        openedOk = true;
    }

    if (!openedOk) {
        if (isAdmin) await loadSharedLessons();
        showEntryScreen();
    } else {
        // Deep-linked edit or preloaded URL import bypasses the entry screen, same as create-quiz.
    }

    document.dispatchEvent(new Event("app:ready"));
});

// ============================================================================
// MENU BAR (Docs-style dropdowns — mirrors create-quiz.js exactly)
// ============================================================================

/**
 * Position a .menu-dropdown (position: fixed) directly beneath its trigger,
 * using the trigger's live bounding rect, then clamp to the viewport.
 */
function positionMenuDropdown(trigger, dropdown) {
    const rect = trigger.getBoundingClientRect();
    dropdown.style.visibility = "hidden";
    dropdown.style.display = "block";
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.left = "0px";

    const menuWidth = dropdown.offsetWidth;
    let left = rect.right - menuWidth; // align right edge (RTL)
    left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8));

    let top = rect.bottom + 4;
    const menuHeight = dropdown.offsetHeight;
    if (top + menuHeight > window.innerHeight - 8) {
        top = Math.max(8, rect.top - menuHeight - 4);
    }

    dropdown.style.left = `${left}px`;
    dropdown.style.top = `${top}px`;
    dropdown.style.display = "";
    dropdown.style.visibility = "";
}

/**
 * One-time ARIA wiring for the menu bar: adds aria-haspopup, aria-expanded
 * to triggers and role="menuitem"/"separator" to dropdown rows.
 */
function _wireMenuBarAria() {
    document.querySelectorAll("#menuBar .menu-bar-item").forEach((item) => {
        const trigger = item.querySelector(":scope > .menu-trigger");
        const dropdown = item.querySelector(":scope > .menu-dropdown");
        if (trigger && dropdown) {
            trigger.setAttribute("aria-haspopup", "true");
            trigger.setAttribute("aria-expanded", "false");
            if (dropdown.id) trigger.setAttribute("aria-controls", dropdown.id);
            dropdown.setAttribute("role", "menu");
            dropdown.setAttribute("aria-hidden", "true");
        }
    });
    document
        .querySelectorAll("#menuBar .menu-dropdown .menu-option, #menuBar .menu-dropdown .menu-separator")
        .forEach((el) => {
            el.setAttribute(
                "role",
                el.classList.contains("menu-separator") ? "separator" : "menuitem"
            );
        });
}

function _setMenuExpanded(item, expanded) {
    if (!item) return;
    const trigger = item.querySelector(":scope > .menu-trigger");
    trigger?.setAttribute("aria-expanded", expanded ? "true" : "false");
}

/** Open the named dropdown, closing any other open one first. */
window.toggleMenu = function (name) {
    const dropdown = document.getElementById(`menu-${name}`);
    const item = dropdown?.closest(".menu-bar-item");
    const trigger = item?.querySelector(":scope > .menu-trigger");
    if (!dropdown || !item || !trigger) return;

    const isOpen = item.classList.contains("menu-item-open");
    window.closeAllMenus();
    if (!isOpen) {
        item.classList.add("menu-item-open");
        _setMenuExpanded(item, true);
        dropdown.setAttribute("aria-hidden", "false");
        positionMenuDropdown(trigger, dropdown);
        activateMenuKeyboardNav(dropdown, () => {
            window.closeAllMenus();
            trigger.focus();
        });
        _armMenuOpenGuard();
    }
};

/** Close every open menu dropdown. */
window.closeAllMenus = function () {
    document.querySelectorAll(".menu-bar-item.menu-item-open").forEach((item) => {
        const dropdown = item.querySelector(":scope > .menu-dropdown");
        _cleanupMenuKeyboard(dropdown);
        if (dropdown) dropdown.setAttribute("aria-hidden", "true");
        item.classList.remove("menu-item-open");
        _setMenuExpanded(item, false);
    });
};

/**
 * Arrow-key / Escape navigation inside an open menu dropdown.
 */
function activateMenuKeyboardNav(dropdown, onClose, { focusFirst = true } = {}) {
    if (!dropdown) return;
    _cleanupMenuKeyboard(dropdown);
    const items = () => [
        ...dropdown.querySelectorAll(':scope > .menu-option:not([disabled]), :scope > [role="menuitem"]:not([disabled])'),
    ];
    const focusAt = (index, list) => {
        if (!list.length) return;
        const next = ((index % list.length) + list.length) % list.length;
        list[next].focus({ preventScroll: true });
    };
    const onKeydown = (e) => {
        const list = items();
        const currentIndex = list.indexOf(document.activeElement);
        if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); focusAt(currentIndex < 0 ? 0 : currentIndex + 1, list); }
        else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); focusAt(currentIndex < 0 ? list.length - 1 : currentIndex - 1, list); }
        else if (e.key === "Home") { e.preventDefault(); focusAt(0, list); }
        else if (e.key === "End") { e.preventDefault(); focusAt(list.length - 1, list); }
        else if (e.key === "Escape" || e.key === "Tab") {
            e.preventDefault(); e.stopPropagation(); cleanup();
            if (typeof onClose === "function") onClose();
        }
    };
    function cleanup() {
        dropdown.removeEventListener("keydown", onKeydown);
        if (_menuKeyboardCleanup.get(dropdown) === cleanup) _menuKeyboardCleanup.delete(dropdown);
    }
    dropdown.addEventListener("keydown", onKeydown);
    _menuKeyboardCleanup.set(dropdown, cleanup);
    if (focusFirst) focusAt(0, items());
}

/**
 * Click-outside / Escape / hover-switch wiring for the lesson menu bar.
 * Mirrors create-quiz.js's setupMenuBarListeners.
 */
function setupMenuBarListeners() {
    const appTitleBar = document.getElementById("appTitleBar");
    if (!appTitleBar) return;
    _wireMenuBarAria();

    appTitleBar.querySelectorAll("#menuBar .menu-trigger").forEach((trigger) => {
        if (trigger.dataset.menuArrowNavBound === "1") return;
        trigger.dataset.menuArrowNavBound = "1";
        trigger.addEventListener("keydown", (e) => {
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            const name = trigger.closest(".menu-bar-item")?.dataset.menu;
            if (!name) return;
            window.toggleMenu(name);
        });
    });

    document.addEventListener("click", (e) => {
        if (!appTitleBar.contains(e.target) && !e.target.closest(".menu-dropdown")) {
            window.closeAllMenus();
        }
    });

    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") window.closeAllMenus();
    });

    appTitleBar.addEventListener("scroll", () => {
        if (Date.now() - _lastMenuOpenAt < 350) return;
        window.closeAllMenus();
    });
    window.addEventListener("resize", window.closeAllMenus);

    // Hover-to-switch (desktop/pointer only)
    const menuBarInner = appTitleBar.querySelector(".menu-bar-inner");
    if (!menuBarInner) return;
    const supportsHover =
        window.matchMedia &&
        window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    if (!supportsHover) return;
    menuBarInner.querySelectorAll(":scope > .menu-bar-item").forEach((item) => {
        item.addEventListener("mouseenter", () => {
            const anyOpen = menuBarInner.querySelector(".menu-item-open");
            if (anyOpen && anyOpen !== item) {
                const oldDropdown = anyOpen.querySelector(":scope > .menu-dropdown");
                _cleanupMenuKeyboard(oldDropdown);
                oldDropdown?.setAttribute("aria-hidden", "true");
                _setMenuExpanded(anyOpen, false);
                anyOpen.classList.remove("menu-item-open");
                item.classList.add("menu-item-open");
                const trigger = item.querySelector(":scope > .menu-trigger");
                const dropdown = item.querySelector(":scope > .menu-dropdown");
                if (trigger && dropdown) {
                    _setMenuExpanded(item, true);
                    dropdown.setAttribute("aria-hidden", "false");
                    positionMenuDropdown(trigger, dropdown);
                    activateMenuKeyboardNav(dropdown, () => { window.closeAllMenus(); trigger.focus({ preventScroll: true }); }, { focusFirst: false });
                }
            }
        });
    });
}

async function loadQuizExamList() {
    try {
        const { examList, categoryTree } = await getManifest();
        quizExamList = Array.isArray(examList) ? examList : [];
        quizCategoryNames = Object.fromEntries(
            Object.entries(categoryTree || {}).map(([key, node]) => [key, node?.name || ""]),
        );
        quizCategoryPaths = Object.fromEntries(
            Object.entries(categoryTree || {}).map(([key, node]) => [
                key,
                Array.isArray(node?.path) ? node.path.filter(Boolean) : (node?.name ? [node.name] : []),
            ]),
        );
    } catch (err) {
        console.error("[create-lesson] failed to load quiz manifest:", err);
        quizExamList = [];
    }
}

// =============================================================================
// ENTRY SCREEN — recent drafts + saved lessons (from basmagi_library, like create-quiz)
// =============================================================================

function showEntryScreen() {
    flushAutosave();
    const entryScreen = document.getElementById("entryScreen");
    const form = document.getElementById("lessonCreatorForm");
    const appTitleBar = document.getElementById("appTitleBar");
    const globalMdBar = document.getElementById("globalMdBar");

    if (form) form.style.display = "none";
    if (appTitleBar) appTitleBar.style.display = "none";
    if (globalMdBar) globalMdBar.style.display = "none";
    if (entryScreen) entryScreen.style.display = "block";
    document.body.classList.remove("lesson-form-active");

    // Drop ?edit= now that the editor is closed, so the address bar never
    // points at a lesson that's no longer open.
    if (window.location.search) {
        const url = new URL(window.location.href);
        if (url.searchParams.has("edit")) {
            url.searchParams.delete("edit");
            history.replaceState(null, "", url.pathname + url.search);
        }
    }

    renderEntryItemsGrid();
}

function showLessonForm() {
    const entryScreen = document.getElementById("entryScreen");
    const form = document.getElementById("lessonCreatorForm");
    const appTitleBar = document.getElementById("appTitleBar");
    const globalMdBar = document.getElementById("globalMdBar");
    if (entryScreen) entryScreen.style.display = "none";
    if (form) form.style.display = "flex";
    if (appTitleBar) appTitleBar.style.display = "flex";
    if (globalMdBar) globalMdBar.style.display = "flex";
    document.body.classList.add("lesson-form-active");
    updateAppTitleBar();
    mountCreatorAgent();
}

function lessonEditorContext() {
    return {
        title: lessonData.title || "درس بدون عنوان",
        sections: lessonData.sections.map((section, index) => ({
            title: section.title || `قسم ${index + 1}`,
            blockCount: section.blocks.length,
        })),
    };
}

function createLessonFromAgent(toolCall) {
    const input = toolCall?.input || {};
    let lesson;
    try {
        lesson = normalizeLessonJson(input);
    } catch (error) {
        error.userMessage = `تعذر إنشاء الدرس: ${error.userMessage || error.message}`;
        throw error;
    }
    const { title, description } = lesson;
    const normalizedSections = lesson.sections.map((section) => ({
        ...section,
        id: newLocalId("s"),
        blocks: section.blocks.map((block) => {
            const b = { ...block, _localId: newLocalId("b") };
            // Only question blocks carry an `id` — adding `id` to markdown/media/quizRef/
            // lesson-reference blocks would make them fail the validator's whitelist check
            // (assertNoExtraKeys) with "حقل غير مسموح به: id".
            if (b.type === "question") b.id = b.id || newLocalId("q");
            return b;
        }),
    }));

    pushHistorySnapshot();
    lessonData.title = title;
    lessonData.description = description;
    lessonData.sections = normalizedSections;
    renderLessonForm();
    autosave();
    showNotification("تم إنشاء محتوى الدرس", "أُضيفت الأقسام إلى المحرر ويمكنك مراجعتها وتعديلها.", "success");
    return `✅ تمت تعبئة الدرس «${title}» بـ ${normalizedSections.length} قسم/أقسام.`;
}

function addLessonSectionFromAgent(toolCall) {
    const input = toolCall?.input || {};
    const title = String(input.title || "").trim();
    const content = String(input.content || "");
    if (!title || title.length > 200 || content.length > 20000) {
        const error = new Error("Invalid lesson section");
        error.userMessage = "تعذر إضافة القسم: العنوان مطلوب ويجب ألا يتجاوز 200 حرف.";
        throw error;
    }
    if (lessonData.sections.length >= 60) {
        const error = new Error("Lesson section limit reached");
        error.userMessage = "لا يمكن إضافة أكثر من 60 قسماً إلى الدرس.";
        throw error;
    }

    pushHistorySnapshot();
    const section = {
        id: newLocalId("s"),
        title,
        defaultHidden: false,
        blocks: content.trim()
            ? [{ type: "markdown", body: content, _localId: newLocalId("b") }]
            : [],
    };
    lessonData.sections.push(section);
    renderSections();
    updateSectionNavigator();
    autosave();
    document.getElementById(`section-${section.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    showNotification("تمت إضافة القسم", `أُضيف «${title}» إلى الدرس.`, "success");
    return `✅ تمت إضافة القسم «${title}» إلى الدرس.`;
}

function addLessonQuestionFromAgent(toolCall) {
    if (toolCall?.name !== "add_lesson_question") throw new Error("Unknown lesson editor tool");
    const input = toolCall.input || {};
    const prompt = String(input.prompt || "").trim();
    if (!prompt) throw new Error("Question prompt is required");
    const target = input.sectionTitle
        ? lessonData.sections.find((section) => section.title === input.sectionTitle)
        : lessonData.sections[0];
    if (!target) {
        const error = new Error("Section not found");
        error.userMessage = "تعذر العثور على القسم المطلوب لإضافة السؤال.";
        throw error;
    }
    const isEssay = input.questionKind === "essay";
    if (input.questionKind === "complete") {
        if (!/\{\{[^}]+\}\}/.test(prompt)) {
            const error = new Error("Complete question needs a {{blank}}");
            error.userMessage = "سؤال الإكمال يحتاج فراغاً واحداً على الأقل بالشكل {{الإجابة}}.";
            throw error;
        }
        pushHistorySnapshot();
        target.blocks.push({ type: "question", id: newLocalId("q"), _localId: newLocalId("b"), questionKind: "complete", prompt, ...(input.strictMatch === true ? { strictMatch: true } : {}), explanation: String(input.explanation || "") });
        renderSections();
        autosave();
        showNotification("تمت الإضافة", `أُضيف السؤال إلى ${target.title || "القسم الأول"}.`, "success");
        return `✅ تمت إضافة السؤال إلى ${target.title || "القسم الأول"}.`;
    }
    const options = Array.isArray(input.options) ? input.options.map((option) => String(option || "").trim()) : [];
    const correctIndexes = Array.isArray(input.correctIndexes) ? input.correctIndexes.map(Number) : [0];
    if (isEssay && !String(input.modelAnswer || "").trim()) {
        const error = new Error("Essay model answer is required");
        error.userMessage = "السؤال المقالي يحتاج إجابة نموذجية.";
        throw error;
    }
    if (!isEssay && (options.length < 2 || correctIndexes.some((index) => !Number.isInteger(index) || index < 0 || index >= options.length))) {
        const error = new Error("Invalid MCQ options");
        error.userMessage = "السؤال يحتاج خيارين صالحين وإجابة صحيحة.";
        throw error;
    }
    pushHistorySnapshot();
    target.blocks.push(isEssay
        ? { type: "question", id: newLocalId("q"), _localId: newLocalId("b"), questionKind: "essay", prompt, modelAnswer: String(input.modelAnswer).trim(), explanation: String(input.explanation || ""), ...(input.aiGrading === true ? { aiGrading: true } : {}) }
        : { type: "question", id: newLocalId("q"), _localId: newLocalId("b"), questionKind: "mcq", prompt, options, correctIndex: correctIndexes[0], multiSelect: Boolean(input.multiSelect), correctIndexes, explanation: String(input.explanation || "") });
    renderSections();
    autosave();
    showNotification("تمت الإضافة", `أُضيف السؤال إلى ${target.title || "القسم الأول"}.`, "success");
    return `✅ تمت إضافة السؤال إلى ${target.title || "القسم الأول"}.`;
}

function handleLessonEditorToolCall(toolCall) {
  if (["search_library", "parse_item_info", "get_user_activity"].includes(toolCall?.name)) return handleReadOnlyLibraryToolCall(toolCall);
    switch (toolCall?.name) {
        case "create_lesson":
            return createLessonFromAgent(toolCall);
        case "add_lesson_section":
            return addLessonSectionFromAgent(toolCall);
        case "add_lesson_question":
            return addLessonQuestionFromAgent(toolCall);
        default:
            throw new Error(`Unknown lesson editor tool: ${toolCall?.name}`);
    }
}

function mountCreatorAgent() {
    if (document.querySelector(".create-lesson-agent-fab")) return;
    const fab = createAIAgentFab({
        pageKey: "create-lesson",
        placeholder: "اطلب من الباشــمبصمج مساعدتك في هذا الدرس",
        defaultSystemPrompt: CREATE_LESSON_PAGE_SYSTEM_PROMPT,
        suggestedPrompts: CREATE_LESSON_PAGE_SUGGESTED_PROMPTS,
        contextSummary: lessonEditorContext,
        enableTools: true,
        enableFileUpload: true,
        toolNames: CREATE_LESSON_PAGE_TOOL_NAMES,
        onToolCall: handleLessonEditorToolCall,
    });
    fab.classList.add("create-lesson-agent-fab");
    document.body.appendChild(fab);
}

function formatEntryItemDate(isoString) {
    if (!isoString) return "";
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return "";
    const diffMin = Math.floor((Date.now() - date.getTime()) / 60000);
    if (diffMin < 1) return "الآن";
    if (diffMin < 60) return `منذ ${diffMin} دقيقة`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `منذ ${diffHr} ساعة`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return `منذ ${diffDay} يوم`;
    return date.toLocaleDateString("ar-EG", { year: "numeric", month: "short", day: "numeric" });
}

function _byNewest(a, b) {
    if (!a.updatedAt && !b.updatedAt) return 0;
    if (!a.updatedAt) return 1;
    if (!b.updatedAt) return -1;
    return new Date(b.updatedAt) - new Date(a.updatedAt);
}

function renderEntryItemsGrid() {
    const grid = document.getElementById("entryItemsGrid");
    if (!grid) return;

    const items = _readUserItems();
    const draftItems = readEditorDrafts();
    const toTile = (row, kind) => ({
        kind,
        id: row.id,
        title: row.meta?.title || (kind === "draft" ? "مسودة غير مُعنونة" : "درس بدون عنوان"),
        count: row.stats?.questionCount ?? 0,
        sections: row.stats?.sectionCount ?? row.lesson?.sections?.length ?? 0,
        updatedAt: row.meta?.updatedAt || null,
    });

    const drafts = draftItems
        .filter((r) => r.meta?.type === LESSON_DRAFT_TYPE)
        .map((r) => toTile(r, "draft"))
        .sort(_byNewest);
    const saved = items
        .filter((r) => r.meta?.type === LESSON_TYPE)
        .map((r) => toTile(r, "mine"))
        .sort(_byNewest);
    const published = sharedLessons
        .map((row) => ({
            kind: "published",
            id: row.id,
            title: row.title || "درس بدون عنوان",
            count: 0,
            sections: 0,
            description: row.description || "",
            updatedAt: row.updated_at || row.created_at || null,
        }))
        .sort(_byNewest);

    const makeTile = (item) => {
        const meta = [
            `${item.sections} ${item.sections === 1 ? "قسم" : "أقسام"}`,
            formatEntryItemDate(item.updatedAt),
        ]
            .filter(Boolean)
            .join(" · ");
        const id = escapeHtml(item.id);
        return `
      <div class="entry-item-wrap">
        <button type="button" class="entry-item${item.kind === "draft" ? " entry-item-draft" : ""}" onclick="${item.kind === "published" ? "choosePublishedLessonToEdit" : "chooseUserLessonToEdit"}('${id}')">
          <span class="entry-item-thumb">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 7v14" />
              <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
            </svg>
          </span>
          <span class="entry-item-title">${escapeHtml(item.title)}</span>
          <span class="entry-item-meta">${escapeHtml(meta)}</span>
        </button>
        ${item.kind === "published" ? "" : `<div class="entry-item-more-wrap">
          <button type="button" class="entry-item-more-btn" onclick="toggleEntryItemMenu(event, '${id}')" aria-label="خيارات إضافية" title="خيارات إضافية">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></svg>
          </button>
          <div class="entry-item-menu" id="entryItemMenu-${id}">
            <button type="button" class="entry-item-menu-option" onclick="renameEntryItem(event, '${id}')">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg>
              <span>تغيير العنوان</span>
            </button>
            <button type="button" class="entry-item-menu-option entry-item-menu-option-danger" onclick="deleteEntryItem(event, '${id}')">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
              <span>حذف</span>
            </button>
          </div>
        </div>`}
      </div>`;
    };

    let html = "";
    if (drafts.length) {
        html += `<div class="entry-section"><div class="entry-section-head"><h2 class="entry-screen-heading">المسودات</h2><button type="button" class="entry-clear-drafts-btn" onclick="clearAllDrafts()" title="حذف كل المسودات"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg><span>حذف كل المسودات</span></button></div><div class="entry-items-grid">${drafts.map(makeTile).join("")}</div></div>`;
    }
    if (saved.length) {
        html += `<div class="entry-section"><h2 class="entry-screen-heading">الدروس المحفوظة</h2><div class="entry-items-grid">${saved.map(makeTile).join("")}</div></div>`;
    }
    if (published.length) {
        html += `<div class="entry-section"><h2 class="entry-screen-heading">الدروس المنشورة</h2><div class="entry-items-grid">${published.map(makeTile).join("")}</div></div>`;
    }
    grid.innerHTML = html;

    const skeleton = document.getElementById("entrySkeleton");
    if (skeleton) skeleton.style.display = "none";
    grid.style.display = "";
}

// ── Entry-tile ⋮ menu: rename / delete ───────────────────────────────────────

window.toggleEntryItemMenu = function (event, id) {
    event.stopPropagation();
    const menu = document.getElementById(`entryItemMenu-${id}`);
    if (!menu) return;
    const wasOpen = menu.classList.contains("open");
    closeAllEntryItemMenus();
    if (!wasOpen) menu.classList.add("open");
};

function closeAllEntryItemMenus() {
    document.querySelectorAll(".entry-item-menu.open").forEach((m) => m.classList.remove("open"));
}

function setupEntryItemMenuListeners() {
    document.addEventListener("click", (e) => {
        if (!e.target.closest(".entry-item-more-wrap")) closeAllEntryItemMenus();
    });
}

window.renameEntryItem = async function (event, id) {
    event.stopPropagation();
    closeAllEntryItemMenus();
    const items = _readUserItems();
    const idx = items.findIndex((r) => r.id === id);
    const draft = idx < 0 ? readEditorDrafts().find((r) => r.id === id) : null;
    if (idx < 0 && !draft) return;
    const row = draft || items[idx];

    const next = await _prompt("اسم الدرس الجديد:", row.meta?.title || "", { dismissOnBackdrop: false });
    if (next === null || next === undefined) return;
    const title = String(next).trim();
    if (!title) {
        showNotification("تنبيه", "اسم الدرس لا يمكن أن يكون فارغاً.", "warning");
        return;
    }
    // Only a saved lesson takes part in the same-level naming rule; a draft
    // has no permanent name yet.
    if (
        row.meta?.type === LESSON_TYPE &&
        hasLessonLevelCollision(items, { title, parentId: row.meta?.parentId || null, excludeId: id })
    ) {
        showNotification("تنبيه", "يوجد درس بنفس الاسم في هذا المستوى من محتواي بالفعل.", "warning");
        return;
    }
    const updated = { ...row, meta: { ...row.meta, title, updatedAt: new Date().toISOString() } };
    if (draft) upsertEditorDraft(updated);
    else {
        items[idx] = updated;
        _writeUserItems(items);
    }
    renderEntryItemsGrid();
};

window.clearAllDrafts = async function () {
    const count = readEditorDrafts().filter((r) => r.meta?.type === LESSON_DRAFT_TYPE).length;
    if (!count) return;
    if (!(await _confirm(`سيتم حذف ${count} ${count === 1 ? "مسودة" : "مسودات"} نهائياً ولا يمكن التراجع عن هذا الإجراء. متابعة؟`))) return;
    clearEditorDrafts([LESSON_DRAFT_TYPE]);
    currentDraftId = null;
    renderEntryItemsGrid();
    showNotification("تم الحذف", "تم حذف كل المسودات.", "success");
};

window.deleteEntryItem = async function (event, id) {
    event.stopPropagation();
    closeAllEntryItemMenus();
    const items = _readUserItems();
    const draft = readEditorDrafts().find((r) => r.id === id);
    const row = draft || items.find((r) => r.id === id);
    if (!row) return;
    const isDraft = row.meta?.type === LESSON_DRAFT_TYPE;
    const ok = await _confirm(
        isDraft ? "هل تريد حذف هذه المسودة نهائياً؟" : "هل تريد حذف هذا الدرس نهائياً؟",
    );
    if (!ok) return;
    if (draft) removeEditorDraft(id);
    else _writeUserItems(items.filter((r) => r.id !== id));
    renderEntryItemsGrid();
};

// ── Entry actions ─────────────────────────────────────────────────────────────

window.chooseEntryAction = function (action) {
    if (action === "new") {
        startNewLesson();
    } else if (action === "exit") {
        // The title-bar "back" button: autosave already persisted the work.
        showEntryScreen();
    }
};

function startNewLesson() {
    lessonData = emptyLessonData();
    currentDraftId = null;
    editingLessonId = null;
    publishedLessonId = null;
    lessonPasswordDraft = "";
    resetHistory();
    renderLessonForm();
    showLessonForm();
    // Persist immediately so the draft appears in "المسودات" even if the user
    // leaves before typing anything.
    autosave();
}

window.chooseUserLessonToEdit = function (id) {
    if (!openLessonById(id)) {
        showNotification("خطأ", "تعذّر العثور على هذا الدرس.", "error");
        renderEntryItemsGrid();
    }
};

/**
 * Loads a stored row (draft or saved lesson) into the editor.
 * @returns {boolean} false if the id isn't a lesson/draft-lesson row.
 */
function openLessonById(id) {
    const row = readEditorDrafts().find((r) => r.id === id) || _readUserItems().find((r) => r.id === id);
    if (!row || (row.meta?.type !== LESSON_TYPE && row.meta?.type !== LESSON_DRAFT_TYPE)) return false;

    const normalized = normalizeLessonContent(row.lesson);
    const prefs = row.meta?.readerPrefs || {};
    lessonData = {
        title: row.meta?.title || "",
        description: row.description ?? row.meta?.description ?? "",
        source: stripLegacySource(row.source ?? row.meta?.source ?? ""),
        fontId: normalizeFontId(prefs.fontId),
        passwordHash: row.passwordHash || null,
        passwordProtected: Boolean(row.passwordProtected || row.meta?.passwordProtected || row.passwordHash),
        sections: normalized.sections.length
            ? normalized.sections.map((s) => ({
                id: s.id,
                title: s.title,
                defaultHidden: s.defaultHidden,
                blocks: s.blocks.map(hydrateBlock),
            }))
            : [{ id: newLocalId("s"), title: "", defaultHidden: false, blocks: [] }],
    };

    if (row.meta.type === LESSON_DRAFT_TYPE) {
        currentDraftId = id;
        editingLessonId = null;
    } else {
        editingLessonId = id;
        currentDraftId = null;
    }

    lessonPasswordDraft = "";
    resetHistory();
    renderLessonForm();
    showLessonForm();
    return true;
}

/** Give a stored block its editor-only _localId (and fill defaults). */
function hydrateBlock(block) {
    const b = { ...block, _localId: newLocalId("b") };
    if (b.type === "lessonRef") b.type = "lesson-reference";
    if (b.type === "notebookRef") b.type = "notebook-reference";
    if (b.type === "folderRef") b.type = "folder-reference";
    if (b.type === "courseRef") b.type = "course-reference";
    if (b.type === "question") {
        if (b.questionKind === "complete") {
            delete b.options;
            delete b.correctIndex;
            delete b.correctIndexes;
            delete b.multiSelect;
            delete b.modelAnswer;
        } else if (b.questionKind === "essay") {
            b.questionKind = "essay";
            b.modelAnswer = b.modelAnswer || "";
            delete b.options;
            delete b.correctIndex;
        } else {
            b.questionKind = "mcq";
            b.options = Array.isArray(b.options) && b.options.length >= 2 ? [...b.options] : ["", ""];
            b.correctIndex = Number.isInteger(b.correctIndex) ? b.correctIndex : 0;
            b.multiSelect = Boolean(b.multiSelect);
            b.correctIndexes = b.multiSelect && Array.isArray(b.correctIndexes) && b.correctIndexes.length
                ? b.correctIndexes.filter((i) => Number.isInteger(i) && i >= 0 && i < b.options.length)
                : [b.correctIndex];
        }
    }
    return b;
}

// =============================================================================
// APP-BAR TITLE — click-to-rename (the ONLY place the lesson title is set)
// =============================================================================

const LESSON_TITLE_MAX = 200;

function updateAppTitleBar() {
    const el = document.getElementById("appTitleText");
    if (el) bindTitleEditor(el);
    if (el && !isTitleEditing(el)) {
        el.textContent = lessonData.title?.trim() || "درس بدون عنوان";
    }
}

function isTitleEditing(el = document.getElementById("appTitleText")) {
    return !!el && el.classList.contains("editing");
}

/** Single-line, whitespace-normalised, length-capped title text. */
function normalizeTitleText(raw) {
    return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, LESSON_TITLE_MAX);
}

/**
 * One-time wiring for the contenteditable title (the markup only has the
 * click / blur / keydown attributes). Pasted or dropped content is forced to
 * plain single-line text — a contenteditable otherwise accepts rich HTML and
 * line breaks, which broke the one-line title bar — and the length cap is
 * enforced while typing, not only when the edit is committed.
 */
function bindTitleEditor(el) {
    if (el._titleEditorBound) return;
    el._titleEditorBound = true;

    // Keyboard access: the title is a focusable "button" until editing starts.
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
    if (!el.hasAttribute("role")) el.setAttribute("role", "button");

    el.addEventListener("paste", (e) => {
        if (!isTitleEditing(el)) return;
        e.preventDefault();
        const text = (e.clipboardData || window.clipboardData)?.getData("text") || "";
        const flat = text.replace(/\s+/g, " ");
        if (flat) document.execCommand("insertText", false, flat);
    });
    el.addEventListener("drop", (e) => {
        if (isTitleEditing(el)) e.preventDefault();
    });
    el.addEventListener("input", (e) => {
        if (!isTitleEditing(el) || e.isComposing) return;
        // Chromium can leave a stray <br> behind after the text is cleared.
        if (el.childElementCount > 0 && !el.textContent) el.textContent = "";
        if (el.textContent.length > LESSON_TITLE_MAX) {
            el.textContent = el.textContent.slice(0, LESSON_TITLE_MAX);
            placeCaretAtEnd(el);
        }
    });
}

function placeCaretAtEnd(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
}

window.startTitleEdit = function () {
    const el = document.getElementById("appTitleText");
    if (!el) return;
    bindTitleEditor(el);

    // The markup calls this from `onclick`, which also fires for every click
    // INSIDE the box while it is already being edited. Re-running the start
    // logic there rewrote the text back to the last committed title (throwing
    // away whatever was typed) and re-selected everything, so the caret could
    // never be placed and words could not be selected with the mouse. While
    // editing, clicks belong to the browser.
    if (isTitleEditing(el)) return;

    // Keep the box at least as wide as the label it replaces so entering edit
    // mode doesn't make the bar jump; it still grows with the text (see
    // .app-title-text.editing in create-lesson.css).
    el.style.minWidth = `${Math.ceil(el.getBoundingClientRect().width)}px`;
    el.setAttribute("contenteditable", "true");
    el.textContent = lessonData.title || "";
    el.classList.add("editing");
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
};

function endTitleEdit(el) {
    el.classList.remove("editing");
    el.style.minWidth = "";
    el.scrollLeft = 0;
    el.setAttribute("contenteditable", "false");
}

window.commitTitleEdit = function () {
    const el = document.getElementById("appTitleText");
    if (!isTitleEditing(el)) return;
    const next = normalizeTitleText(el.textContent);
    endTitleEdit(el);

    if (next !== (lessonData.title || "")) {
        // Unlike a quiz's mirrored #quizTitle input, this contenteditable
        // span IS the only place lessonData.title is ever set (see the
        // section header above) — so a commit here is a single discrete
        // rename, not a per-keystroke edit. It needs its own snapshot the
        // same as any other one-shot structural change (addSection,
        // toggleSectionDefaultHidden, etc.), or renaming the lesson is
        // silently unrecoverable via Ctrl+Z.
        pushHistorySnapshot();
        lessonData.title = next;
        autosave();
    }
    updateAppTitleBar();
};

window.cancelTitleEdit = function () {
    const el = document.getElementById("appTitleText");
    if (!isTitleEditing(el)) return;
    endTitleEdit(el);
    updateAppTitleBar();
};

window.handleTitleEditKeydown = function (event) {
    const el = document.getElementById("appTitleText");
    if (!el || event.isComposing) return;

    if (!isTitleEditing(el)) {
        // Keyboard users: Enter / Space / F2 on the focused title starts a rename.
        if (event.key === "Enter" || event.key === " " || event.key === "F2") {
            event.preventDefault();
            window.startTitleEdit();
        }
        return;
    }

    if (event.key === "Enter") {
        event.preventDefault();
        el.blur(); // → onblur → commitTitleEdit
    } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        window.cancelTitleEdit();
        el.blur();
    }
};

// =============================================================================
// Markdown field primitives
// =============================================================================

// =============================================================================
// MARKDOWN FIELD PRIMITIVES (ported from create-quiz.js)
// =============================================================================
// Every text field in the editor (a markdown block, a question prompt, an
// option, an explanation, an essay model answer) is the same `.md-source`
// textarea create-quiz uses, so the ONE global bar formats all of them and
// the same drag/drop/paste media embedding works everywhere.

/** HTML for one markdown field. `id` must be unique on the page. */
function mdEditorHtml(id, value, placeholder, rows = 2) {
    const escaped = String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    return `
    <div class="wp-field" id="wrap-${id}">
      <div class="wp-pane-wrap">
        <textarea class="md-source wp-textarea" dir="auto" id="${id}" rows="${rows}" placeholder="${escapeHtml(placeholder)}">${escaped}</textarea>
        <div class="wp-preview-pane ltr md-content" id="preview-${id}" style="display:none;"></div>
      </div>
    </div>`;
}

/** AI-chat-style growing textarea: grows with content up to a cap, then scrolls. */
function autoResizeMdSource(ta, minPx = 40, maxPx = 320) {
    // Rich source fields (Tiptap) grow with their content on their own and
    // scroll inside their own max-height — only native textareas need this.
    if (!(ta instanceof HTMLTextAreaElement)) return;
    ta.style.height = "auto";
    const next = Math.min(Math.max(ta.scrollHeight, minPx), maxPx);
    ta.style.height = next + "px";
    ta.style.overflowY = ta.scrollHeight > maxPx ? "auto" : "hidden";
}

/**
 * Replace [start, end) of a textarea with `text` WITHOUT wiping the browser's
 * native Ctrl+Z history (setting .value directly clears it in every browser;
 * execCommand("insertText") goes through the real input pipeline instead).
 */
function replaceTextareaRange(ta, start, end, text) {
    // Rich source field: one undoable editor transaction (see rich-input/source-field.js).
    if (typeof ta.replaceRange === "function") {
        ta.focus();
        ta.replaceRange(start, end, text);
        return;
    }
    ta.focus();
    ta.setSelectionRange(start, end);
    const ok = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
    if (!ok) {
        const value = ta.value;
        ta.value = value.slice(0, start) + text + value.slice(end);
        ta.setSelectionRange(start + text.length, start + text.length);
    }
}

/** Wire one textarea: auto-resize, onChange, and media drop/paste embedding. */
function setupMdField(id, onChange, { minPx = 40, maxPx = 320 } = {}) {
    const textarea = document.getElementById(id);
    if (!textarea) return;
    // The textarea becomes a flat Tiptap source field (same id/classes, no
    // per-field toolbar): the one global bar formats whichever field is focused.
    const source = mountSourceField(textarea, { maxHeight: maxPx, minHeight: minPx });
    autoResizeMdSource(source, minPx, maxPx);
    source.addEventListener("input", () => {
        autoResizeMdSource(source, minPx, maxPx);
        if (onChange) onChange(source.value);
    });
    // Remembered so the global Markdown toolbar's image/audio/video buttons
    // (see setupGlobalMdBar's onMedia -> triggerMediaInsertForActiveField)
    // can replay this exact field's onChange after a picked file uploads.
    mdFieldOnChangeByTextarea.set(source, onChange);
    setupMarkdownMediaDropzone(source, onChange);
}

// textarea -> onChange, populated by setupMdField for every markdown field.
// Used by triggerMediaInsertForActiveField.
const mdFieldOnChangeByTextarea = new WeakMap();

/**
 * Opens a native file picker restricted to the given media type and, once a
 * file is chosen, routes it through the exact same upload/insert pipeline as
 * drag-and-drop or paste (handleMarkdownMediaFile) on the field that was
 * focused when the global Markdown toolbar's image/audio/video button was
 * clicked. Mirrors create-quiz.js's implementation of the same helper.
 * @param {"image"|"audio"|"video"} mediaType
 * @param {HTMLTextAreaElement|null} textarea
 */
function triggerMediaInsertForActiveField(mediaType, textarea) {
    if (!textarea || !document.body.contains(textarea)) {
        showNotification("لا يوجد حقل نشط", "اضغط داخل حقل النص أولاً، ثم أعد المحاولة.", "error");
        return;
    }
    const accept = [...(MEDIA_MIME_MAP[mediaType] || [])].join(",");
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.display = "none";
    document.body.appendChild(input);
    const onChange = mdFieldOnChangeByTextarea.get(textarea) || null;
    input.addEventListener("change", () => {
        const file = input.files?.[0];
        if (file) handleMarkdownMediaFile(textarea, file, onChange);
        input.remove();
    });
    input.addEventListener("cancel", () => input.remove());
    input.click();
}

// =============================================================================
// SHARED GLOBAL MARKDOWN + LATEX BAR
// =============================================================================

function setupGlobalMdBar() {
    return setupGlobalMarkdownToolbar({
        barId: "globalMdBar",
        onAction: (payload) => applyMarkdownToolbarAction(payload),
        onMedia: (mediaType, textarea) => triggerMediaInsertForActiveField(mediaType, textarea),
    });
}


// =============================================================================
// READER DEFAULTS — font + highlight, now living in the Markdown bar
// =============================================================================
// Formerly two <select>s in the (removed) `.lesson-metadata` card. They belong
// with the other text-formatting controls, so they're injected into the bar as
// a small group: a font dropdown, and a "default highlight" dropdown. These
// are the author's OPTIONAL reader defaults (saved as reader_prefs_default);
// the per-word colors come from the ==text==(color) swatches above instead.

function setupReaderDefaultsBar() {
    const bar = document.getElementById("globalMdBar");
    if (!bar) return;
    let fontSelect = document.getElementById("lessonFontSelect");
    if (!fontSelect) {
        const group = document.createElement("div");
        group.className = "gmd-group gmd-group-reader";
        group.id = "gmdReaderDefaults";
        const sep = document.createElement("div");
        sep.className = "gmd-separator";
        sep.setAttribute("aria-hidden", "true");
        fontSelect = document.createElement("select");
        fontSelect.id = "lessonFontSelect";
        fontSelect.className = "gmd-select";
        group.appendChild(fontSelect);
        bar.append(sep, group);
    }
    fontSelect.title = "الخط الافتراضي للقارئ";
    fontSelect.setAttribute("aria-label", "الخط الافتراضي للقارئ");
    if (!fontSelect.options.length) {
        fontSelect.innerHTML = FONT_CHOICES.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.label)}</option>`).join("");
    }
    if (fontSelect.dataset.lessonFontBound === "1") return;
    fontSelect.dataset.lessonFontBound = "1";
    fontSelect.addEventListener("change", () => {
        const nextFont = normalizeFontId(fontSelect.value);
        if (nextFont === lessonData.fontId) return;
        pushHistorySnapshot();
        lessonData.fontId = nextFont;
        applyLessonFontToEditor();
        autosave();
    });
}

function applyLessonFontToEditor() {
    const prefs = { fontId: normalizeFontId(lessonData.fontId) };
    const creator = document.getElementById("lessonCreatorForm");
    if (creator) applyReaderPrefs(creator, prefs);
    const editorPreviews = document.querySelectorAll(".lesson-md-preview, .lesson-preview-article");
    editorPreviews.forEach((el) => applyReaderPrefs(el, prefs));
}

function syncReaderDefaultsBar() {
    // Only the font <select> exists in the bar (the per-word highlight color
    // comes from the ==text==(color) picker, not a reader-default control).
    const f = document.getElementById("lessonFontSelect");
    if (f) f.value = normalizeFontId(lessonData.fontId);
    applyLessonFontToEditor();
}

// =============================================================================
// MEDIA — upload (admin only, like create-quiz) + drag/drop/paste embedding
// =============================================================================

const MEDIA_MIME_MAP = {
    image: new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/svg+xml"]),
    audio: new Set(["audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "audio/aac", "audio/x-m4a", "audio/mp4"]),
    video: new Set(["video/mp4", "video/webm", "video/ogg"]),
};
const MEDIA_MAX_SIZE = { image: 5 * 1024 * 1024, audio: 10 * 1024 * 1024, video: 50 * 1024 * 1024 };
const MEDIA_TYPE_LABELS = { image: "الصور", audio: "الملفات الصوتية", video: "الفيديو" };
const MEDIA_EXT_MAP = {
    "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
    "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/wav": "wav", "audio/webm": "webm", "audio/aac": "aac",
    "audio/x-m4a": "m4a", "audio/mp4": "m4a",
    "video/mp4": "mp4", "video/webm": "webm", "video/ogg": "ogv",
};

function detectMediaTypeFromFile(file) {
    if (!file || !file.type) return null;
    for (const type of ["image", "audio", "video"]) {
        if (MEDIA_MIME_MAP[type].has(file.type)) return type;
    }
    return null;
}

function detectMediaTypeFromUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    if (isYouTubeUrl(url)) return "video";
    const path = url.split(/[?#]/)[0].toLowerCase();
    if (/\.(jpe?g|png|gif|webp|svg)$/.test(path)) return "image";
    if (/\.(mp3|ogg|wav|aac|m4a)$/.test(path)) return "audio";
    if (/\.(mp4|webm|ogv)$/.test(path)) return "video";
    return null;
}

/** Downscale + re-encode as JPEG; returns the smaller of {compressed, original}. */
async function compressImageFile(file, { maxDim = 1600, quality = 0.82, qualityFloor = 0.6 } = {}) {
    if (!file || !file.type) return file;
    if (file.type === "image/svg+xml" || file.type === "image/gif") return file;
    let bitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch (err) {
        console.warn("[create-lesson] image decode failed, using original", err);
        return file;
    }
    try {
        const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
        const blob = await new Promise((resolve) =>
            canvas.toBlob((b) => resolve(b), "image/jpeg", Math.max(quality, qualityFloor)),
        );
        if (!blob || blob.size >= file.size) return file;
        const baseName = file.name ? file.name.replace(/\.[^.]+$/, "") : "image";
        return new File([blob], `${baseName}.jpg`, { type: "image/jpeg", lastModified: Date.now() });
    } catch (err) {
        console.warn("[create-lesson] image compression failed, using original", err);
        return file;
    } finally {
        bitmap.close?.();
    }
}

function buildMediaHtmlTag(mediaType, url, opts = {}) {
    const esc = (v) => String(v ?? "").replace(/"/g, "&quot;");
    if (mediaType === "image") {
        const dims = (opts.width ? ` width="${opts.width}"` : "") + (opts.height ? ` height="${opts.height}"` : "");
        return `<img${dims} alt="${esc(opts.alt ?? "صورة توضيحية")}" src="${esc(url)}" />`;
    }
    if (mediaType === "video" && isYouTubeUrl(url)) {
        return `![video](${url})`;
    }
    return `<${mediaType} src="${esc(url)}"></${mediaType}>`;
}

/** Same "quiz-media" bucket + per-user path + compression as create-quiz.js. */
async function uploadMediaFile(file, mediaType) {
    let workingFile = file;
    let dims = null;
    if (mediaType === "image") {
        workingFile = await compressImageFile(workingFile);
        try {
            const bitmap = await createImageBitmap(workingFile);
            dims = { width: bitmap.width, height: bitmap.height };
            bitmap.close?.();
        } catch {
            dims = null;
        }
    }
    if (workingFile.size > MEDIA_MAX_SIZE[mediaType]) {
        const maxMb = MEDIA_MAX_SIZE[mediaType] / (1024 * 1024);
        throw new Error(`الحد الأقصى لـ ${MEDIA_TYPE_LABELS[mediaType]} هو ${maxMb} ميجابايت.`);
    }
    if (workingFile.size === 0) throw new Error("الملف المحدد فارغ.");

    const client = await ensureSharedSupabaseClient();
    if (!client) throw new Error("تعذّر الاتصال بـ Supabase. حاول تسجيل الخروج والدخول مجدداً.");
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData?.session) throw new Error("جلسة Supabase منتهية. أعد تسجيل الدخول.");

    const uid = sessionData.session.user.id;
    const ext = MEDIA_EXT_MAP[workingFile.type] || "bin";
    const random = Math.random().toString(36).slice(2, 9);
    const storagePath = `${mediaType}s/${uid}/${Date.now()}-${random}.${ext}`;

    await reserveStorage("quiz-media", storagePath, workingFile.size, mediaType);
    const { error: uploadError } = await client.storage
        .from("quiz-media")
        .upload(storagePath, workingFile, { contentType: workingFile.type, upsert: false });
    if (uploadError) { await releaseStorage("quiz-media", [storagePath]); throw new Error(uploadError.message); }

    const { data: urlData } = client.storage.from("quiz-media").getPublicUrl(storagePath);
    if (!urlData?.publicUrl) throw new Error("تم الرفع لكن فشل توليد الرابط.");
    return { url: urlData.publicUrl, dims };
}

/** GitHub-style: insert a placeholder, upload in the background, swap in the tag. */
async function handleMarkdownMediaFile(textarea, file, onChange) {
    // Uploading into the shared bucket is admin-only (same rule as create-quiz);
    // everyone can still paste a link.
    if (!isAdmin) {
        showNotification(
            "غير مسموح",
            "رفع الملفات متاح للمشرفين فقط. الصق رابط الملف مباشرة بدلاً من ذلك.",
            "error",
        );
        return;
    }
    const mediaType = detectMediaTypeFromFile(file);
    if (!mediaType) {
        showNotification(
            "نوع غير مدعوم",
            `نوع الملف (${file.type || "غير معروف"}) غير مدعوم. الأنواع المدعومة: صور، صوت، فيديو.`,
            "error",
        );
        return;
    }

    const uploadTag = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const placeholder = `![Uploading ${uploadTag}…]()`;
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    replaceTextareaRange(textarea, start, end, placeholder);
    autoResizeMdSource(textarea);
    if (onChange) onChange(textarea.value);

    const replacePlaceholder = (replacement) => {
        const idx = textarea.value.indexOf(placeholder);
        if (idx === -1) return;
        replaceTextareaRange(textarea, idx, idx + placeholder.length, replacement);
        autoResizeMdSource(textarea);
        if (onChange) onChange(textarea.value);
    };

    try {
        const { url, dims } = await uploadMediaFile(file, mediaType);
        replacePlaceholder(buildMediaHtmlTag(mediaType, url, { width: dims?.width, height: dims?.height, alt: file.name }));
    } catch (err) {
        console.error("[handleMarkdownMediaFile]", err);
        replacePlaceholder("");
        showNotification("خطأ في الرفع", err.message || "حدث خطأ أثناء رفع الملف.", "error");
    }
}

/** Drag/drop + paste media handling for one .md-source textarea. */
function setupMarkdownMediaDropzone(textarea, onChange) {
    let dragDepth = 0;

    textarea.addEventListener("dragenter", (e) => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        dragDepth++;
        textarea.classList.add("md-source--drag-active");
    }, true);
    textarea.addEventListener("dragover", (e) => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
    }, true);
    textarea.addEventListener("dragleave", () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) textarea.classList.remove("md-source--drag-active");
    }, true);
    textarea.addEventListener("drop", (e) => {
        const files = e.dataTransfer?.files;
        if (!files || !files.length) return;
        e.preventDefault();
        e.stopPropagation();
        dragDepth = 0;
        textarea.classList.remove("md-source--drag-active");
        Array.from(files).forEach((f) => handleMarkdownMediaFile(textarea, f, onChange));
    }, true);

    textarea.addEventListener("paste", (e) => {
        // Case 1: an actual file/screenshot on the clipboard.
        const fileItems = Array.from(e.clipboardData?.items || []).filter((i) => i.kind === "file");
        if (fileItems.length) {
            e.preventDefault();
            e.stopPropagation();
            fileItems.forEach((item) => {
                const f = item.getAsFile();
                if (f) handleMarkdownMediaFile(textarea, f, onChange);
            });
            return;
        }
        const text = e.clipboardData?.getData("text/plain");
        if (!text) return;
        const trimmed = text.trim();

        // Case 2: a bare media URL (YouTube / direct image / audio / video link).
        const mediaType = detectMediaTypeFromUrl(trimmed);
        if (mediaType) {
            e.preventDefault();
            e.stopPropagation();
            replaceTextareaRange(textarea, textarea.selectionStart, textarea.selectionEnd, buildMediaHtmlTag(mediaType, trimmed));
            autoResizeMdSource(textarea);
            if (onChange) onChange(textarea.value);
            return;
        }

        // Case 3: a raw <img>/<video>/<audio> snippet ("copy image").
        if (/^<(img|video|audio|source)\b[^>]*\bsrc=["'][^"']*["'][^>]*>/i.test(trimmed)) {
            e.preventDefault();
            e.stopPropagation();
            replaceTextareaRange(textarea, textarea.selectionStart, textarea.selectionEnd, trimmed);
            autoResizeMdSource(textarea);
            if (onChange) onChange(textarea.value);
        }
    }, true);
}

// =============================================================================
// KEYBOARD SHORTCUTS
// =============================================================================

function isTextEditableElement(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function setupKeyboardShortcuts() {
    document.addEventListener("keydown", (e) => {
        // Only active while the editor (not the entry grid) is showing.
        if (!document.body.classList.contains("lesson-form-active")) return;

        // Alt+N: new section. Physical key (e.code) so it works on Arabic layouts.
        if (e.altKey && e.code === "KeyN") {
            e.preventDefault();
            window.addSection();
        }

        // Ctrl+S: save.
        if ((e.ctrlKey || e.metaKey) && e.key === "s") {
            e.preventDefault();
            window.saveLesson();
        }

        // Ctrl+P: preview.
        if ((e.ctrlKey || e.metaKey) && e.key === "p") {
            e.preventDefault();
            window.previewLesson();
        }

        // Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z — structural undo/redo. Skipped inside
        // text fields so the field's own native undo handles text edits.
        const inText = isTextEditableElement(e.target);
        if (!inText && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
            e.preventDefault();
            window.performUndo();
        }
        if (!inText && (e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
            e.preventDefault();
            window.performRedo();
        }
    });
}

// =============================================================================
// RENDERING THE LESSON FORM
// =============================================================================

function autosizeLessonDescription() {
    const el = document.getElementById("lessonDescriptionInput");
    if (!el || !el.offsetParent) return; // hidden → scrollHeight is 0
    el.style.height = "auto";
    const next = Math.min(Math.max(el.scrollHeight, 44), 240);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > 240 ? "auto" : "hidden";
}

function syncLessonMetadataForm() {
    const description = document.getElementById("lessonDescriptionInput");
    const count = document.getElementById("lessonDescriptionCount");
    if (description) {
        description.value = lessonData.description || "";
        autosizeLessonDescription();
        // The form may still be hidden here; re-measure once it is shown.
        requestAnimationFrame(autosizeLessonDescription);
        setTimeout(autosizeLessonDescription, 300);
    }
    if (count) count.textContent = `${(lessonData.description || "").length} / 1200`;

    const source = document.getElementById("lessonSource");
    if (source) source.value = lessonData.source || "";

    const password = document.getElementById("lessonPasswordInput");
    const state = document.getElementById("lessonPasswordState");
    const remove = document.getElementById("lessonPasswordRemove");
    const copy = document.getElementById("lessonPasswordCopy");
    if (password) {
        password.value = lessonPasswordDraft;
        password.placeholder = lessonData.passwordProtected ? "كلمة المرور الحالية محفوظة — اكتب الجديدة لتغييرها" : "اختياري، 4 أحرف على الأقل";
    }
    if (state) state.textContent = lessonData.passwordProtected ? "هذا الدرس محمي بكلمة مرور." : "بدون حماية بكلمة مرور.";
    if (remove) {
        remove.hidden = !lessonData.passwordProtected;
        remove.disabled = !lessonData.passwordProtected;
    }
    if (copy) copy.disabled = !lessonPasswordDraft;
}

window.updateLessonDescription = function (value) {
    lessonData.description = String(value || "").slice(0, 1200);
    autosizeLessonDescription();
    const count = document.getElementById("lessonDescriptionCount");
    if (count) count.textContent = `${lessonData.description.length} / 1200`;
    autosave();
};

window.updateLessonSource = function (value) {
    lessonData.source = String(value || "").slice(0, 500);
    autosave();
};

window.toggleLessonPasswordVisibility = function () {
    const input = document.getElementById("lessonPasswordInput");
    const button = document.getElementById("lessonPasswordToggle");
    if (!input || !button) return;
    const visible = input.type === "text";
    input.type = visible ? "password" : "text";
    button.setAttribute("aria-label", visible ? "إظهار كلمة مرور الدرس" : "إخفاء كلمة مرور الدرس");
    button.title = visible ? "إظهار" : "إخفاء";
};

window.copyLessonPassword = async function () {
    const input = document.getElementById("lessonPasswordInput");
    const value = lessonPasswordDraft || input?.value || "";
    if (!value) return;
    try {
        await navigator.clipboard.writeText(value);
        showNotification("تم النسخ", "تم نسخ كلمة مرور الدرس.", "success");
    } catch {
        showNotification("تعذّر النسخ", "لم يتمكن المتصفح من نسخ كلمة المرور تلقائيًا.", "error");
    }
};

window.removeLessonPassword = function () {
    if (!lessonData.passwordProtected && !lessonPasswordDraft) return;
    pushHistorySnapshot();
    lessonPasswordDraft = "";
    lessonData.passwordHash = null;
    lessonData.passwordProtected = false;
    syncLessonMetadataForm();
    autosave();
};

window.handleLessonPasswordInput = function (value) {
    const job = ++lessonPasswordHashJob;
    const next = String(value || "");
    lessonPasswordDraft = next;
    if (!next) {
        lessonPasswordHashPromise = Promise.resolve(null);
        lessonData.passwordHash = null;
        // An already-published password remains protected until explicitly removed.
        syncLessonMetadataForm();
        autosave();
        return;
    }
    try {
        validateLessonPasswordInput(next);
    } catch (error) {
        syncLessonMetadataForm();
        showNotification("كلمة المرور غير صالحة", error.message, "warning");
        return;
    }
    lessonPasswordHashPromise = sha256Hex(next).then((hash) => {
        if (job !== lessonPasswordHashJob) return null;
        lessonData.passwordHash = hash;
        lessonData.passwordProtected = true;
        syncLessonMetadataForm();
        autosave();
        return hash;
    }).catch((error) => {
        console.error("[create-lesson] lesson password hashing failed:", error);
        showNotification("خطأ", "تعذّر إعداد حماية الدرس.", "error");
        return null;
    });
};

async function ensureLessonPasswordHashReady() {
    if (!lessonPasswordDraft) return true;
    try {
        await lessonPasswordHashPromise;
        return Boolean(lessonData.passwordHash);
    } catch {
        return false;
    }
}

function renderLessonForm() {
    updateAppTitleBar();
    syncLessonMetadataForm();
    syncReaderDefaultsBar();
    renderSections();
    updateSectionNavigator();
}

/**
 * Re-renders every section card. Any unsaved text sitting in a focused field
 * is already in lessonData (fields write through on every input event), so a
 * full re-render never loses typing.
 */
function renderSections() {
    const container = document.getElementById("sectionsContainer");
    if (!container) return;
    container.innerHTML = lessonData.sections.map((s, i) => sectionCardHtml(s, i)).join("");
    lessonData.sections.forEach((section) => {
        section.blocks.forEach((block) => wireBlock(section.id, block));
    });
}

function sectionCardHtml(section, index) {
    const sid = escapeHtml(section.id);
    const isFirst = index === 0;
    const isLast = index === lessonData.sections.length - 1;
    const icon = (d) =>
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    return `
    <div class="lesson-section-card" id="section-${sid}" data-section-id="${sid}">
      <div class="lesson-section-card-header">
        <div class="lesson-section-title-group">
          <span class="lesson-section-index">${index + 1}</span>
          <input type="text" class="form-input lesson-section-title-input" placeholder="عنوان القسم (اختياري)"
            value="${escapeHtml(section.title)}" maxlength="200" oninput="updateSectionTitle('${sid}', this.value)">
        </div>
        <div class="lesson-section-actions">
          <label class="lesson-section-hidden-toggle" title="إخفاء هذا القسم افتراضياً حتى يُكشف بشرط">
            <input type="checkbox" ${section.defaultHidden ? "checked" : ""} onchange="toggleSectionDefaultHidden('${sid}', this.checked)">
            <span>مخفي افتراضياً</span>
          </label>
          <button type="button" class="lesson-icon-btn" title="نقل لأعلى" ${isFirst ? "disabled" : ""} onclick="moveSection('${sid}', -1)">${icon('<path d="m18 15-6-6-6 6"/>')}</button>
          <button type="button" class="lesson-icon-btn" title="نقل لأسفل" ${isLast ? "disabled" : ""} onclick="moveSection('${sid}', 1)">${icon('<path d="m6 9 6 6 6-6"/>')}</button>
          <button type="button" class="lesson-icon-btn" title="مضاعفة القسم" onclick="duplicateSection('${sid}')">${icon('<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>')}</button>
          <button type="button" class="lesson-icon-btn lesson-icon-btn-danger" title="حذف القسم" onclick="removeSection('${sid}')">${icon('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>')}</button>
        </div>
      </div>

      <div class="lesson-blocks-list">
        ${section.blocks.map((b, i) => blockCardHtml(section.id, b, i, section.blocks.length)).join("")}
      </div>

      <div class="lesson-add-block-row">
        <button type="button" class="btn btn-secondary btn-sm" onclick="addBlock('${sid}', 'markdown')">+ نص</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addBlock('${sid}', 'quizRef')">+ امتحان مرتبط</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addBlock('${sid}', 'lesson-reference')">+ درس مرتبط</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addBlock('${sid}', 'notebook-reference')">+ دفتر مرتبط</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addBlock('${sid}', 'folder-reference')">+ مجلد مرتبط</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addBlock('${sid}', 'course-reference')">+ مادة مرتبطة</button>
        <button type="button" class="btn btn-secondary btn-sm" onclick="addBlock('${sid}', 'question')">+ سؤال مدمج</button>
      </div>
    </div>`;
}

// =============================================================================
// SECTION CRUD
// =============================================================================

function findSection(sectionId) {
    return lessonData.sections.find((s) => s.id === sectionId) || null;
}

function findBlock(sectionId, localId) {
    return findSection(sectionId)?.blocks.find((b) => b._localId === localId) || null;
}

window.addSection = function () {
    pushHistorySnapshot();
    lessonData.sections.push({ id: newLocalId("s"), title: "", defaultHidden: false, blocks: [] });
    renderSections();
    updateSectionNavigator();
    autosave();
    const last = lessonData.sections[lessonData.sections.length - 1];
    document.getElementById(`section-${last.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
};

// Per-keystroke title edits are NOT snapshotted (see the undo/redo header).
window.updateSectionTitle = function (sectionId, value) {
    const section = findSection(sectionId);
    if (!section) return;
    section.title = value;
    updateSectionNavigator();
    refreshAllRuleDropdowns();
    autosave();
};

window.toggleSectionDefaultHidden = function (sectionId, checked) {
    const section = findSection(sectionId);
    if (!section) return;
    pushHistorySnapshot();
    section.defaultHidden = checked;
    updateSectionNavigator();
    autosave();
};

window.moveSection = function (sectionId, delta) {
    const idx = lessonData.sections.findIndex((s) => s.id === sectionId);
    const target = idx + delta;
    if (idx === -1 || target < 0 || target >= lessonData.sections.length) return;
    pushHistorySnapshot();
    [lessonData.sections[idx], lessonData.sections[target]] = [lessonData.sections[target], lessonData.sections[idx]];
    renderSections();
    updateSectionNavigator();
    autosave();
};

window.duplicateSection = function (sectionId) {
    const idx = lessonData.sections.findIndex((s) => s.id === sectionId);
    if (idx === -1) return;
    pushHistorySnapshot();
    const src = lessonData.sections[idx];
    const copy = {
        id: newLocalId("s"),
        title: src.title ? `${src.title} (نسخة)` : "",
        defaultHidden: src.defaultHidden,
        // Fresh block + question ids: question ids must stay unique across the
        // whole lesson (validator + reader progress both key off them), and a
        // copied reveal rule would still point at the ORIGINAL target section.
        blocks: src.blocks.map((b) => {
            const clone = JSON.parse(JSON.stringify(b));
            clone._localId = newLocalId("b");
            if (clone.type === "question") clone.id = newLocalId("q");
            return clone;
        }),
    };
    lessonData.sections.splice(idx + 1, 0, copy);
    renderSections();
    updateSectionNavigator();
    autosave();
};

window.removeSection = async function (sectionId) {
    if (lessonData.sections.length <= 1) {
        showNotification("تنبيه", "يجب أن يبقى قسم واحد على الأقل في الدرس.", "warning");
        return;
    }
    if (!(await _confirm("هل تريد حذف هذا القسم وكل محتواه؟"))) return;
    pushHistorySnapshot();
    lessonData.sections = lessonData.sections.filter((s) => s.id !== sectionId);
    // Clear reveal rules elsewhere that pointed at the deleted section, so a
    // save never carries a dangling revealSection.
    for (const section of lessonData.sections) {
        for (const block of section.blocks) {
            if (block.type !== "question") continue;
            if (block.onWrong?.revealSection === sectionId) delete block.onWrong;
            if (block.onCorrect?.revealSection === sectionId) delete block.onCorrect;
        }
    }
    renderSections();
    updateSectionNavigator();
    autosave();
};

// =============================================================================
// SECTION NAVIGATOR (sidebar widget)
// =============================================================================

function updateSectionNavigator() {
    const panel = document.getElementById("createLessonSectionNavPanel");
    const count = document.getElementById("createLessonSectionNavCount");
    if (!panel || !count) return;
    count.textContent = String(lessonData.sections.length);
    panel.innerHTML = lessonData.sections
        .map(
            (s, i) =>
                `<button type="button" class="create-question-nav-item${s.defaultHidden ? " incomplete" : ""}" title="${escapeHtml(s.title || `قسم ${i + 1}`)}" onclick="scrollToSection('${escapeHtml(s.id)}')">${i + 1}</button>`,
        )
        .join("");
}

window.scrollToSection = function (sectionId) {
    document.getElementById(`section-${sectionId}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
};

function setupSectionNavigatorToggle() {
    document.addEventListener("click", (event) => {
        const toggle = event.target.closest("#createLessonSectionNavToggle");
        if (!toggle) return;
        const nav = document.getElementById("createLessonSectionNav");
        const panel = document.getElementById("createLessonSectionNavPanel");
        const isOpen = nav.classList.toggle("is-open");
        toggle.setAttribute("aria-expanded", String(isOpen));
        panel.hidden = !isOpen;
    });
}

// =============================================================================
// BLOCK CRUD
// =============================================================================

function makeBlock(type) {
    const _localId = newLocalId("b");
    if (type === "markdown") return { type: "markdown", body: "", _localId };
    if (type === "media") return { type: "media", url: "", kind: "image", alt: "", _localId };
    if (type === "quizRef") return { type: "quizRef", quizId: "", title: "", _localId };
    if (type === "lesson-reference") return { type: "lesson-reference", lessonId: "", title: "", _localId };
    if (type === "notebook-reference") return { type: "notebook-reference", notebookId: "", title: "", _localId };
    if (type === "folder-reference") return { type: "folder-reference", folderId: "", title: "", _localId };
    if (type === "course-reference") return { type: "course-reference", courseId: "", title: "", _localId };
    return {
        type: "question",
        id: newLocalId("q"),
        questionKind: "mcq",
        prompt: "",
        options: ["", ""],
        correctIndex: 0,
        multiSelect: false,
        correctIndexes: [0],
        explanation: "",
        _localId,
    };
}

window.addBlock = function (sectionId, type) {
    const section = findSection(sectionId);
    if (!section) return;
    if (section.blocks.length >= 40) {
        showNotification("تنبيه", "الحد الأقصى 40 عنصراً لكل قسم.", "warning");
        return;
    }
    pushHistorySnapshot();
    section.blocks.push(makeBlock(type));
    renderSections();
    autosave();
};

// Insert-menu helper: the inline handlers can't see the module-scoped
// lessonData, so they call this instead.
window.addBlockToLastSection = function (type) {
    if (!lessonData.sections.length) window.addSection();
    const last = lessonData.sections[lessonData.sections.length - 1];
    if (last) window.addBlock(last.id, type);
};

window.showEditorShortcuts = function () {
    showNotification("اختصارات لوحة المفاتيح", "Ctrl+S للحفظ، Ctrl+Z للتراجع، Ctrl+Y للإعادة.", "info");
};

window.removeBlock = async function (sectionId, localId) {
    if (!(await _confirm("هل تريد حذف هذا العنصر؟"))) return;
    const section = findSection(sectionId);
    if (!section) return;
    pushHistorySnapshot();
    section.blocks = section.blocks.filter((b) => b._localId !== localId);
    renderSections();
    autosave();
};

window.moveBlock = function (sectionId, localId, delta) {
    const section = findSection(sectionId);
    if (!section) return;
    const idx = section.blocks.findIndex((b) => b._localId === localId);
    const target = idx + delta;
    if (idx === -1 || target < 0 || target >= section.blocks.length) return;
    pushHistorySnapshot();
    [section.blocks[idx], section.blocks[target]] = [section.blocks[target], section.blocks[idx]];
    renderSections();
    autosave();
};

window.duplicateBlock = function (sectionId, localId) {
    const section = findSection(sectionId);
    if (!section) return;
    const idx = section.blocks.findIndex((b) => b._localId === localId);
    if (idx === -1) return;
    if (section.blocks.length >= 40) {
        showNotification("تنبيه", "الحد الأقصى 40 عنصراً لكل قسم.", "warning");
        return;
    }
    pushHistorySnapshot();
    const clone = JSON.parse(JSON.stringify(section.blocks[idx]));
    clone._localId = newLocalId("b");
    if (clone.type === "question") clone.id = newLocalId("q");
    section.blocks.splice(idx + 1, 0, clone);
    renderSections();
    autosave();
};

const BLOCK_LABELS = {
    markdown: "نص (Markdown)",
    media: "وسائط",
    quizRef: "امتحان مرتبط",
    "lesson-reference": "درس مرتبط",
    "notebook-reference": "دفتر مرتبط",
    "folder-reference": "مجلد مرتبط",
    "course-reference": "مادة مرتبطة",
    question: "سؤال مدمج",
};

function blockCardHtml(sectionId, block, index, total) {
    const sid = escapeHtml(sectionId);
    const bid = escapeHtml(block._localId);
    const isFirst = index === 0;
    const isLast = index === total - 1;
    const icon = (d) =>
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

    let inner;
    if (block.type === "markdown") inner = markdownBlockInnerHtml(block);
    else if (block.type === "media") inner = mediaBlockInnerHtml(sectionId, block);
    else if (block.type === "quizRef") inner = quizRefBlockInnerHtml(sectionId, block);
    else if (block.type === "lesson-reference") inner = lessonRefBlockInnerHtml(sectionId, block);
    else if (EMBED_PICKERS[block.type]) inner = embedRefBlockInnerHtml(sectionId, block);
    else inner = questionBlockInnerHtml(sectionId, block);

    return `
    <div class="lesson-block-card" data-block-type="${block.type}" data-local-id="${bid}">
      <div class="lesson-block-card-header">
        <span class="lesson-block-type-label">${BLOCK_LABELS[block.type] || ""}</span>
        <div class="lesson-block-card-actions">
          <button type="button" class="lesson-icon-btn" title="نقل لأعلى" ${isFirst ? "disabled" : ""} onclick="moveBlock('${sid}', '${bid}', -1)">${icon('<path d="m18 15-6-6-6 6"/>')}</button>
          <button type="button" class="lesson-icon-btn" title="نقل لأسفل" ${isLast ? "disabled" : ""} onclick="moveBlock('${sid}', '${bid}', 1)">${icon('<path d="m6 9 6 6 6-6"/>')}</button>
          <button type="button" class="lesson-icon-btn" title="مضاعفة" onclick="duplicateBlock('${sid}', '${bid}')">${icon('<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>')}</button>
          <button type="button" class="lesson-icon-btn lesson-icon-btn-danger" title="حذف" onclick="removeBlock('${sid}', '${bid}')">${icon('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>')}</button>
        </div>
      </div>
      ${inner}
    </div>`;
}

/** Attach behaviour to a block's freshly-rendered DOM (called after every render). */
function wireBlock(sectionId, block) {
    if (block.type === "markdown") {
        setupMdField(`md-${block._localId}`, (val) => {
            block.body = val;
            autosave();
        }, { minPx: 120 });
    } else if (block.type === "question") {
        wireQuestionBlock(sectionId, block);
    } else if (block.type === "media") {
        wireMediaDropzone(sectionId, block);
    }
}

// ── Markdown block ───────────────────────────────────────────────────────────
// A plain `.md-source` field — the global bar (Markdown + LaTeX + per-word
// highlight colors + media) formats it. A Write/Preview toggle sits above.

function markdownBlockInnerHtml(block) {
    const fid = `md-${block._localId}`;
    return `
    <div class="lesson-md-editor" data-field-id="${fid}">
      <div class="lesson-md-tabs">
        <button type="button" class="lesson-md-tab active" data-mode="write" onclick="setMdMode('${fid}', 'write')">كتابة</button>
        <button type="button" class="lesson-md-tab" data-mode="preview" onclick="setMdMode('${fid}', 'preview')">معاينة</button>
      </div>
      ${mdEditorHtml(fid, block.body, "اكتب محتوى القسم هنا… يدعم Markdown و LaTeX ($...$) والتظليل الملوّن", 5)}
    </div>`;
}

window.setMdMode = function (fieldId, mode) {
    const root = document.querySelector(`.lesson-md-editor[data-field-id="${fieldId}"]`);
    if (!root) return;
    const textarea = document.getElementById(fieldId);
    const preview = document.getElementById(`preview-${fieldId}`);
    if (!textarea || !preview) return;
    root.querySelectorAll(".lesson-md-tab").forEach((t) => t.classList.toggle("active", t.dataset.mode === mode));
    root.classList.toggle("is-previewing", mode === "preview");
    // The field is a rich source field: hide its whole root (not just the host) in preview.
    const inputSurface = textarea.closest(".rmci-root") || textarea;
    if (mode === "preview") {
        preview.innerHTML = renderMarkdown(textarea.value || "");
        inputSurface.style.display = "none";
        preview.style.display = "";
    } else {
        inputSurface.style.display = "";
        textarea.style.display = "";
        preview.style.display = "none";
        textarea.focus();
    }
};

// ── Media block ──────────────────────────────────────────────────────────────

function mediaPreviewHtml(block) {
    if (!block.url) return "";
    if (block.kind === "image") return `<img src="${escapeHtml(block.url)}" alt="${escapeHtml(block.alt || "")}" class="lesson-media-preview-img">`;
    if (block.kind === "audio") return `<audio src="${escapeHtml(block.url)}" controls></audio>`;
    return `<video src="${escapeHtml(block.url)}" controls class="lesson-media-preview-video"></video>`;
}

function mediaBlockInnerHtml(sectionId, block) {
    const sid = escapeHtml(sectionId);
    const bid = escapeHtml(block._localId);
    return `
    <div class="lesson-media-editor">
      ${isAdmin ? `
      <div class="lesson-media-dropzone" data-local-id="${bid}">
        <input type="file" class="lesson-media-file-input" accept="image/*,audio/*,video/*" onchange="handleMediaFileInput(event, '${sid}', '${bid}')">
        <p>اسحب ملفاً هنا أو اضغط للاختيار، أو الصق رابطاً مباشرة أدناه</p>
      </div>` : ""}
      <div class="form-row">
        <div class="form-group">
          <label>رابط الوسائط</label>
          <input type="text" class="form-input" dir="ltr" value="${escapeHtml(block.url)}" placeholder="https://…"
            oninput="updateMediaField('${sid}', '${bid}', 'url', this.value)">
        </div>
        <div class="form-group">
          <label>النوع</label>
          <select class="form-input" onchange="updateMediaField('${sid}', '${bid}', 'kind', this.value, true)">
            <option value="image" ${block.kind === "image" ? "selected" : ""}>صورة</option>
            <option value="audio" ${block.kind === "audio" ? "selected" : ""}>صوت</option>
            <option value="video" ${block.kind === "video" ? "selected" : ""}>فيديو</option>
          </select>
        </div>
      </div>
      ${block.kind === "image" ? `
      <div class="form-group">
        <label>نص بديل (alt)</label>
        <input type="text" class="form-input" value="${escapeHtml(block.alt || "")}" placeholder="وصف الصورة"
          oninput="updateMediaField('${sid}', '${bid}', 'alt', this.value)">
      </div>` : ""}
      <div class="lesson-media-preview" id="media-preview-${bid}">${mediaPreviewHtml(block)}</div>
    </div>`;
}

window.updateMediaField = function (sectionId, localId, field, value, structural = false) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    if (structural) pushHistorySnapshot();
    block[field] = value;
    autosave();
    if (field === "kind") {
        renderSections(); // alt field only shows for images
        return;
    }
    if (field === "url") {
        const el = document.getElementById(`media-preview-${localId}`);
        if (el) el.innerHTML = mediaPreviewHtml(block);
    }
};

window.handleMediaFileInput = async function (event, sectionId, localId) {
    const file = event.target.files?.[0];
    if (!file) return;
    await uploadIntoMediaBlock(file, sectionId, localId);
    event.target.value = "";
};

function wireMediaDropzone(sectionId, block) {
    const zone = document.querySelector(`.lesson-media-dropzone[data-local-id="${block._localId}"]`);
    if (!zone) return;
    zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("is-dragover"); });
    zone.addEventListener("dragleave", () => zone.classList.remove("is-dragover"));
    zone.addEventListener("drop", async (e) => {
        e.preventDefault();
        zone.classList.remove("is-dragover");
        const file = e.dataTransfer?.files?.[0];
        if (file) await uploadIntoMediaBlock(file, sectionId, block._localId);
    });
}

async function uploadIntoMediaBlock(file, sectionId, localId) {
    if (!isAdmin) {
        showNotification("غير مسموح", "رفع الملفات متاح للمشرفين فقط. الصق رابط الملف مباشرة بدلاً من ذلك.", "error");
        return;
    }
    const block = findBlock(sectionId, localId);
    if (!block) return;
    const mediaType = detectMediaTypeFromFile(file);
    if (!mediaType) {
        showNotification("خطأ", "نوع الملف غير مدعوم.", "error");
        return;
    }
    const previewEl = document.getElementById(`media-preview-${localId}`);
    if (previewEl) previewEl.innerHTML = `<p class="lesson-media-uploading">جاري الرفع…</p>`;
    try {
        const { url } = await uploadMediaFile(file, mediaType);
        pushHistorySnapshot();
        block.url = url;
        block.kind = mediaType;
        autosave();
        renderSections();
    } catch (err) {
        showNotification("خطأ", err.message || "فشل رفع الملف.", "error");
        if (previewEl) previewEl.innerHTML = mediaPreviewHtml(block);
    }
}

// ── Quiz-reference block ─────────────────────────────────────────────────────

function quizRefSelectedHtml(exam, fallbackTitle) {
    if (!exam) {
        return fallbackTitle
            ? `<div class="lesson-quizref-chip"><span class="lesson-quizref-chip-title">${escapeHtml(fallbackTitle)}</span></div>`
            : `<p class="lesson-quizref-empty">لم يتم اختيار امتحان بعد.</p>`;
    }
    return `
    <div class="lesson-quizref-chip">
      <span class="lesson-quizref-chip-title">${escapeHtml(exam.title)}</span>
      ${typeof exam.questionCount === "number" ? `<span class="lesson-quizref-chip-count">${exam.questionCount} سؤال</span>` : ""}
    </div>`;
}

/** One picker result row: title + badge on the first line, small details underneath, optional info button. */
function pickerResultHtml({ onclick, title, badge = "", details = [], role = "", infoOnclick = "" }) {
    const sub = details.filter(Boolean).join(" · ");
    const selectBtn = `<button type="button" class="lesson-quizref-result"${role ? ` role="${role}"` : ""} onclick="${onclick}">` +
        `<span class="lesson-quizref-result-main"><span class="lesson-quizref-result-title">${escapeHtml(title)}</span>` +
        (sub ? `<span class="lesson-quizref-result-sub">${escapeHtml(sub)}</span>` : "") +
        `</span>` +
        (badge ? `<span class="lesson-quizref-result-count">${escapeHtml(badge)}</span>` : "") +
        `</button>`;
    if (!infoOnclick) return selectBtn;
    return `<div class="lesson-quizref-result-row">${selectBtn}` +
        `<button type="button" class="lesson-quizref-info-btn" title="عرض التفاصيل الكاملة" aria-label="عرض تفاصيل ${escapeHtml(title)}" onclick="${infoOnclick}">ℹ</button>` +
        `</div>`;
}

function formatRefDate(value) {
    if (!value) return "";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    try {
        return new Intl.DateTimeFormat("ar-EG", { year: "numeric", month: "short", day: "numeric" }).format(d);
    } catch (_) {
        return d.toISOString().slice(0, 10);
    }
}

function resolveCourseAndFolder(courseId, folderId) {
    const courses = Array.isArray(embedRows?.courses) ? embedRows.courses : [];
    const folders = Array.isArray(embedRows?.folders) ? embedRows.folders : [];
    const course = courseId ? courses.find((c) => String(c.id) === String(courseId)) : null;
    let folderPath = "";
    if (folderId && folders.length) {
        const byId = new Map(folders.map((f) => [String(f.id), f]));
        const segments = [];
        const seen = new Set();
        let cur = byId.get(String(folderId));
        while (cur && !seen.has(String(cur.id))) {
            seen.add(String(cur.id));
            if (cur.name) segments.unshift(cur.name);
            cur = cur.parent_folder_id ? byId.get(String(cur.parent_folder_id)) : null;
        }
        folderPath = segments.join(" / ");
    }
    return { course: course?.name || "", folder: folderPath };
}

function resolveQuizLocation(q) {
    const path = q?.category ? quizCategoryPaths[q.category] : null;
    if (Array.isArray(path) && path.length > 0) {
        return {
            course: path[0] || "",
            folder: path.slice(1).join(" / "),
        };
    }
    return resolveCourseAndFolder(q?.courseId, q?.folderId);
}

/**
 * Extracts a quiz/lesson identifier if the user pasted a URL or path.
 * Otherwise returns the trimmed raw text for normal title/ID matching.
 */
function extractRefIdentifier(raw, kind) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return { raw: "", id: "" };
    const pathRe = kind === "quiz"
        ? /\/quiz\/([^/?#]+)/i
        : /\/lesson\/([^/?#]+)/i;
    const directMatch = trimmed.match(pathRe);
    if (directMatch) {
        try {
            return { raw: trimmed, id: decodeURIComponent(directMatch[1]).trim() };
        } catch (_) {
            return { raw: trimmed, id: directMatch[1].trim() };
        }
    }
    try {
        const url = new URL(trimmed, window.location.origin);
        const paramKey = kind === "quiz" ? ["id", "quiz", "quizId"] : ["id", "lesson", "lessonId", "slug"];
        for (const k of paramKey) {
            const val = url.searchParams.get(k);
            if (val) return { raw: trimmed, id: val.trim() };
        }
    } catch (_) { /* not a URL */ }
    return { raw: trimmed, id: "" };
}

function shortText(text, max = 90) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function quizRefBlockInnerHtml(sectionId, block) {
    const sid = escapeHtml(sectionId);
    const bid = escapeHtml(block._localId);
    const matched = block.quizId ? quizExamList.find((q) => q.id === block.quizId) : null;
    return `
    <div class="lesson-quizref-editor">
      <div class="form-group">
        <label>ابحث عن امتحان بالعنوان أو الصق الرابط أو المعرّف (ID)</label>
        <input type="text" class="form-input lesson-quizref-search" placeholder="عنوان الامتحان أو الرابط أو ID…"
          data-section-id="${sid}" data-local-id="${bid}" oninput="handleQuizRefSearch(this)" onkeydown="handleQuizRefKeydown(event, this)">
        <div class="lesson-quizref-results" id="quizref-results-${bid}"></div>
      </div>
      <div class="lesson-quizref-selected" id="quizref-selected-${bid}">
        ${matched ? quizRefSelectedHtml(matched) : block.quizId ? quizRefSelectedHtml(null, block.title || block.quizId) : quizRefSelectedHtml(null)}
      </div>
    </div>`;
}

function matchQuizRefResults(rawInput) {
    const { raw, id } = extractRefIdentifier(rawInput, "quiz");
    if (!raw) return [];
    const term = raw.toLowerCase();
    const idTerm = (id || raw).toLowerCase();

    const exact = [];
    const partial = [];
    for (const q of quizExamList) {
        const qId = String(q.id || "").toLowerCase();
        const qDbId = String(q.dbId || "").toLowerCase();
        const qTitle = String(q.title || "").toLowerCase();
        if (qId === idTerm || (qDbId && qDbId === idTerm)) {
            exact.push(q);
        } else if (
            qTitle.includes(term) ||
            (idTerm.length >= 3 && (qId.includes(idTerm) || qDbId.includes(idTerm)))
        ) {
            partial.push(q);
        }
    }
    return [...exact, ...partial].slice(0, 8);
}

window.handleQuizRefSearch = function (input) {
    const raw = input.value.trim();
    const resultsEl = document.getElementById(`quizref-results-${input.dataset.localId}`);
    if (!resultsEl) return;
    if (!raw) { resultsEl.innerHTML = ""; return; }
    const matches = matchQuizRefResults(raw);
    if (matches.length === 0) {
        resultsEl.innerHTML = `<p class="lesson-quizref-no-results">لا توجد نتائج.</p>`;
        return;
    }
    resultsEl.innerHTML = matches
        .map((q) => {
            const loc = resolveQuizLocation(q);
            const dateStr = formatRefDate(q.createdAt);
            return pickerResultHtml({
                onclick: `selectQuizRef('${escapeHtml(input.dataset.sectionId)}', '${escapeHtml(input.dataset.localId)}', '${escapeHtml(q.id)}')`,
                infoOnclick: `showQuizRefInfo('${escapeHtml(q.id)}')`,
                title: q.title,
                badge: typeof q.questionCount === "number" ? `${q.questionCount} سؤال` : "",
                details: [
                    loc.course ? `المادة: ${loc.course}` : "",
                    loc.folder ? `المجلد: ${loc.folder}` : "",
                    dateStr ? `التاريخ: ${dateStr}` : "",
                    q.author ? `الناشر: ${q.author}` : "",
                    q.passwordProtected ? "محمي بكلمة مرور" : "",
                    shortText(q.description),
                ],
            });
        })
        .join("");
};

window.handleQuizRefKeydown = function (event, input) {
    if (event.key !== "Enter") return;
    const matches = matchQuizRefResults(input.value);
    if (!matches.length) return;
    const { id } = extractRefIdentifier(input.value, "quiz");
    const target = (id || "").toLowerCase();
    const exact = target
        ? matches.find((q) => String(q.id || "").toLowerCase() === target || String(q.dbId || "").toLowerCase() === target)
        : null;
    const chosen = exact || (matches.length === 1 ? matches[0] : null);
    if (!chosen) return;
    event.preventDefault();
    window.selectQuizRef(input.dataset.sectionId, input.dataset.localId, chosen.id);
};

window.showQuizRefInfo = function (metaId) {
    const q = quizExamList.find((item) => String(item.id) === String(metaId));
    if (!q) return;
    const loc = resolveQuizLocation(q);
    const lines = [
        `العنوان: ${q.title || "—"}`,
        `المعرّف (ID): ${q.id || "—"}`,
        loc.course ? `المادة: ${loc.course}` : "",
        loc.folder ? `المجلد: ${loc.folder}` : "",
        typeof q.questionCount === "number" ? `عدد الأسئلة: ${q.questionCount}` : "",
        q.author ? `الناشر: ${q.author}` : "",
        q.createdAt ? `التاريخ: ${formatRefDate(q.createdAt)}` : "",
        q.passwordProtected ? "الحالة: محمي بكلمة مرور" : "الحالة: عام",
        q.description ? `\nالوصف:\n${q.description}` : "",
    ].filter(Boolean);
    _alert(lines.join("\n"));
};

// ⚠️ Stores examList[].id (the 8-char meta id), NEVER dbId — lesson-view.js's
// fetchQuizRefs() and _urls.js's quizUrl() both route on the meta id.
window.selectQuizRef = function (sectionId, localId, metaId) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    const exam = quizExamList.find((q) => q.id === metaId);
    pushHistorySnapshot();
    block.quizId = metaId;
    block.title = exam?.title || "";
    document.getElementById(`quizref-selected-${localId}`).innerHTML = quizRefSelectedHtml(exam);
    document.getElementById(`quizref-results-${localId}`).innerHTML = "";
    const search = document.querySelector(`.lesson-quizref-search[data-local-id="${localId}"]`);
    if (search) search.value = "";
    autosave();
};

// ── Lesson-reference block ─────────────────────────────────────────────────

function lessonReferenceOptions(currentLessonId) {
    const localRows = _readUserItems().filter((row) => row?.meta?.type === LESSON_TYPE && (row.id || row.meta?.id) !== currentLessonId);
    const local = localRows.map((row) => ({
        id: row.id || row.meta?.id,
        title: row.meta?.title || "درس بدون عنوان",
        source: "local",
        lesson: row,
        localRow: row,
    }));
    const published = [...referenceLessons, ...sharedLessons]
        .filter((row) => String(row.id) !== String(currentLessonId))
        .map((row) => ({ id: row.id, title: row.title || "درس بدون عنوان", slug: row.slug || null, source: "platform", lesson: row }));
    const seen = new Set();
    return [...published, ...local].filter((entry) => {
        const key = `${entry.source}:${entry.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function lessonRefSelectedHtml(entry, fallbackTitle, sectionId = "", localId = "") {
    if (!entry) {
        return fallbackTitle
            ? `<div class="lesson-lessonref-chip">` +
            `<div class="lesson-lessonref-chip-main"><span class="lesson-lessonref-chip-title">${escapeHtml(fallbackTitle)}</span><span class="lesson-lessonref-chip-status">مرجع غير متاح</span></div>` +
            `<div class="lesson-lessonref-chip-actions" role="group" aria-label="إجراءات مرجع الدرس">` +
            `<button type="button" class="lesson-lessonref-chip-btn" onclick="focusLessonRefSearch('${escapeHtml(localId)}')" aria-label="استبدال مرجع الدرس" title="استبدال">استبدال</button>` +
            `<button type="button" class="lesson-lessonref-chip-btn is-danger" onclick="removeLessonReference('${escapeHtml(sectionId)}','${escapeHtml(localId)}')" aria-label="إزالة مرجع الدرس" title="إزالة">إزالة</button>` +
            `</div></div>`
            : `<p class="lesson-quizref-empty">لم يتم اختيار درس بعد.</p>`;
    }
    return `<div class="lesson-lessonref-chip">` +
        `<div class="lesson-lessonref-chip-main"><span class="lesson-lessonref-chip-title">${escapeHtml(entry.title)}</span><span class="lesson-lessonref-chip-status">${entry.source === "platform" ? "منشور" : "محلي"}</span></div>` +
        `<div class="lesson-lessonref-chip-actions" role="group" aria-label="إجراءات مرجع الدرس">` +
        `<button type="button" class="lesson-lessonref-chip-btn" onclick="focusLessonRefSearch('${escapeHtml(localId)}')" aria-label="استبدال مرجع الدرس" title="استبدال">استبدال</button>` +
        `<button type="button" class="lesson-lessonref-chip-btn is-danger" onclick="removeLessonReference('${escapeHtml(sectionId)}','${escapeHtml(localId)}')" aria-label="إزالة مرجع الدرس" title="إزالة">إزالة</button>` +
        `</div></div>`;
}

function lessonRefBlockInnerHtml(sectionId, block) {
    const sid = escapeHtml(sectionId);
    const bid = escapeHtml(block._localId);
    const options = lessonReferenceOptions(publishedLessonId || editingLessonId || currentDraftId);
    const matched = block.lessonId ? options.find((item) => String(item.id) === String(block.lessonId)) : null;
    return `
    <div class="lesson-lessonref-editor">
      <div class="form-group">
        <label for="lessonref-search-${bid}">ابحث عن درس بالعنوان أو الصق الرابط أو المعرّف (ID)</label>
        <input id="lessonref-search-${bid}" type="search" class="form-input lesson-lessonref-search" placeholder="عنوان الدرس أو الرابط أو ID…"
          data-section-id="${sid}" data-local-id="${bid}" oninput="handleLessonRefSearch(this)" onkeydown="handleLessonRefKeydown(event, this)" autocomplete="off">
        <div class="lesson-lessonref-results" id="lessonref-results-${bid}" role="listbox" aria-label="نتائج الدروس"></div>
      </div>
      <div class="lesson-lessonref-selected" id="lessonref-selected-${bid}">
        ${matched ? lessonRefSelectedHtml(matched, "", sectionId, block._localId) : block.lessonId ? lessonRefSelectedHtml(null, block.title || block.lessonId, sectionId, block._localId) : lessonRefSelectedHtml(null)}
      </div>
    </div>`;
}

function matchLessonRefResults(rawInput) {
    const { raw, id } = extractRefIdentifier(rawInput, "lesson");
    if (!raw) return [];
    const term = raw.toLowerCase();
    const idTerm = (id || raw).toLowerCase();
    const options = lessonReferenceOptions(publishedLessonId || editingLessonId || currentDraftId);

    const exact = [];
    const partial = [];
    for (const item of options) {
        const iId = String(item.id || "").toLowerCase();
        const iSlug = String(item.slug || "").toLowerCase();
        const iTitle = String(item.title || "").toLowerCase();
        if (iId === idTerm || (iSlug && iSlug === idTerm)) {
            exact.push(item);
        } else if (
            iTitle.includes(term) ||
            (idTerm.length >= 3 && (iId.includes(idTerm) || iSlug.includes(idTerm)))
        ) {
            partial.push(item);
        }
    }
    return [...exact, ...partial].slice(0, 10);
}

window.handleLessonRefSearch = function (input) {
    const raw = input.value.trim();
    const resultsEl = document.getElementById(`lessonref-results-${input.dataset.localId}`);
    if (!resultsEl) return;
    if (!raw) { resultsEl.innerHTML = ""; return; }
    const matches = matchLessonRefResults(raw);
    if (!matches.length) {
        resultsEl.innerHTML = `<p class="lesson-quizref-no-results">لا توجد نتائج.</p>`;
        return;
    }
    resultsEl.innerHTML = matches.map((item) => {
        const row = item.lesson || {};
        const sections = Number(row.section_count ?? row.stats?.sectionCount ?? row.lesson?.sections?.length ?? 0);
        const loc = resolveCourseAndFolder(row.course_id || row.courseId, row.folder_id || row.folderId);
        const dateStr = formatRefDate(row.updated_at || row.created_at || row.meta?.updatedAt || row.meta?.createdAt);
        const author = row.author || row.publisher || row.meta?.author || "";
        return pickerResultHtml({
            role: "option",
            onclick: `selectLessonReference('${escapeHtml(input.dataset.sectionId)}','${escapeHtml(input.dataset.localId)}','${escapeHtml(item.id)}','${escapeHtml(item.source)}')`,
            infoOnclick: `showLessonRefInfo('${escapeHtml(item.id)}','${escapeHtml(item.source)}')`,
            title: item.title,
            badge: item.source === "platform" ? "منشور" : "محلي",
            details: [
                loc.course ? `المادة: ${loc.course}` : "",
                loc.folder ? `المجلد: ${loc.folder}` : "",
                sections ? `${sections} ${sections === 1 ? "قسم" : "أقسام"}` : "",
                dateStr ? `التاريخ: ${dateStr}` : "",
                author ? `الناشر: ${author}` : "",
                (row.password_protected || row.passwordProtected) ? "محمي بكلمة مرور" : "",
                shortText(row.description || row.meta?.description),
            ],
        });
    }).join("");
};

window.handleLessonRefKeydown = function (event, input) {
    if (event.key !== "Enter") return;
    const matches = matchLessonRefResults(input.value);
    if (!matches.length) return;
    const { id } = extractRefIdentifier(input.value, "lesson");
    const target = (id || "").toLowerCase();
    const exact = target
        ? matches.find((item) => String(item.id || "").toLowerCase() === target || String(item.slug || "").toLowerCase() === target)
        : null;
    const chosen = exact || (matches.length === 1 ? matches[0] : null);
    if (!chosen) return;
    event.preventDefault();
    window.selectLessonReference(input.dataset.sectionId, input.dataset.localId, chosen.id, chosen.source);
};

window.showLessonRefInfo = function (lessonId, source) {
    const options = lessonReferenceOptions(publishedLessonId || editingLessonId || currentDraftId);
    const item = options.find((entry) => String(entry.id) === String(lessonId) && entry.source === source)
        || options.find((entry) => String(entry.id) === String(lessonId));
    if (!item) return;
    const row = item.lesson || {};
    const sections = Number(row.section_count ?? row.stats?.sectionCount ?? row.lesson?.sections?.length ?? 0);
    const loc = resolveCourseAndFolder(row.course_id || row.courseId, row.folder_id || row.folderId);
    const dateCreated = formatRefDate(row.created_at || row.meta?.createdAt);
    const dateUpdated = formatRefDate(row.updated_at || row.meta?.updatedAt);
    const author = row.author || row.publisher || row.meta?.author || "";
    const description = row.description || row.meta?.description || "";
    const lines = [
        `العنوان: ${item.title || "—"}`,
        `المعرّف (ID): ${item.id || "—"}`,
        item.slug ? `الرابط المختصر: ${item.slug}` : "",
        `المصدر: ${item.source === "platform" ? "منشور" : "محلي"}`,
        loc.course ? `المادة: ${loc.course}` : "",
        loc.folder ? `المجلد: ${loc.folder}` : "",
        sections ? `عدد الأقسام: ${sections}` : "",
        author ? `الناشر: ${author}` : "",
        dateCreated ? `تاريخ الإنشاء: ${dateCreated}` : "",
        dateUpdated && dateUpdated !== dateCreated ? `آخر تحديث: ${dateUpdated}` : "",
        (row.password_protected || row.passwordProtected) ? "الحالة: محمي بكلمة مرور" : "الحالة: عام",
        description ? `\nالوصف:\n${description}` : "",
    ].filter(Boolean);
    _alert(lines.join("\n"));
};

window.focusLessonRefSearch = function (localId) {
    const input = document.querySelector(`.lesson-lessonref-search[data-local-id="${CSS.escape(String(localId))}"]`);
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
};

window.removeLessonReference = function (sectionId, localId) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    pushHistorySnapshot();
    delete block.lessonId;
    delete block.title;
    delete block.slug;
    const selected = document.getElementById(`lessonref-selected-${localId}`);
    if (selected) selected.innerHTML = lessonRefSelectedHtml(null);
    const results = document.getElementById(`lessonref-results-${localId}`);
    if (results) results.innerHTML = "";
    const input = document.querySelector(`.lesson-lessonref-search[data-local-id="${CSS.escape(String(localId))}"]`);
    if (input) input.value = "";
    autosave();
};

window.selectLessonReference = function (sectionId, localId, lessonId, source) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    const currentId = String(publishedLessonId || editingLessonId || currentDraftId || "");
    if (String(lessonId) === currentId) {
        showNotification("غير مسموح", "لا يمكن للدرس أن يربط نفسه.", "warning");
        return;
    }
    const entry = lessonReferenceOptions(currentId).find((item) => String(item.id) === String(lessonId) && item.source === source) || lessonReferenceOptions(currentId).find((item) => String(item.id) === String(lessonId));
    if (!entry) {
        showNotification("مرجع غير متاح", "تعذّر العثور على الدرس المختار.", "error");
        return;
    }
    pushHistorySnapshot();
    block.lessonId = String(entry.id);
    block.title = entry.title;
    if (entry.slug) block.slug = entry.slug;
    else delete block.slug;
    document.getElementById(`lessonref-selected-${localId}`).innerHTML = lessonRefSelectedHtml(entry, "", sectionId, localId);
    document.getElementById(`lessonref-results-${localId}`).innerHTML = "";
    const search = document.querySelector(`.lesson-lessonref-search[data-local-id="${localId}"]`);
    if (search) search.value = "";
    autosave();
};

// ── Notebook / folder / course reference blocks ───────────────────────────
// Same picker UX as the lesson-reference block above (search → pick → chip),
// parameterized by block type. Only published items are offered: these ids
// must be UUIDs to publish, and nothing runs inline — cards just link out.

const EMBED_PICKERS = {
    "notebook-reference": { field: "notebookId", noun: "دفتر", placeholder: "اكتب جزءاً من عنوان الدفتر…", empty: "لم يتم اختيار دفتر بعد.", resultsLabel: "نتائج الدفاتر" },
    "folder-reference": { field: "folderId", noun: "مجلد", placeholder: "اكتب جزءاً من اسم المجلد…", empty: "لم يتم اختيار مجلد بعد.", resultsLabel: "نتائج المجلدات" },
    "course-reference": { field: "courseId", noun: "مادة", placeholder: "اكتب جزءاً من اسم المادة…", empty: "لم يتم اختيار مادة بعد.", resultsLabel: "نتائج المواد" },
};

/** Public rows offered by the notebook/folder/course pickers. */
let embedRows = { notebooks: [], courses: [], folders: [] };

async function loadEmbedReferenceRows() {
    try {
        const client = await ensureSharedSupabaseClient();
        if (!client) return;
        const [nb, courses, folders] = await Promise.all([
            client.from("notebook_public").select("id, slug, title, description, runtime, course_id, folder_id, cell_count, updated_at").order("updated_at", { ascending: false }).limit(500),
            client.from("courses").select("id, name, icon, updated_at").limit(500),
            client.from("folders").select("id, course_id, parent_folder_id, name, icon, updated_at").limit(2000),
        ]);
        embedRows = {
            notebooks: Array.isArray(nb.data) ? nb.data : [],
            courses: Array.isArray(courses.data) ? courses.data : [],
            folders: Array.isArray(folders.data) ? folders.data : [],
        };
        // Blocks already in the editor were rendered before these rows arrived.
        const hasEmbeds = lessonData?.sections?.some((s) => s.blocks.some((b) => EMBED_PICKERS[b.type]));
        if (hasEmbeds && typeof renderSections === "function") renderSections();
    } catch (err) {
        console.warn("[create-lesson] failed to load notebooks/courses/folders for the reference pickers:", err?.message || err);
    }
}

function embedOptions(type) {
    if (type === "notebook-reference") {
        return embedRows.notebooks.map((row) => ({
            id: String(row.id),
            title: row.title || "دفتر بدون عنوان",
            row,
            details: [Number(row.cell_count) ? `${Number(row.cell_count)} خلية` : "", row.runtime || "", shortText(row.description)],
        }));
    }
    if (type === "course-reference") {
        return embedRows.courses.map((row) => ({ id: String(row.id), title: row.name || "مادة بدون اسم", row, details: [] }));
    }
    const coursesById = new Map(embedRows.courses.map((c) => [String(c.id), c]));
    const foldersById = new Map(embedRows.folders.map((f) => [String(f.id), f]));
    return embedRows.folders
        .map((row) => {
            const entry = buildFolderEntry(row, foldersById, coursesById.get(String(row.course_id)));
            return entry ? { id: String(row.id), title: row.name || "مجلد بدون اسم", row: entry, details: [entry.pathLabel] } : null;
        })
        .filter(Boolean);
}

function embedRefSelectedHtml(type, entry, fallbackTitle, sectionId = "", localId = "") {
    const cfg = EMBED_PICKERS[type];
    const actions = (label) =>
        `<div class="lesson-lessonref-chip-actions" role="group" aria-label="إجراءات المرجع">` +
        `<button type="button" class="lesson-lessonref-chip-btn" onclick="focusEmbedRefSearch('${escapeHtml(localId)}')" aria-label="استبدال ${cfg.noun}" title="استبدال">استبدال</button>` +
        `<button type="button" class="lesson-lessonref-chip-btn is-danger" onclick="removeEmbedReference('${escapeHtml(sectionId)}','${escapeHtml(localId)}')" aria-label="إزالة ${cfg.noun}" title="إزالة">إزالة</button>` +
        `</div>`;
    if (!entry) {
        return fallbackTitle
            ? `<div class="lesson-lessonref-chip"><div class="lesson-lessonref-chip-main"><span class="lesson-lessonref-chip-title">${escapeHtml(fallbackTitle)}</span><span class="lesson-lessonref-chip-status">مرجع غير متاح</span></div>${actions()}</div>`
            : `<p class="lesson-quizref-empty">${cfg.empty}</p>`;
    }
    return `<div class="lesson-lessonref-chip"><div class="lesson-lessonref-chip-main"><span class="lesson-lessonref-chip-title">${escapeHtml(entry.title)}</span><span class="lesson-lessonref-chip-status">منشور</span></div>${actions()}</div>`;
}

function embedRefBlockInnerHtml(sectionId, block) {
    const cfg = EMBED_PICKERS[block.type];
    const sid = escapeHtml(sectionId);
    const bid = escapeHtml(block._localId);
    const currentId = block[cfg.field];
    const matched = currentId ? embedOptions(block.type).find((item) => item.id === String(currentId)) : null;
    return `
    <div class="lesson-lessonref-editor">
      <div class="form-group">
        <label for="embedref-search-${bid}">ابحث عن ${cfg.noun}</label>
        <input id="embedref-search-${bid}" type="search" class="form-input lesson-lessonref-search" placeholder="${cfg.placeholder}"
          data-section-id="${sid}" data-local-id="${bid}" oninput="handleEmbedRefSearch(this)" autocomplete="off">
        <div class="lesson-lessonref-results" id="embedref-results-${bid}" role="listbox" aria-label="${cfg.resultsLabel}"></div>
      </div>
      <div class="lesson-lessonref-selected" id="embedref-selected-${bid}">
        ${matched ? embedRefSelectedHtml(block.type, matched, "", sectionId, block._localId) : currentId ? embedRefSelectedHtml(block.type, null, block.title || currentId, sectionId, block._localId) : embedRefSelectedHtml(block.type, null)}
      </div>
    </div>`;
}

window.handleEmbedRefSearch = function (input) {
    const term = input.value.trim().toLowerCase();
    const resultsEl = document.getElementById(`embedref-results-${input.dataset.localId}`);
    if (!resultsEl) return;
    if (!term) { resultsEl.innerHTML = ""; return; }
    const block = findBlock(input.dataset.sectionId, input.dataset.localId);
    if (!block || !EMBED_PICKERS[block.type]) return;
    const matches = embedOptions(block.type).filter((item) => item.title.toLowerCase().includes(term)).slice(0, 10);
    if (!matches.length) {
        resultsEl.innerHTML = `<p class="lesson-quizref-no-results">لا توجد نتائج.</p>`;
        return;
    }
    resultsEl.innerHTML = matches.map((item) => pickerResultHtml({
        role: "option",
        onclick: `selectEmbedReference('${escapeHtml(input.dataset.sectionId)}','${escapeHtml(input.dataset.localId)}','${escapeHtml(item.id)}')`,
        title: item.title,
        badge: "منشور",
        details: item.details,
    })).join("");
};

window.focusEmbedRefSearch = function (localId) {
    const input = document.querySelector(`.lesson-lessonref-search[data-local-id="${CSS.escape(String(localId))}"]`);
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
};

window.removeEmbedReference = function (sectionId, localId) {
    const block = findBlock(sectionId, localId);
    const cfg = block && EMBED_PICKERS[block.type];
    if (!cfg) return;
    pushHistorySnapshot();
    delete block[cfg.field];
    delete block.title;
    const selected = document.getElementById(`embedref-selected-${localId}`);
    if (selected) selected.innerHTML = embedRefSelectedHtml(block.type, null);
    const results = document.getElementById(`embedref-results-${localId}`);
    if (results) results.innerHTML = "";
    const input = document.querySelector(`.lesson-lessonref-search[data-local-id="${CSS.escape(String(localId))}"]`);
    if (input) input.value = "";
    autosave();
};

window.selectEmbedReference = function (sectionId, localId, id) {
    const block = findBlock(sectionId, localId);
    const cfg = block && EMBED_PICKERS[block.type];
    if (!cfg) return;
    const entry = embedOptions(block.type).find((item) => item.id === String(id));
    if (!entry) {
        showNotification("مرجع غير متاح", `تعذّر العثور على ${cfg.noun} المختار.`, "error");
        return;
    }
    pushHistorySnapshot();
    block[cfg.field] = entry.id;
    block.title = entry.title;
    document.getElementById(`embedref-selected-${localId}`).innerHTML = embedRefSelectedHtml(block.type, entry, "", sectionId, localId);
    document.getElementById(`embedref-results-${localId}`).innerHTML = "";
    const search = document.querySelector(`.lesson-lessonref-search[data-local-id="${CSS.escape(String(localId))}"]`);
    if (search) search.value = "";
    autosave();
};

/** Lookups for the preview overlay, in the same shapes lesson-view.js builds. */
function buildEmbedPreviewLookups() {
    const coursesById = new Map(embedRows.courses.map((c) => [String(c.id), c]));
    const notebookLookup = new Map(embedRows.notebooks.map((row) => [String(row.id), row]));
    const courseLookup = new Map(embedRows.courses.map((row) => [String(row.id), { ...row, href: courseHref(row.name) }]));
    const foldersById = new Map(embedRows.folders.map((f) => [String(f.id), f]));
    const folderLookup = new Map();
    for (const row of embedRows.folders) {
        const entry = buildFolderEntry(row, foldersById, coursesById.get(String(row.course_id)));
        if (entry) folderLookup.set(String(row.id), entry);
    }
    return { notebookLookup, courseLookup, folderLookup };
}

// ── Embedded question block — MCQ or ESSAY ───────────────────────────────────
// Mirrors create-quiz's question editor: prompt / options / explanation are
// `.md-source` fields (so the global bar works on them), and a question can be
// converted between multiple-choice and essay in either direction.

// ── "Complete" (fill-in-the-blank): blanks are written inline as {{answer|alt}} ──
function lessonCompletePreviewInner(block) {
    const p = parseComplete(block.prompt || "");
    const errors = p.errors.map((e) => `<div class="complete-preview-error">${escapeHtml(e.message)}</div>`).join("");
    const chips = p.blanks
        .map((b, i) => `<span class="complete-preview-chip" dir="auto"><b>${i + 1}</b> ${b.answers.map(escapeHtml).join(" | ") || "—"}</span>`)
        .join("");
    return errors + (chips || (errors ? "" : `<span class="complete-preview-empty">لا توجد فراغات بعد — اكتب الإجابة داخل {{ }} في نص السؤال.</span>`));
}

function lessonCompletePanelHtml(sectionId, block) {
    const sid = escapeHtml(sectionId);
    const bid = escapeHtml(block._localId);
    return `
      <div class="complete-editor">
        <div class="complete-editor-hint">اكتب كل إجابة داخل <code>{{ }}</code> في نص السؤال، وافصل البدائل بـ <code>|</code> مثل: <code>عاصمة مصر {{القاهرة|Cairo}}</code></div>
        <button type="button" class="btn btn-secondary btn-sm" onclick="makeLessonCompleteBlank('${bid}')">تحويل النص المحدد إلى فراغ</button>
        <label class="complete-strict">
          <input type="checkbox" ${block.strictMatch === true ? "checked" : ""} onchange="setLessonCompleteStrict('${sid}', '${bid}', this.checked)">
          مطابقة صارمة (حالة الأحرف والتشكيل والهمزات تُحسب)
        </label>
        <div class="complete-preview" id="lesson-complete-preview-${bid}">${lessonCompletePreviewInner(block)}</div>
      </div>`;
}

function refreshLessonCompletePreview(block) {
    if (block.questionKind !== "complete") return;
    const el = document.getElementById(`lesson-complete-preview-${block._localId}`);
    if (el) el.innerHTML = lessonCompletePreviewInner(block);
}

window.makeLessonCompleteBlank = function (localId) {
    const ta = document.getElementById(`q-prompt-${localId}`);
    if (!ta || typeof ta.selectionStart !== "number" || ta.selectionStart === ta.selectionEnd) {
        showNotification("حدّد نصاً", "حدّد الكلمة التي تريد تحويلها إلى فراغ داخل نص السؤال أولاً", "info");
        return;
    }
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    ta.value = `${ta.value.slice(0, s)}{{${ta.value.slice(s, e).trim()}}}${ta.value.slice(e)}`;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
};

window.setLessonCompleteStrict = function (sectionId, localId, checked) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    pushHistorySnapshot();
    if (checked) block.strictMatch = true;
    else delete block.strictMatch;
    autosave();
};

window.setLessonEssayAiGrading = function (sectionId, localId, checked) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    pushHistorySnapshot();
    if (checked) block.aiGrading = true;
    else delete block.aiGrading;
    autosave();
};

function questionBlockInnerHtml(sectionId, block) {
    const sid = escapeHtml(sectionId);
    const bid = escapeHtml(block._localId);
    const isEssay = block.questionKind === "essay";
    const isComplete = block.questionKind === "complete";

    const optionsHtml = isComplete
        ? lessonCompletePanelHtml(sectionId, block)
        : isEssay
            ? `
      <div class="essay-answer-container">
        <div class="essay-answer-label">
          <span class="essay-badge">سؤال مقالي</span>
          الإجابة النموذجية
          ${block.modelAnswer?.trim() ? "" : `<span class="essay-answer-missing">(مطلوبة)</span>`}
        </div>
        ${mdEditorHtml(`q-model-${block._localId}`, block.modelAnswer || "", "اكتب الإجابة النموذجية هنا...", 4)}
        <label class="essay-ai-toggle">
          <input type="checkbox" ${block.aiGrading === true ? "checked" : ""} onchange="setLessonEssayAiGrading('${sid}', '${bid}', this.checked)">
          تصحيح بالذكاء الاصطناعي (الباشــمبصمج)
        </label>
      </div>`
            : block.options
                .map(
                    (opt, i) => `
      <div class="lesson-question-option-row">
        <input type="${block.multiSelect ? "checkbox" : "radio"}" name="correct-${bid}" ${(block.correctIndexes || [block.correctIndex]).includes(i) ? "checked" : ""}
          title="تحديد كإجابة صحيحة" aria-label="تحديد الخيار ${i + 1} كإجابة صحيحة"
          onchange="setQuestionCorrectIndex('${sid}', '${bid}', ${i})">
        <div class="option-md-wrap" style="flex:1;min-width:0;">
          ${mdEditorHtml(`q-opt-${block._localId}-${i}`, opt, `خيار ${i + 1}`, 1)}
        </div>
        <button type="button" class="lesson-icon-btn lesson-icon-btn-danger" title="حذف الخيار" ${block.options.length <= 2 ? "disabled" : ""}
          onclick="removeQuestionOption('${sid}', '${bid}', ${i})">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>`,
                )
                .join("");

    const otherSections = lessonData.sections.filter((s) => s.id !== sectionId);
    const ruleHtml = isEssay
        ? "" // an essay has no reliable right/wrong signal — see _validateLesson.js
        : `
    <div class="lesson-adaptive-rule">
      <label>إذا أجاب خطأ → اكشف قسم:</label>
      <select class="form-input lesson-rule-select" data-section-id="${sid}" data-local-id="${bid}"
        onchange="setQuestionRevealRule('${sid}', '${bid}', 'onWrong', this.value)">
        ${ruleOptionsHtml(otherSections, block.onWrong?.revealSection)}
      </select>
    </div>`;

    return `
    <div class="form-group">
      <label>نصّ السؤال *</label>
      ${mdEditorHtml(`q-prompt-${block._localId}`, block.prompt, "أدخل سؤالك هنا...", 1)}
    </div>
    <div class="lesson-question-options">
      <label>${isComplete ? "الفراغات" : isEssay ? "الإجابة المرجعية" : block.multiSelect ? "الإختيارات (حدد كل الإجابات الصحيحة)" : "الإختيارات (اختر الإجابة الصحيحة)"}</label>
      ${optionsHtml}
      <div class="lesson-question-type-actions">
        ${isComplete
            ? `<button type="button" class="btn btn-secondary btn-sm" onclick="convertQuestionKind('${sid}', '${bid}', 'mcq')">تحويل إلى اختيار متعدد</button>
               <button type="button" class="btn btn-secondary btn-sm" onclick="convertQuestionKind('${sid}', '${bid}', 'essay')">تحويل إلى سؤال مقالي</button>`
            : isEssay
                ? `<button type="button" class="btn btn-secondary btn-sm" onclick="convertQuestionKind('${sid}', '${bid}', 'mcq')">تحويل إلى اختيار متعدد</button>
               <button type="button" class="btn btn-secondary btn-sm" onclick="convertQuestionKind('${sid}', '${bid}', 'complete')">تحويل إلى سؤال إكمال</button>`
                : `<button type="button" class="btn btn-secondary btn-sm" ${block.options.length >= 8 ? "disabled" : ""} onclick="addQuestionOption('${sid}', '${bid}')">+ خيار</button>
                   <button type="button" class="btn btn-secondary btn-sm" onclick="toggleQuestionMultiSelect('${sid}', '${bid}')">${block.multiSelect ? "إجابة واحدة" : "إجابات متعددة"}</button>
                   <button type="button" class="btn btn-secondary btn-sm" onclick="convertQuestionKind('${sid}', '${bid}', 'essay')">تحويل إلى سؤال مقالي</button>
                   <button type="button" class="btn btn-secondary btn-sm" onclick="convertQuestionKind('${sid}', '${bid}', 'complete')">تحويل إلى سؤال إكمال</button>`
        }
      </div>
    </div>
    <div class="form-group">
      <label>الشرح (اختياري)</label>
      ${mdEditorHtml(`q-expl-${block._localId}`, block.explanation || "", "يظهر بعد الإجابة", 1)}
    </div>
    ${ruleHtml}`;
}

function ruleOptionsHtml(otherSections, selectedId) {
    return (
        `<option value="">— بدون —</option>` +
        otherSections
            .map((s) => {
                const label = s.title || `قسم ${lessonData.sections.indexOf(s) + 1}`;
                return `<option value="${escapeHtml(s.id)}" ${s.id === selectedId ? "selected" : ""}>${escapeHtml(label)}</option>`;
            })
            .join("")
    );
}

/** Section titles/order changed — refresh every question's reveal-rule dropdown in place. */
function refreshAllRuleDropdowns() {
    document.querySelectorAll(".lesson-rule-select").forEach((sel) => {
        const block = findBlock(sel.dataset.sectionId, sel.dataset.localId);
        if (!block) return;
        const others = lessonData.sections.filter((s) => s.id !== sel.dataset.sectionId);
        sel.innerHTML = ruleOptionsHtml(others, block.onWrong?.revealSection);
    });
}

function wireQuestionBlock(sectionId, block) {
    setupMdField(`q-prompt-${block._localId}`, (v) => { block.prompt = v; autosave(); refreshLessonCompletePreview(block); });
    setupMdField(`q-expl-${block._localId}`, (v) => { block.explanation = v; autosave(); });
    if (block.questionKind === "essay") {
        setupMdField(`q-model-${block._localId}`, (v) => { block.modelAnswer = v; autosave(); }, { minPx: 80 });
    } else if (block.questionKind !== "complete") {
        block.options.forEach((_, i) => {
            setupMdField(`q-opt-${block._localId}-${i}`, (v) => { block.options[i] = v; autosave(); }, { minPx: 36, maxPx: 160 });
        });
    }
}

window.addQuestionOption = function (sectionId, localId) {
    const block = findBlock(sectionId, localId);
    if (!block || block.questionKind === "essay" || block.questionKind === "complete" || block.options.length >= 8) return;
    pushHistorySnapshot();
    block.options.push("");
    renderSections();
    autosave();
};

window.removeQuestionOption = function (sectionId, localId, index) {
    const block = findBlock(sectionId, localId);
    if (!block || block.questionKind === "essay" || block.questionKind === "complete" || block.options.length <= 2) return;
    pushHistorySnapshot();
    block.options.splice(index, 1);
    block.correctIndexes = (block.correctIndexes || [block.correctIndex]).filter((i) => i !== index).map((i) => i > index ? i - 1 : i);
    if (!block.correctIndexes.length) block.correctIndexes = [0];
    block.correctIndex = block.correctIndexes[0];
    renderSections();
    autosave();
};

window.setQuestionCorrectIndex = function (sectionId, localId, index) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    pushHistorySnapshot();
    if (block.multiSelect) {
        const selected = new Set(block.correctIndexes || [block.correctIndex]);
        if (selected.has(index) && selected.size > 1) selected.delete(index);
        else selected.add(index);
        block.correctIndexes = [...selected].sort((a, b) => a - b);
    } else {
        block.correctIndex = index;
        block.correctIndexes = [index];
    }
    autosave();
};

window.choosePublishedLessonToEdit = async function (id) {
    if (!(await openPublishedLessonById(id))) {
        showNotification("خطأ", "تعذّر فتح الدرس المنشور.", "error");
        renderEntryItemsGrid();
    }
};

async function loadSharedLessons() {
    const client = await ensureSharedSupabaseClient();
    if (!client) return;
    const { data, error } = await client
        .from("lesson_public")
        .select("id, slug, title, description, source, course_id, folder_id, created_at, updated_at, password_protected")
        .order("updated_at", { ascending: false });
    if (error) {
        console.warn("[create-lesson] failed to load published lesson metadata:", error.message);
        return;
    }
    sharedLessons = Array.isArray(data) ? data : [];
}

/**
 * Public metadata of every published lesson, for the lesson-reference
 * picker. The old code only loaded this for admins (`if (isAdmin) await
 * loadSharedLessons()`), so anyone else searching for a lesson to embed saw
 * "no results" forever. lesson_public is readable by everyone and carries no
 * password material, so no sign-in is needed.
 */
async function loadReferenceLessons() {
    try {
        const client = await ensureSharedSupabaseClient();
        if (!client) return;
        const { data, error } = await client
            .from("lesson_public")
            .select("id, slug, title, description, section_count, course_id, folder_id, created_at, updated_at, password_protected")
            .order("updated_at", { ascending: false });
        if (error) throw error;
        referenceLessons = Array.isArray(data) ? data : [];
    } catch (err) {
        console.warn("[create-lesson] failed to load published lessons for the reference picker:", err?.message || err);
    }
}

async function openPublishedLessonById(id) {
    if (!isAdmin || !getToken()) return false;
    let row;
    try {
        const response = await fetch("/api/admin", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
            body: JSON.stringify({ action: "get-lesson", id }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.lesson) return false;
        row = result.lesson;
    } catch (error) {
        console.warn("[create-lesson] failed to load published lesson:", error);
        return false;
    }

    const normalized = normalizeLessonContent(row.content);
    const prefs = row.reader_prefs_default || {};
    lessonData = {
        title: row.title || "",
        description: row.description || "",
        source: stripLegacySource(row.source || ""),
        fontId: normalizeFontId(prefs.fontId),
        passwordHash: null,
        passwordProtected: Boolean(row.password_protected ?? row.passwordProtected),
        sections: normalized.sections.length ? normalized.sections.map((section) => ({
            id: section.id,
            title: section.title,
            defaultHidden: section.defaultHidden,
            blocks: section.blocks.map(hydrateBlock),
        })) : [{ id: newLocalId("s"), title: "", defaultHidden: false, blocks: [] }],
    };
    publishedLessonId = row.id;
    lessonPasswordDraft = "";
    editingLessonId = null;
    currentDraftId = null;
    resetHistory();
    renderLessonForm();
    showLessonForm();
    return true;
}

window.toggleQuestionMultiSelect = function (sectionId, localId) {
    const block = findBlock(sectionId, localId);
    if (!block || block.questionKind === "essay" || block.questionKind === "complete") return;
    pushHistorySnapshot();
    block.multiSelect = !block.multiSelect;
    block.correctIndexes = block.multiSelect ? (block.correctIndexes || [block.correctIndex]) : [block.correctIndexes?.[0] ?? block.correctIndex];
    block.correctIndex = block.correctIndexes[0];
    renderSections();
    autosave();
};

/** One rule per question, onWrong only — see the plan's "no chained branching" scoping. */
window.setQuestionRevealRule = function (sectionId, localId, ruleKey, targetSectionId) {
    const block = findBlock(sectionId, localId);
    if (!block) return;
    pushHistorySnapshot();
    if (targetSectionId) block[ruleKey] = { revealSection: targetSectionId };
    else delete block[ruleKey];
    autosave();
};

/**
 * MCQ ⇄ essay, mirroring create-quiz's convertMcqToEssay / convertEssayToMcq.
 * MCQ → essay is destructive (options collapse to one model answer), so it
 * asks first; the first option's text is kept as a starting draft answer.
 */
window.convertQuestionKind = async function (sectionId, localId, kind) {
    const block = findBlock(sectionId, localId);
    if (!block || block.type !== "question") return;

    if (block.questionKind === "complete") {
        pushHistorySnapshot();
        const blanks = parseComplete(block.prompt || "").blanks;
        delete block.strictMatch;
        if (kind === "essay") {
            block.modelAnswer = blanks.map((b, i) => `${i + 1}) ${b.answers[0] ?? ""}`).join("\n");
            block.prompt = completeToPlain(block.prompt || "");
            block.questionKind = "essay";
            delete block.onWrong;
            delete block.onCorrect;
        } else {
            block.prompt = completeToFirstAnswers(block.prompt || "");
            block.questionKind = "mcq";
            block.options = ["", "", "", ""];
            block.correctIndex = 0;
            block.multiSelect = false;
            block.correctIndexes = [0];
        }
        renderSections();
        autosave();
        showNotification("تم التحويل", "تم تحويل سؤال الإكمال", "success");
        return;
    }

    if (kind !== "essay") delete block.aiGrading;

    if (kind === "complete") {
        pushHistorySnapshot();
        block.questionKind = "complete";
        delete block.options;
        delete block.correctIndex;
        delete block.correctIndexes;
        delete block.multiSelect;
        delete block.modelAnswer;
        renderSections();
        autosave();
        showNotification("تم التحويل", "حوّل الكلمات المطلوبة إلى فراغات بالشكل {{الإجابة}}", "success");
        return;
    }

    if (kind === "essay") {
        if (
            !(await _confirm(
                "تحويل هذا السؤال إلى سؤال مقالي سيحذف كل الخيارات الحالية باستثناء نص أول خيار (سيُستخدم كبداية للإجابة النموذجية). كما سيُزال شرط الكشف الشرطي. هل تريد المتابعة؟",
            ))
        ) {
            return;
        }
        pushHistorySnapshot();
        block.modelAnswer = block.options?.[0] || "";
        block.questionKind = "essay";
        delete block.options;
        delete block.correctIndex;
        delete block.correctIndexes;
        delete block.multiSelect;
        // An essay has no reliable right/wrong signal, and the validator
        // rejects reveal rules on essay questions outright.
        delete block.onWrong;
        delete block.onCorrect;
    } else {
        pushHistorySnapshot();
        const draft = block.modelAnswer || "";
        block.questionKind = "mcq";
        block.options = [draft, "", "", ""];
        block.correctIndex = 0;
        block.multiSelect = false;
        block.correctIndexes = [0];
        delete block.modelAnswer;
    }
    renderSections();
    autosave();
    showNotification(
        "تم التحويل",
        kind === "essay" ? "تم تحويل السؤال إلى سؤال مقالي" : "تم تحويل السؤال إلى اختيار متعدد",
        "success",
    );
};

// =============================================================================
// PREVIEW — in-page overlay rendered with the READER'S real block renderer
// =============================================================================
// What the author sees is what a reader gets: blocks go through lesson-blocks.js's
// renderBlock(), and the author's reader defaults (font + default highlight)
// are applied as the same CSS variables the reader sets.
//
// ⚠️ Deliberately NOT calling equipQuestionBlocks(): that wires the embedded
// questions to write into `lesson_progress_<lessonId>` in localStorage, and a
// preview must never leave reading-progress behind. Questions therefore render
// statically here (their choices are visible but not interactive).

async function loadReaderModules() {
    const [{ renderBlock, equipReferenceThumbs }, view, prefs] = await Promise.all([
        import("../lesson/lesson-blocks.js"),
        import("../lesson/lesson-view.js"),
        import("../lesson/lesson-reader-prefs.js"),
    ]);
    return { renderBlock, equipReferenceThumbs, equipReferenceCardActions: view.equipReferenceCardActions, applyReaderPrefs: prefs.applyReaderPrefs };
}

window.previewLesson = async function () {
    // Ctrl+P while the title is mid-rename: apply the rename first, otherwise
    // the preview (and validation) would use the old title.
    window.commitTitleEdit();
    const errors = validateLesson();
    if (errors.length > 0) {
        showNotification("خطأ في التحقق", "الرجاء إصلاح الأخطاء التالية:\n\n" + errors.join("\n"), "error");
        return;
    }

    let mods;
    try {
        mods = await loadReaderModules();
    } catch (err) {
        console.error("[create-lesson] preview modules failed to load:", err);
        showNotification("خطأ", "تعذّر تحميل المعاينة.", "error");
        return;
    }

    lessonPreviewReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeLessonPreview();
    const currentPreviewId = publishedLessonId || editingLessonId || currentDraftId || "__preview__";
    const quizLookup = new Map();
    for (const quiz of Array.isArray(quizExamList) ? quizExamList : []) {
        const id = String(quiz?.id || quiz?.dbId || "").trim();
        if (!id) continue;
        const entry = { ...quiz, id, source: quiz.source || "platform", dbId: quiz.dbId || null };
        quizLookup.set(id, entry);
        if (entry.dbId) quizLookup.set(String(entry.dbId), entry);
    }
    const lessonLookup = new Map();
    for (const lesson of lessonReferenceOptions(currentPreviewId)) {
        const id = String(lesson?.id || "").trim();
        if (!id) continue;
        lessonLookup.set(id, lesson);
    }
    const content = serializeContent();
    const embedLookups = buildEmbedPreviewLookups();
    const questionLabels = new Map();
    const allQuestions = content.sections.flatMap((section) =>
        section.blocks.filter((block) => block?.type === "question" && block.id),
    );
    allQuestions.forEach((question, index) => {
        questionLabels.set(question.id, { index: index + 1, total: allQuestions.length });
    });
    const ctx = { lessonId: currentPreviewId, quizLookup, lessonLookup, ...embedLookups, questionLabels };

    const sectionsHtml = content.sections
        .map((section, i) => {
            const blocksHtml = section.blocks.map((b) => mods.renderBlock(b, ctx)).join("");
            const hiddenNote = section.defaultHidden
                ? `<span class="lesson-preview-hidden-note">مخفي افتراضياً — يظهر عند تفعيل شرط الكشف</span>`
                : "";
            return `
        <section class="lesson-section${section.defaultHidden ? " lesson-section--preview-hidden" : ""}">
          ${section.title || section.defaultHidden ? `<div class="lesson-section__header"><h2 class="lesson-section__title">${escapeHtml(section.title || `قسم ${i + 1}`)}</h2>${hiddenNote}</div>` : ""}
          <div class="lesson-section__body">${blocksHtml}</div>
        </section>`;
        })
        .join("");

    const overlay = document.createElement("div");
    overlay.className = "lesson-preview-overlay";
    overlay.id = "lessonPreviewOverlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "lessonPreviewTitle");
    overlay.innerHTML = `
    <div class="lesson-preview-panel">
      <div class="lesson-preview-topbar">
        <span class="lesson-preview-badge">معاينة — لن يُحفظ أي تقدّم</span>
        <button type="button" class="lesson-icon-btn" id="lessonPreviewClose" aria-label="إغلاق المعاينة" title="إغلاق (Esc)">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <article class="lesson-view lesson-preview-article">
        <header class="lesson-view__header"><h1 id="lessonPreviewTitle" class="lesson-view__title">${escapeHtml(lessonData.title || "درس بدون عنوان")}</h1></header>
        <div class="lesson-view__body">${sectionsHtml}</div>
      </article>
    </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add("lesson-preview-open");

    const article = overlay.querySelector(".lesson-view");
    mods.applyReaderPrefs(article, readerPrefsFromData());
    mods.equipReferenceThumbs(article);
    mods.equipReferenceCardActions(article, { id: currentPreviewId, title: lessonData.title || "درس بدون عنوان", description: lessonData.description || "", reader_prefs_default: readerPrefsFromData(), content }, quizLookup, lessonLookup, {
        notebookLookup: embedLookups.notebookLookup,
    });

    const previewCloseButton = overlay.querySelector("#lessonPreviewClose");
    previewCloseButton?.addEventListener("click", closeLessonPreview);
    requestAnimationFrame(() => previewCloseButton?.focus({ preventScroll: true }));
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closeLessonPreview();
    });
    document.addEventListener("keydown", _previewEscHandler);
};

function _previewEscHandler(e) {
    if (e.key === "Escape") closeLessonPreview();
}

let lessonPreviewReturnFocus = null;

function closeLessonPreview() {
    document.getElementById("lessonPreviewOverlay")?.remove();
    document.body.classList.remove("lesson-preview-open");
    document.removeEventListener("keydown", _previewEscHandler);
    if (lessonPreviewReturnFocus && document.body.contains(lessonPreviewReturnFocus)) {
        lessonPreviewReturnFocus.focus({ preventScroll: true });
    }
    lessonPreviewReturnFocus = null;
}

// =============================================================================
// VALIDATION — mirrors what api/_validateLesson.js requires, so a lesson that
// passes here is also publishable server-side later without surprises.
// =============================================================================

// The content rules come from shared/content-rules.js — the same checks the MCP
// server and the upload API run. Only editor-only checks stay here.
function lessonToRuleInput() {
    return {
        title: lessonData.title,
        description: lessonData.description,
        source: lessonData.source,
        sections: lessonData.sections.map((section) => ({
            title: section.title,
            blocks: section.blocks.map((block) => {
                if (block.type !== "question" || block.questionKind === "essay" || block.questionKind === "complete") return block;
                return { ...block, correctIndexes: block.multiSelect ? block.correctIndexes : [block.correctIndex] };
            }),
        })),
    };
}

function validateLesson() {
    const publish = Boolean(publishedLessonId || isAdmin);
    const errors = checkLesson(lessonToRuleInput(), { publish }).errors.map((e) => e.message);

    // Editor-only checks (need editor state, not just the content).
    lessonData.sections.forEach((section, sIdx) => {
        section.blocks.forEach((block, bIdx) => {
            if (block.type === "lesson-reference" && block.lessonId?.trim()) {
                const currentIds = [editingLessonId, publishedLessonId].filter(Boolean).map(String);
                if (currentIds.includes(String(block.lessonId))) {
                    errors.push(`القسم ${sIdx + 1} / العنصر ${bIdx + 1}: لا يمكن ربط الدرس بنفسه.`);
                }
            }
        });
    });
    if (lessonData.passwordProtected && !lessonData.passwordHash) {
        // Existing published passwords are represented by protection metadata without a client-side hash.
        if (!publishedLessonId) errors.push("تعذّر التحقق من إعدادات كلمة مرور الدرس");
    }

    return errors;
}

// =============================================================================
// SAVE — promote the draft to a real lesson in "محتواي"
// =============================================================================
// Same flow as create-quiz.js's saveLocally():
//   * validate, then write the row into basmagi_library;
//   * a new lesson is checked against same-level name collisions (root level —
//     it is filed in the workspace root; the user moves it afterwards with the
//     workspace's normal organize/move UI) and the draft row is removed;
//   * an already-saved lesson is updated in place, keeping its parentId.

window.saveLesson = async function () {
    // Ctrl+S while the title is mid-rename: apply the rename before saving.
    window.commitTitleEdit();
    if (publishedLessonId) return window.publishLesson();
    await ensureLessonPasswordHashReady();
    const errors = validateLesson();
    if (errors.length > 0) {
        showNotification("خطأ في التحقق", "الرجاء إصلاح الأخطاء التالية:\n\n" + errors.join("\n"), "error");
        return;
    }

    // Cancel any pending debounce; this explicit save supersedes it.
    clearTimeout(autosaveTimeout);
    autosaveTimeout = null;

    showLoading("يُحفظ..");
    setTimeout(() => {
        let savedId = null;
        let errorMessage = "";
        try {
            const items = _readUserItems();
            const title = lessonData.title.trim();

            if (editingLessonId) {
                const idx = items.findIndex((r) => r.id === editingLessonId);
                if (idx < 0) {
                    errorMessage = "تعذّر العثور على الدرس المحفوظ.";
                } else if (
                    hasLessonLevelCollision(items, {
                        title,
                        parentId: items[idx].meta?.parentId || null,
                        excludeId: editingLessonId,
                    })
                ) {
                    errorMessage = "يوجد درس بنفس الاسم في هذا المستوى من محتواي بالفعل.";
                } else {
                    items[idx] = buildRow(editingLessonId, LESSON_TYPE, items[idx]);
                    _writeUserItems(items);
                    savedId = editingLessonId;
                }
            } else {
                // New lesson: file it into targetFolderId (if passed) or workspace root.
                const targetParent = targetFolderId || null;
                if (hasLessonLevelCollision(items, { title, parentId: targetParent })) {
                    errorMessage = targetParent
                        ? "يوجد درس بنفس الاسم في هذا المجلد بالفعل."
                        : "يوجد درس بنفس الاسم في المستوى الرئيسي من محتواي بالفعل.";
                } else {
                    const id = `user_lesson_${Date.now()}`;
                    items.push(buildRow(id, LESSON_TYPE, null));
                    _writeUserItems(items);
                    if (currentDraftId) removeEditorDraft(currentDraftId);
                    currentDraftId = null;
                    savedId = id;
                }
            }
        } catch (err) {
            console.error("[create-lesson] save failed:", err);
            errorMessage = "فشل حفظ الدرس. قد تكون مساحة التخزين ممتلئة.";
        }
        hideLoading();

        if (savedId) {
            editingLessonId = savedId;
            updateAutosaveIndicator("saved");
            showNotification("تم الحفظ!", 'يمكنك العثور عليه في "محتواي"', "success");
            setTimeout(() => {
                editingLessonId = null;
                currentDraftId = null;
                showEntryScreen();
            }, 1000);
        } else {
            updateAutosaveIndicator("error");
            showNotification("خطأ", errorMessage || "فشل حفظ الدرس", "error");
        }
    }, 400);
};

window.downloadLessonFile = function (format) {
    if (!["html", "pdf"].includes(format)) {
        showNotification("صيغة غير مدعومة", "يمكن تحميل الدرس بصيغة HTML أو PDF.", "error");
        return;
    }
    void downloadLesson({
        id: publishedLessonId || editingLessonId || currentDraftId || "lesson-draft",
        title: lessonData.title || "درس بدون عنوان",
        description: lessonData.description || "",
        reader_prefs_default: readerPrefsFromData(),
        content: serializeContent(),
    }, null, { format, skipProtection: true });
};

/**
 * Saves the current editor state as a public, course-scoped lesson.  Local
 * lessons remain useful as private drafts; this explicit action is the
 * server-authorized publishing path required for the shared catalog.
 */
window.publishLesson = async function () {
    await ensureLessonPasswordHashReady();
    if (!isAdmin || !getToken()) {
        showNotification("تسجيل الدخول مطلوب", "انضم كمشرف لنشر الدرس في مكتبة المنصة.", "error");
        return;
    }
    const errors = validateLesson();
    if (errors.length) {
        showNotification("خطأ في التحقق", "الرجاء إصلاح الأخطاء التالية:\n\n" + errors.join("\n"), "error");
        return;
    }

    let courseId = sharedLessons.find((lesson) => lesson.id === publishedLessonId)?.course_id || null;
    if (!courseId) {
        const { subjects = [] } = await getManifest();
        if (!subjects.length) {
            showNotification("لا توجد مواد", "أنشئ مادة أولاً ثم انشر الدرس فيها.", "error");
            return;
        }
        const choices = subjects.map((subject, index) => `${index + 1}. ${subject.name}`).join("\n");
        const answer = await _prompt(`اختر رقم المادة التي سينشر فيها الدرس:\n${choices}`, "1");
        const selected = subjects[Number(answer) - 1];
        if (!selected) {
            showNotification("اختيار غير صالح", "اكتب رقم مادة من القائمة.", "error");
            return;
        }
        courseId = selected.id;
    }

    showLoading(publishedLessonId ? "يُحدّث الدرس المنشور…" : "يُنشر الدرس…");
    try {
        const action = publishedLessonId ? "update-lesson" : "create-lesson";
        const passwordFields = lessonPasswordDraft
            ? { passwordHash: lessonData.passwordHash }
            : (lessonData.passwordProtected ? {} : { clearPassword: true });
        if (lessonPasswordDraft && !lessonData.passwordHash) {
            throw new Error("تعذّر تجهيز كلمة مرور الدرس للنشر.");
        }
        const body = publishedLessonId
            ? { id: publishedLessonId, title: lessonData.title.trim(), description: lessonData.description.trim(), source: lessonData.source.trim(), content: serializeContent(), readerPrefsDefault: readerPrefsFromData(), ...passwordFields }
            : { title: lessonData.title.trim(), description: lessonData.description.trim(), source: lessonData.source.trim(), content: serializeContent(), courseId, readerPrefsDefault: readerPrefsFromData(), ...passwordFields };
        const response = await fetch("/api/admin", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}` },
            body: JSON.stringify({ action, ...body }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "تعذر نشر الدرس.");
        publishedLessonId = result.id || publishedLessonId;
        if (currentDraftId) removeEditorDraft(currentDraftId);
        currentDraftId = null;
        await loadSharedLessons();
        invalidateManifestCache();
        updateAutosaveIndicator("saved");
        showNotification("تم النشر", "أصبح الدرس متاحًا للطلاب. يمكنك نقله إلى مجلد من صفحة المادة.", "success");
    } catch (error) {
        console.error("[create-lesson] publish failed:", error);
        showNotification("تعذر النشر", error.message || "حاول مرة أخرى.", "error");
    } finally {
        hideLoading();
    }
};

// =============================================================================
// UTILITIES
// =============================================================================

function showLoading(text = "جاري التحميل...") {
    const overlay = document.getElementById("loadingOverlay");
    const loadingText = document.getElementById("loadingText");
    if (overlay && loadingText) {
        loadingText.textContent = text;
        overlay.style.display = "flex";
    }
}

function hideLoading() {
    const overlay = document.getElementById("loadingOverlay");
    if (overlay) overlay.style.display = "none";
}
