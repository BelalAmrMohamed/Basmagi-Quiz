// =============================================================================
// public/src/components/ai-agent/core/tool-registry.js
// Central Client Tool Registry for AI Agent:
// - Standard metadata (labels, icons, formatting) for tool-call cards
// - Pure and client-side handlers for authoring & management tools
// =============================================================================

import { LIBRARY_KEY } from "../../../shared/library-key.js";
import { getFromStorage, setInStorage } from "../../../shared/storage-helpers.js";
import { qz, buildUserQuizEntry } from "../../../features/home/quiz-schema.js";
import { hasSameLevelCollision, currentFolderId, findFolderByName } from "../../../features/home/user-content-folders.js";
import { renderUserContentView } from "../../../features/home/user-content-view.js";
import { renderRootCategories } from "../../../features/home/root-view.js";
import { buildLocalNotebookEntry, buildNotebookContent } from "../../../features/home/local-notebook.js";
import { validateNotebookRecord } from "../../../features/home/notebook-input.js";
import { verifyNotebook } from "./notebook-verify.js";
import { loadRuntime } from "../../../shared/runtime-loader.js";
import { RUNTIME_CONFIG } from "../../../shared/runtime-config.js";
import { installedPacks } from "../../../shared/python-packs.js";
import { normalizeLessonJson } from "../../../features/lesson/lesson-json.js";
import { applyDraftPatch } from "./item-patch-engine.js";
import { fingerprint } from "./undo.js";
import { formatCompactDiff } from "./compact-diff.js";
import { fetchPlatformUsage, formatReset } from "../ai-agent-usage.js";
import { listTrashEntries, restoreTrashBatch } from "../../../features/home/user-content-trash.js";
import { authoringRulesText } from "../../../shared/ai-agent-authoring.js";
import { createItemCardResult } from "../ai-agent-result-cards.js";
export { TOOL_METADATA, getToolMeta, getToolStatusLabel, getToolPrimaryInput } from "./tool-meta.js";
export {
  sanitizeGeneratedFilename,
  extractFileExtension,
  handleCreateFileToolCall,
  handleCreatePdfToolCall,
  handleBuiltinFileToolCall,
} from "./file-tools.js";

/**
 * Client handler for create_notebook tool
 * @param {{name: string, input: object}} toolCall
 * @param {object} [ctx]
 * @returns {Promise<string>}
 */
