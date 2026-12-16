// ============================================================================
// public/src/features/home/info-details.js
// INFO DETAILS — shared helpers for the quiz / lesson / folder / course info
// modals: on-demand detail fetches (fields the catalog manifest deliberately
// does not download), the shimmer skeleton markup, and the overlay shell used
// by the course and folder modals.
// ============================================================================

import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { escapeHtml } from "./escape-html.js";
import { getEduTypeLabel } from "./course-info-fields.js";
import {
  fetchCreatorProfile,
  buildCreatorSectionHtml,
  formatDateForInfo,
} from "../../components/quiz-info-modal/quiz-info-html.js";

export { fetchCreatorProfile, buildCreatorSectionHtml, formatDateForInfo };

/** Fetches one row by id; resolves null on any failure (info is best-effort). */
async function fetchRow(table, id, columns) {
  if (!id) return null;
  try {
    const supabase = await ensureSharedSupabaseClient();
    if (!supabase) return null;
    const { data, error } = await supabase.from(table).select(columns).eq("id", id).maybeSingle();
    if (error) return null;
    return data || null;
  } catch (_) {
    return null;
  }
}

/**
 * Extra quiz facts. `attempt_count` needs the 20261028120000 migration; if it
 * has not been applied yet the first query fails, so retry without it rather
 * than losing every other field.
 */
export async function fetchQuizDetails(dbId) {
  const base = "created_at, synced_at, uploaded_by, college, year, term, education_type";
  return (await fetchRow("quizzes", dbId, `${base}, attempt_count`)) || (await fetchRow("quizzes", dbId, base));
}

/** Copies DB facts onto a quiz info `config` without overwriting values already known. */
export function applyQuizDetails(config, details) {
  if (!details) return config;
  if (!config.createdAt) config.createdAt = details.created_at || null;
  config.syncedAt = details.synced_at || config.syncedAt || null;
  if (details.college && details.college !== "All" && !config.college) config.college = details.college;
  if (details.year && !config.year) config.year = details.year;
  if (details.term && !config.term) config.term = details.term;
  if (!config.eduTypeLabel && details.education_type) config.eduTypeLabel = getEduTypeLabel({ education_type: details.education_type });
  if (typeof details.attempt_count === "number") config.attemptCount = details.attempt_count;
  return config;
}

const CLASSIFICATION_COLS = "education_type, college, year, term";
// The classification columns need the 20261111100000 migration; if it has not
// been applied yet the first query errors, so retry without them.
async function fetchPublicItemRow(view, id, base) {
  return (await fetchRow(view, id, `${base}, ${CLASSIFICATION_COLS}`)) || (await fetchRow(view, id, base));
}
export const fetchLessonDetails = (id) => fetchPublicItemRow("lesson_public", id, "course_id, folder_id, created_at, updated_at, created_by, youtube_url");
export const fetchNotebookDetails = (id) => fetchPublicItemRow("notebook_public", id, "course_id, folder_id, created_at, updated_at, created_by");

/** Course name + folder-name chain for a platform item, from the DB (best effort). */
export async function fetchItemLocation(courseId, folderId) {
  const out = { course: "", folders: [] };
  try {
    const supabase = await ensureSharedSupabaseClient();
    if (!supabase) return out;
    if (courseId) {
      const { data } = await supabase.from("courses").select("name").eq("id", courseId).maybeSingle();
      out.course = data?.name || "";
    }
    let current = folderId;
    for (let depth = 0; current && depth < 12; depth += 1) {
      const { data } = await supabase.from("folders").select("name, parent_folder_id").eq("id", current).maybeSingle();
      if (!data) break;
      out.folders.unshift(data.name);
      current = data.parent_folder_id;
    }
  } catch (_) { /* best effort */ }
  return out;
}

export const fetchCourseDetails = (id) => fetchRow("courses", id, "created_at, updated_at, created_by");
export const fetchFolderDetails = (id) => fetchRow("folders", id, "created_at, updated_at, created_by");

/** Creator profile from an account uuid, or null. */
export async function fetchCreatorById(userId) {
  return userId ? fetchCreatorProfile(String(userId), "id") : null;
}

// ── Shimmer skeleton ────────────────────────────────────────────────────────

/**
 * Loading placeholder shaped like the loaded content (title, pills, rows,
 * creator card) so the modal doesn't jump when data arrives.
 */
