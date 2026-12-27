// =============================================================================
// public/src/features/home/local-notebook.js
// PURE helpers (no DOM / storage) for creating notebooks in «محتواي», shared by the
// «دفتر جديد» modal and the drag-and-drop importer, plus the file-type router for
// drops onto the «محتواي» area. Unit-tested.
// =============================================================================

import { checkNotebook, normalizeNotebookContent } from "../../shared/content-rules.js";

/**
 * The stored `notebook.content` shape every reader expects (schemaVersion, language, cell ids).
 * A row without schemaVersion shows the "unsupported or corrupted content" page.
 * @param {any[]} cells
 * @param {{ runtime?: string, language?: string, previous?: object }} [opts] previous = the content being replaced
 */
export function buildNotebookContent(cells, { runtime, language, previous } = {}) {
  return {
    ...normalizeNotebookContent(cells, language || previous?.language, runtime || "matlab"),
    ...(previous?.assets?.length ? { assets: previous.assets } : {}),
  };
}

/**
 * Writes the edited cells into one «محتواي» notebook ("Apply edits"). Mutates `items`.
 * Throws when the notebook is gone or the cells would not open again.
 */
export function applyCellsToLocalNotebook(items, id, cells, now = new Date()) {
  const item = Array.isArray(items) ? items.find((i) => (i.id || i.meta?.id) === id && i.meta?.type === "notebook") : null;
  if (!item) throw new Error("not-found");
  const runtime = item.notebook?.runtime || "matlab";
  const content = buildNotebookContent(cells, { runtime, previous: item.notebook?.content });
  const { errors } = checkNotebook({ content, runtime }, { contentOnly: true });
  if (errors.length) throw new Error(errors[0].message);
  item.undo = item.notebook; // one level of "Undo last apply"
  item.notebook = { ...item.notebook, runtime, content };
  item.stats = { ...item.stats, cellCount: content.cells.length };
  item.meta = { ...item.meta, updatedAt: now.toISOString() };
  return item;
}

/** Swaps the notebook back to what it was before the last apply. Mutates `items`. */
export function undoLocalApply(items, id, now = new Date()) {
  const item = Array.isArray(items) ? items.find((i) => (i.id || i.meta?.id) === id && i.meta?.type === "notebook") : null;
  if (!item?.undo) throw new Error("not-found");
  item.notebook = item.undo;
  delete item.undo;
  item.stats = { ...item.stats, cellCount: item.notebook.content.cells.length };
  item.meta = { ...item.meta, updatedAt: now.toISOString() };
  return item;
}

/** What "Apply" is about to change: 1-based numbers of new or edited cells, and how many saved cells go away. */
export function diffCells(before, after) {
  const key = (c) => JSON.stringify([c.type, c.source, c.stdin || "", c.challenge || null]);
  const left = new Map();
  for (const c of before || []) left.set(key(c), (left.get(key(c)) || 0) + 1);
  const changed = [];
  (after || []).forEach((c, i) => {
    const n = left.get(key(c));
    if (n) left.set(key(c), n - 1); else changed.push(i + 1);
  });
  const unmatched = [...left.values()].reduce((sum, n) => sum + n, 0);
  return { changed, removed: Math.max(0, unmatched - changed.length) };
}

export function describeCellChanges(before, after, ar) {
  const { changed, removed } = diffCells(before, after);
  const parts = [];
  if (changed.length) parts.push((ar ? "خلايا معدلة أو جديدة: " : "Changed or new cells: ") + changed.join(", "));
  if (removed) parts.push((ar ? "خلايا محذوفة: " : "Removed cells: ") + removed);
  return parts.join(" — ") || (ar ? "تغير ترتيب الخلايا أو إعداداتها." : "Cell order or settings changed.");
}

/** Extension → what the importer does with a dropped file. */
export function classifyDroppedFile(fileName) {
  const name = String(fileName || "").toLowerCase();
  if (name.endsWith(".json")) return "quiz";
  if (/\.(ipynb|m|cpp|cc|cxx|h|hpp)$/.test(name)) return "notebook";
  if (name.endsWith(".zip")) return "notebook-zip";
  return "unsupported";
}

/** Splits dropped files into quiz JSON / notebook files (.ipynb .m .cpp .cc .cxx .h .hpp .zip) / unsupported. */
export function partitionDroppedFiles(files) {
  const out = { quizFiles: [], notebookFiles: [], unsupported: [] };
  for (const file of Array.from(files || [])) {
    const kind = classifyDroppedFile(file?.name);
    if (kind === "quiz") out.quizFiles.push(file);
    else if (kind === "notebook" || kind === "notebook-zip") out.notebookFiles.push(file);
    else out.unsupported.push(file);
  }
  return out;
}

/** File name without its extension ("Lecture 1.ipynb" → "Lecture 1"). */
export function baseNameOf(fileName) {
  return String(fileName || "").replace(/\.[^.\\/]+$/, "").trim();
}

/**
 * "Title" → "Title (2)" → "Title (3)" … the first variant not in `isTaken`.
 * @param {string} title
 * @param {(candidate: string) => boolean} isTaken
 */
export function dedupeTitle(title, isTaken) {
  const base = String(title || "").trim();
  let n = 2;
  let candidate = `${base} (${n})`;
  while (isTaken(candidate) && n < 1000) candidate = `${base} (${++n})`;
  return candidate;
}

/**
 * Builds the «محتواي» storage row for a notebook.
 * @param {{title?:string, description?:string, source?:string, runtime?:string, content:{cells:any[]}}} rec  validated notebook record
 */
export function buildLocalNotebookEntry({ rec, title, parentId = null, id = `user_notebook_${crypto.randomUUID()}`, now = new Date() }) {
  return {
    id,
    meta: {
      type: "notebook",
      title,
      parentId: parentId || null,
      createdAt: now.toLocaleString("en-US"),
      updatedAt: now.toISOString(),
      description: String(rec.description || "").trim(),
      source: String(rec.source || "").trim(),
      passwordProtected: false,
    },
    stats: { cellCount: rec.content.cells.length },
    notebook: { runtime: rec.runtime, content: buildNotebookContent(rec.content.cells, { runtime: rec.runtime, language: rec.language, previous: rec.content }) },
    passwordHash: null,
    questions: [],
  };
}