export async function handleCreateNotebookToolCall(toolCall, ctx) {
  const input = toolCall?.input || {};
  const title = String(input.title || "").trim();
  if (!title) {
    const err = new Error("create_notebook: 'title' is required.");
    err.agentMessage = "Missing notebook title. Please specify a non-empty 'title'.";
    throw err;
  }

  const runtime = ["cpp", "python", "rust"].includes(input.runtime) ? input.runtime : "matlab";
  const cells = Array.isArray(input.cells) ? input.cells : [];
  if (!cells.length) {
    const err = new Error("create_notebook: 'cells' array must contain at least 1 cell.");
    err.agentMessage = "The notebook must contain at least one cell in 'cells' (markdown or code).";
    throw err;
  }

  const rec = {
    title,
    description: String(input.description || "").trim(),
    source: String(input.source || "").trim(),
    runtime,
    language: input.language === "en" ? "en" : "ar",
    content: { cells },
  };

  const validation = validateNotebookRecord(rec);
  if (validation.errors.length) {
    const err = new Error(`بيانات الدفتر غير صالحة: ${validation.errors.join("; ")}`);
    err.agentMessage = `Notebook validation failed with ${validation.errors.length} error(s):\n- ${validation.errors.join("\n- ")}\nPlease fix the cells/schema and retry.`;
    throw err;
  }

  let userItems;
  try {
    userItems = JSON.parse(getFromStorage(LIBRARY_KEY, "[]")) || [];
  } catch {
    userItems = [];
  }

  let targetParentId = currentFolderId || null;
  if (input.folder && typeof input.folder === "string") {
    const targetFolder = findFolderByName(input.folder.trim());
    if (targetFolder) {
      targetParentId = targetFolder.id;
    }
  }

  if (hasSameLevelCollision(userItems, { type: "notebook", title, parentId: targetParentId })) {
    const err = new Error(`يوجد دفتر باسم «${title}» في هذا المجلد بالفعل.`);
    err.agentMessage = `Collision: A notebook titled "${title}" already exists in this folder. Please choose a slightly different title or append (2).`;
    throw err;
  }

  const entry = buildLocalNotebookEntry({ rec, title, parentId: targetParentId });
  userItems.push(entry);

  if (!setInStorage(LIBRARY_KEY, JSON.stringify(userItems))) {
    const err = new Error("تعذّر حفظ الدفتر في التخزين المحلي.");
    err.agentMessage = "Browser local storage write failed (storage quota may be full).";
    throw err;
  }

  const createdFp = fingerprint(entry);
  ctx?.registerUndo?.({
    label: `حذف الدفتر الجديد «${title}»`,
    isStale: () => {
      let list;
      try { list = JSON.parse(getFromStorage(LIBRARY_KEY, "[]")) || []; } catch { list = []; }
      const i = list.findIndex((it) => it.id === entry.id);
      return i === -1 || fingerprint(list[i]) !== createdFp;
    },
    run: () => {
      let list;
      try { list = JSON.parse(getFromStorage(LIBRARY_KEY, "[]")) || []; } catch { list = []; }
      const i = list.findIndex((it) => it.id === entry.id);
      if (i === -1) return { ok: false, reason: "لم يعد الدفتر موجوداً." };
      if (fingerprint(list[i]) !== createdFp) return { ok: false, reason: "تم تعديل الدفتر بعد إنشائه." };
      list.splice(i, 1);
      setInStorage(LIBRARY_KEY, JSON.stringify(list));
      try {
        renderRootCategories();
        renderUserContentView();
      } catch {
        // Ignore render error if outside home view
      }
    },
  });

  try {
    renderRootCategories();
    renderUserContentView();
  } catch {
    // Ignore render error if outside home view
  }

  // Without the downloaded Python there is nothing to verify with, and nothing is downloaded here.
  const verification = runtime === "rust" || (runtime === "python" && !(await installedPacks()).includes("basic")) ? "" : await verifyNotebook(
    { title, runtime, cells: entry.notebook.content.cells },
    { loadRuntime, baseUrl: RUNTIME_CONFIG[runtime].base },
  );

  return createItemCardResult({
    ...(verification ? { outline: { verification } } : {}),
    kind: "notebook",
    id: entry.id,
    title,
    detail: `${runtime.toUpperCase()} · ${cells.length} خلية`,
    href: `/notebook/${encodeURIComponent(entry.id)}?type=user`,
  });
}

/**
 * Client handler for edit_item tool
 * Supports in-place atomic patching of quizzes, lessons, notebooks, folders, and courses.
 * @param {{name: string, input: object}} toolCall
 * @returns {Promise<string>}
 */