export function buildInfoSkeletonHtml({ title = true, pills = 3, rows = 5, card = true } = {}) {
  const pillsHtml = Array.from({ length: pills }, () => '<span class="info-skel info-skel--pill"></span>').join("");
  const rowsHtml = Array.from({ length: rows }, (_, i) =>
    `<div class="info-skel info-skel--row" style="width:${i % 2 ? 70 : 92}%"></div>`).join("");
  return `
    <div class="info-skeleton is-loading-anim" role="status" aria-busy="true" aria-label="جاري التحميل">
      ${title ? '<div class="info-skel info-skel--title"></div>' : ""}
      ${pills ? `<div class="info-skeleton-pills">${pillsHtml}</div>` : ""}
      ${rowsHtml}
      ${card ? '<div class="info-skel info-skel--card"></div>' : ""}
    </div>`;
}

/** Full dialog inner markup (header + close + skeleton) for `<dialog>` modals. */
export function buildInfoSkeletonDialogHtml(title) {
  return `
    <div class="quiz-info-dialog-inner">
      <div class="quiz-info-dialog-header">
        <h2 id="quizInfoDialogTitle">${escapeHtml(title)}</h2>
        <button class="quiz-info-dialog-close" type="button" aria-label="إغلاق">
          <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
        </button>
      </div>
      <div class="quiz-info-dialog-body">${buildInfoSkeletonHtml()}</div>
    </div>`;
}

// ── Table helpers (course / folder modals) ──────────────────────────────────

/** @param {{label:string,val:string|number|null,highlight?:boolean,ltr?:boolean}[]} rows */
export function buildInfoTableHtml(rows) {
  const body = rows
    .filter((r) => r.val !== null && r.val !== undefined && r.val !== "")
    .map(({ label, val, highlight, ltr }) => {
      const v = escapeHtml(String(val));
      const inner = highlight ? `<span class="featured-value">${v}</span>` : ltr ? `<span dir="ltr">${v}</span>` : v;
      return `<tr><th>${escapeHtml(label)}</th><td${highlight ? ' class="featured-value-cell"' : ""}>${inner}</td></tr>`;
    })
    .join("");
  return `<div class="quiz-info-table-wrap"><table class="quiz-info-table"><tbody>${body}</tbody></table></div>`;
}

/**
 * Opens the shared info overlay (same shell the course modal always used).
 * Returns `{ body, close }`: `body` is a container that starts with the
 * shimmer skeleton; callers replace its innerHTML once data is ready.
 */
export function openInfoOverlay({ title, statsHtml = "" }) {
  const modal = document.createElement("div");
  modal.className = "modal-overlay";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  const close = () => modal.remove();
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });

  const card = document.createElement("div");
  card.className = "modal-card quiz-info-modal-card course-info-modal-card";

  const h2 = document.createElement("h2");
  h2.textContent = title;
  card.appendChild(h2);

  if (statsHtml) {
    const stats = document.createElement("div");
    stats.className = "course-info-stats";
    stats.innerHTML = statsHtml;
    card.appendChild(stats);
  }

  const body = document.createElement("div");
  body.innerHTML = buildInfoSkeletonHtml({ title: false, pills: 0, rows: 5, card: true });
  card.appendChild(body);

  // Elegant "x" pinned to the top-left corner (replaces the old text button).
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "info-overlay-close";
  closeBtn.setAttribute("aria-label", "إغلاق");
  closeBtn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
  closeBtn.onclick = close;
  card.prepend(closeBtn);

  modal.appendChild(card);
  document.body.appendChild(modal);
  return { body, close, isOpen: () => modal.isConnected };
}
// ── Lesson views ────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Public lesson view total, or null (unknown id, local lesson, migration not applied). */
export async function fetchLessonViewCount(lessonId) {
  if (!UUID_RE.test(String(lessonId || ""))) return null;
  try {
    const supabase = await ensureSharedSupabaseClient();
    const { data, error } = await supabase.rpc("get_lesson_view_count", { p_lesson_id: lessonId });
    if (error || data === null || data === undefined) return null;
    return Number(data);
  } catch (_) {
    return null;
  }
}

// ── Engagement counting helpers ─────────────────────────────────────────────
// The database de-duplicates (one view per visitor per day, one attempt per run); the
// client only supplies a stable anonymous visitor id and skips the content owner.

const VISITOR_KEY = "bq_visitor_id";
let memoryVisitor = null;