export async function handleEditItemToolCall(toolCall, ctx) {
  const input = toolCall?.input || {};
  const targetTitle = String(input.targetTitle || input.currentTitle || "").trim();
  if (!targetTitle) {
    const err = new Error("edit_item: targetTitle is required.");
    err.agentMessage = "You must provide targetTitle (the exact title of the item in user's library to edit).";
    throw err;
  }

  let userItems;
  try {
    userItems = JSON.parse(getFromStorage(LIBRARY_KEY, "[]")) || [];
  } catch {
    userItems = [];
  }

  const index = userItems.findIndex(
    (it) => qz(it, "title") === targetTitle || it.name === targetTitle || it.title === targetTitle
  );
  if (index === -1) {
    const err = new Error(`لم يتم العثور على عنصر بعنوان «${targetTitle}».`);
    err.agentMessage = `Item not found: no item titled "${targetTitle}" exists in user's library. Available titles in context:\n${userItems.map((u) => `- ${qz(u, "title") || u.name}`).join("\n")}`;
    throw err;
  }

  const item = userItems[index];
  const before = structuredClone(item); // for the card's undo button (item is mutated below)
  const kind =
    item.meta?.type ||
    item.type ||
    (Array.isArray(item.questions) ? "quiz" : item.lesson ? "lesson" : item.notebook ? "notebook" : "quiz");

  const newTitle = input.newTitle ? String(input.newTitle).trim() : null;
  if (newTitle && newTitle !== (qz(item, "title") || item.name)) {
    const parentId = item.meta?.parentId ?? item.parentId ?? null;
    if (hasSameLevelCollision(userItems, { type: kind, title: newTitle, parentId, excludeId: item.id })) {
      const err = new Error(`يوجد عنصر بنفس الاسم «${newTitle}» في هذا المستوى بالفعل.`);
      err.agentMessage = `Collision: Renaming to "${newTitle}" collides with another item in the same folder. Choose a distinct title.`;
      throw err;
    }
    if (item.meta) item.meta.title = newTitle;
    if (item.name) item.name = newTitle;
    if (item.title) item.title = newTitle;
  }

  if (input.description !== undefined) {
    const desc = String(input.description || "").trim();
    if (item.meta) item.meta.description = desc;
  }

  const changesApplied = [];
  if (newTitle) changesApplied.push(`title -> "${newTitle}"`);
  if (input.description !== undefined) changesApplied.push("description");

  // Apply atomic patch if provided
  if (input.patch && typeof input.patch === "object") {
    let rawContent;
    if (kind === "quiz") {
      rawContent = { meta: item.meta || {}, questions: item.questions || [] };
    } else if (kind === "lesson") {
      rawContent = { ...(item.meta || {}), sections: item.lesson?.sections || [] };
    } else if (kind === "notebook") {
      rawContent = { ...(item.meta || {}), runtime: item.notebook?.runtime || "matlab", cells: item.notebook?.content?.cells || [] };
    }

    if (rawContent) {
      const patchRes = applyDraftPatch(kind, rawContent, input.patch);
      if (patchRes.error) {
        const err = new Error(`فشل تطبيق التعديل: ${patchRes.error}`);
        err.agentMessage = `Patch operation error: ${patchRes.error}. Fix your patch.ops and try again.`;
        throw err;
      }
      if (kind === "quiz") {
        item.questions = patchRes.data.questions;
        if (patchRes.data.meta?.title && !newTitle && item.meta) item.meta.title = patchRes.data.meta.title;
        if (patchRes.data.meta?.description !== undefined && item.meta) item.meta.description = patchRes.data.meta.description;
      } else if (kind === "lesson") {
        const normalized = normalizeLessonJson({ ...item.meta, sections: patchRes.data.sections });
        const nextSections = Array.isArray(normalized?.sections) ? normalized.sections : patchRes.data.sections;
        item.lesson = { ...(item.lesson || {}), sections: nextSections };
      } else if (kind === "notebook") {
        const rec = {
          title: qz(item, "title"),
          description: item.meta?.description || "",
          runtime: item.notebook?.runtime || "matlab",
          content: { cells: patchRes.data.cells },
        };
        const v = validateNotebookRecord(rec);
        if (v.errors.length) {
          const err = new Error(`بيانات الدفتر غير صالحة بعد التعديل: ${v.errors.join("; ")}`);
          err.agentMessage = `Notebook validation error after patch:\n- ${v.errors.join("\n- ")}`;
          throw err;
        }
        item.notebook.content = buildNotebookContent(patchRes.data.cells, { runtime: item.notebook.runtime, previous: item.notebook.content });
        item.stats = { cellCount: patchRes.data.cells.length };
      }
      changesApplied.push(...(patchRes.applied || []));
    }
  }

  // Fallback direct replacements
  if (Array.isArray(input.questions) && kind === "quiz") {
    item.questions = input.questions;
    changesApplied.push(`replaced ${input.questions.length} questions`);
  }
  if (Array.isArray(input.sections) && kind === "lesson") {
    const normalized = normalizeLessonJson({ ...item.meta, sections: input.sections });
    const nextSections = Array.isArray(normalized?.sections) ? normalized.sections : input.sections;
    item.lesson = { ...(item.lesson || {}), sections: nextSections };
    changesApplied.push(`replaced ${nextSections.length} sections`);
  }
  if (Array.isArray(input.cells) && kind === "notebook") {
    const rec = {
      title: qz(item, "title"),
      description: item.meta?.description || "",
      runtime: item.notebook?.runtime || "matlab",
      content: { cells: input.cells },
    };
    const v = validateNotebookRecord(rec);
    if (v.errors.length) {
      const err = new Error(`بيانات الخلايا غير صالحة: ${v.errors.join("; ")}`);
      err.agentMessage = `Cells validation error: ${v.errors.join("; ")}`;
      throw err;
    }
    item.notebook.content = buildNotebookContent(input.cells, { runtime: item.notebook.runtime, previous: item.notebook.content });
    item.stats = { cellCount: input.cells.length };
    changesApplied.push(`replaced ${input.cells.length} cells`);
  }

  if (item.meta) item.meta.updatedAt = new Date().toISOString();
  userItems[index] = item;
  setInStorage(LIBRARY_KEY, JSON.stringify(userItems));

  const itemId = item.id || item.meta?.id || qz(item, "id");
  const afterFp = fingerprint(item);
  const findCurrent = () => {
    let list;
    try {
      list = JSON.parse(getFromStorage(LIBRARY_KEY, "[]")) || [];
    } catch {
      list = [];
    }
    const i = list.findIndex((it) => (it.id || it.meta?.id || qz(it, "id")) === itemId);
    return { list, i };
  };
  if (itemId) {
    ctx?.registerUndo?.({
      label: `استرجاع «${qz(before, "title") || before.name || targetTitle}» كما كان`,
      isStale: () => {
        const { list, i } = findCurrent();
        return i === -1 || fingerprint(list[i]) !== afterFp;
      },
      run: () => {
        const { list, i } = findCurrent();
        if (i === -1) return { ok: false, reason: "لم يعد العنصر موجوداً." };
        if (fingerprint(list[i]) !== afterFp) return { ok: false, reason: "تم تعديل العنصر بعد هذه العملية." };
        list[i] = before;
        setInStorage(LIBRARY_KEY, JSON.stringify(list));
        try {
          renderRootCategories();
          renderUserContentView();
        } catch {
          // Ignore render error outside view
        }
      },
    });
  }

  try {
    renderRootCategories();
    renderUserContentView();
  } catch {
    // Ignore render error outside view
  }

  const effectiveTitle = newTitle || targetTitle;
  const summaryLines = [`Edited "${effectiveTitle}" successfully. Changes applied: ${changesApplied.join(", ") || "data updated"}.`];
  try {
    const beforeSnapshot = kind === "quiz"
      ? (before.questions || []).map((q, idx) => `${idx + 1}. ${q?.q || ""}`).join("\n")
      : kind === "notebook"
        ? (before.notebook?.content?.cells || []).map((c, idx) => `[${idx + 1} ${c?.type}] ${c?.source || ""}`).join("\n")
        : kind === "lesson"
          ? (before.lesson?.sections || []).map((s, idx) => `## ${idx + 1}. ${s?.title || ""}`).join("\n")
          : (qz(before, "title") || before.name || "");
    const afterSnapshot = kind === "quiz"
      ? (item.questions || []).map((q, idx) => `${idx + 1}. ${q?.q || ""}`).join("\n")
      : kind === "notebook"
        ? (item.notebook?.content?.cells || []).map((c, idx) => `[${idx + 1} ${c?.type}] ${c?.source || ""}`).join("\n")
        : kind === "lesson"
          ? (item.lesson?.sections || []).map((s, idx) => `## ${idx + 1}. ${s?.title || ""}`).join("\n")
          : (qz(item, "title") || item.name || "");
    const diffText = formatCompactDiff(beforeSnapshot, afterSnapshot, 18);
    if (diffText) summaryLines.push("", diffText);
  } catch {
    // Non-fatal: keep success summary even if diff generation fails
  }
  return summaryLines.join("\n");
}