/** Anonymous per-browser id (localStorage, in-memory fallback). Never tied to an account. */
export function getVisitorId() {
  try {
    let id = localStorage.getItem(VISITOR_KEY);
    if (!id || !/^[0-9a-f-]{16,64}$/i.test(id)) {
      id = (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`);
      localStorage.setItem(VISITOR_KEY, id);
    }
    return id;
  } catch (_) {
    memoryVisitor = memoryVisitor || `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
    return memoryVisitor;
  }
}

/** True when the signed-in admin of THIS tab (admin JWT in sessionStorage) owns the item. */
export async function isOwnContent(ownerId) {
  if (!ownerId) return false;
  try {
    const { getAdminRoleInfo } = await import("../../shared/adminAuth.js");
    const me = getAdminRoleInfo()?.id;
    return !!me && String(me) === String(ownerId);
  } catch (_) {
    return false;
  }
}

async function sendEngagement(fn, args, ownerId) {
  if (await isOwnContent(ownerId)) return;
  try {
    const supabase = await ensureSharedSupabaseClient();
    await supabase?.rpc(fn, { ...args, p_visitor: getVisitorId() });
  } catch (_) { /* fire-and-forget */ }
}

/** Counts a lesson view (the DB keeps it to one per visitor per day). Fire-and-forget. */
export function recordLessonView(lessonId, ownerId = null) {
  if (!UUID_RE.test(String(lessonId || ""))) return;
  const key = `lesson_viewed_${lessonId}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
  } catch (_) { /* storage blocked — the DB still de-duplicates */ }
  void sendEngagement("increment_lesson_view", { p_lesson_id: lessonId }, ownerId);
}

/** Counts one submitted quiz attempt; `runId` makes back / reload / double submit count once. */
export function recordQuizAttempt(quizId, { runId = null, ownerId = null } = {}) {
  if (!UUID_RE.test(String(quizId || ""))) return;
  void sendEngagement("increment_quiz_attempt", { p_quiz_id: quizId, p_run: runId ? String(runId).slice(0, 64) : null }, ownerId);
}

// ── Notebook views ──────────────────────────────────────────────────────────

/** Public notebook view total, or null (unknown id, local notebook, migration not applied). */
export async function fetchNotebookViewCount(notebookId) {
  if (!UUID_RE.test(String(notebookId || ""))) return null;
  try {
    const supabase = await ensureSharedSupabaseClient();
    const { data, error } = await supabase.rpc("get_notebook_view_count", { p_notebook_id: notebookId });
    if (error || data === null || data === undefined) return null;
    return Number(data);
  } catch (_) {
    return null;
  }
}

/** Counts a notebook view (the DB keeps it to one per visitor per day). Fire-and-forget. */
export function recordNotebookView(notebookId, ownerId = null) {
  if (!UUID_RE.test(String(notebookId || ""))) return;
  const key = `notebook_viewed_${notebookId}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
  } catch (_) { /* storage blocked — the DB still de-duplicates */ }
  void sendEngagement("increment_notebook_view", { p_notebook_id: notebookId }, ownerId);
}

// ── Info-submenu helpers ────────────────────────────────────────────────────

/** Display name of an account uuid (the "إعداد" row), or null. */
export async function fetchCreatorName(userId) {
  if (!userId) return null;
  const profile = await fetchCreatorProfile(String(userId), "id");
  return profile?.displayName || null;
}

/** Quiz / lesson / subfolder totals for a category-tree node (recursive). */
export function countCategoryContents(tree, node) {
  let quizCount = 0;
  let lessonCount = 0;
  let folderCount = 0;
  let notebookCount = 0;
  const visit = (n, isChild = false) => {
    if (!n) return;
    if (isChild) folderCount += 1;
    quizCount += Array.isArray(n.exams) ? n.exams.length : 0;
    lessonCount += Array.isArray(n.lessons) ? n.lessons.length : 0;
    notebookCount += Array.isArray(n.notebooks) ? n.notebooks.length : 0;
    (n.subcategories || []).forEach((key) => visit(tree?.[key], true));
  };
  visit(node);
  return { quizCount, lessonCount, notebookCount, folderCount };
}

/** Rows shared by the course and folder submenus: counts + creator. */
export function buildContainerInfoRows(tree, node) {
  const { quizCount, lessonCount, notebookCount, folderCount } = countCategoryContents(tree, node);
  return [
    { label: "امتحان", val: String(quizCount) },
    { label: "درس", val: String(lessonCount) },
    { label: "دفتر", val: String(notebookCount) },
    { label: "مجلد", val: String(folderCount) },
    ...(node?.created_by ? [{ label: "إعداد", val: "…", loadVal: () => fetchCreatorName(node.created_by) }] : []),
  ];
}