/**
 * Client handler for check_usage tool (read-only platform quota/usage summary).
 */
export async function handleCheckUsageToolCall() {
  try {
    const data = await fetchPlatformUsage({ force: true });
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    if (!groups.length) return "No platform usage data available right now.";
    const lines = groups.map((g) => {
      const pct = Number.isFinite(g.percentLeft) ? `${Math.round(g.percentLeft)}% left` : "unknown";
      const reset = g.resetsAt ? formatReset(g.resetsAt) : "";
      return `- ${g.label || g.id}: ${pct}${reset ? ` (${reset})` : ""}`;
    });
    return `Platform AI quota status:\n${lines.join("\n")}`;
  } catch (err) {
    const e = new Error("تعذر جلب بيانات الاستهلاك حالياً.");
    e.agentMessage = `Failed to fetch platform usage: ${err?.message || "network error"}`;
    throw e;
  }
}

/**
 * Client handler for list_trash tool (read-only list of local trash entries).
 */
export async function handleListTrashToolCall() {
  const entries = listTrashEntries();
  if (!entries.length) return "Trash («سلة المهملات») is currently empty.";
  const lines = entries.slice(0, 30).map((e) => {
    const count = Array.isArray(e.items) ? e.items.length : 1;
    return `- "${e.label || "عنصر"}" (batchId: ${e.batchId}, items: ${count}, deletedAt: ${e.deletedAt}, expiresAt: ${e.expiresAt})`;
  });
  return `Trash entries (${entries.length}):\n${lines.join("\n")}`;
}

/**
 * Client handler for restore_trash_item tool.
 */
export async function handleRestoreTrashItemToolCall(toolCall) {
  const input = toolCall?.input || {};
  const entries = listTrashEntries();
  if (!entries.length) {
    const err = new Error("سلة المهملات فارغة.");
    err.agentMessage = "Trash is empty; there is nothing to restore.";
    err.nonRetryable = true;
    throw err;
  }

  let match = null;
  if (input.batchId) {
    match = entries.find((e) => e.batchId === String(input.batchId).trim());
  }
  if (!match && input.label) {
    const wanted = String(input.label).trim().toLowerCase();
    match = entries.find((e) => String(e.label || "").trim().toLowerCase() === wanted)
      || entries.find((e) => String(e.label || "").trim().toLowerCase().includes(wanted));
  }
  if (!match) {
    const err = new Error("لم يتم العثور على العنصر المطلوب في سلة المهملات.");
    err.agentMessage = `No matching trash entry found. Available entries:\n${entries.map((e) => `- "${e.label}" (batchId: ${e.batchId})`).join("\n")}`;
    throw err;
  }

  const res = restoreTrashBatch(match.batchId);
  if (!res?.ok) {
    const err = new Error(res?.reason || "تعذر استعادة العنصر من سلة المهملات.");
    err.agentMessage = `Restore failed: ${res?.reason || "unknown error"}`;
    throw err;
  }

  try {
    renderRootCategories();
    renderUserContentView();
  } catch {
    // Ignore outside home view
  }

  return `Restored "${match.label}" (${res.restored || 1} item(s)) from trash back into «محتواي».`;
}

/**
 * Client handler for get_authoring_guide tool
 * @param {{name: string, input: object}} toolCall
 * @returns {Promise<string>}
 */
export async function handleGetAuthoringGuideToolCall(toolCall) {
  const topic = toolCall?.input?.topic || "all";
  const guides = {
    workflow: `## Smart authoring workflow on the Basmagi platform
1. Act right away once the user's request is clear (create_quiz, create_lesson, create_notebook, create_folder, create_course).
2. Do not ask for confirmation before creating ("do you want me to...?"): call the tool immediately. Ask for confirmation only before deleting or clearing content.
3. To change existing items, use edit_item with patch.ops to change questions or cells precisely, without resending the whole content.
4. Math is always LaTeX: $...$ inline, $$...$$ display.`,
    quiz: `## Quiz specification (create_quiz)
- MCQ: options (2-8), correct, explanation.
${authoringRulesText()}
- Complete example: q: "عاصمة مصر {{القاهرة|Cairo}}", questionKind: "complete".`,
    lesson: `## Lesson specification (create_lesson)
- A lesson is made of sections, and each section holds an array of blocks.
- Blocks: markdown {type:"markdown", body:"..."}, or embedded interactive questions {type:"question", prompt:"...", questionKind:"mcq"|"essay"|"complete"}.`,
    notebook: `## Interactive coding notebook specification (create_notebook)
- runtime: "matlab" (in the browser) "cpp" (C++17 compiler), "rust" (online compiler, std only) or "python" (in the browser, after the user downloads it).
- cells:
  - markdown: explanations in Markdown, with LaTeX for math.
  - code: executable code in the chosen language.
  - challenge (optional, for code cells): turns the cell into a coding challenge graded on the printed output expectedOutput (stdout).`,
    convert: `## Guide to converting files and folders
- Past exam / question files (.pdf, .docx, images) → create_quiz.
- Lectures, explanations and books → create_lesson with embedded questions for self-assessment.
- Code, programming algorithms and .ipynb / .m / .cpp files → create_notebook.`,
  };

  if (topic === "all" || !guides[topic]) {
    return Object.values(guides).join("\n\n---\n\n");
  }
  return guides[topic];
}
