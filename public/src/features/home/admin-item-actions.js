// =============================================================================
// public/src/features/home/admin-item-actions.js
// ADMIN ITEM ACTIONS — the shared/admin (Supabase-backed) ⋮ dropdown action
// set for quizzes, folders, and courses: تعديل (edit), نقل (move),
// تغيير العنوان (rename), حذف (soft-delete → trash). See
// docs/plans/Admin actions and deletion flow for quizzes.md §5.
//
//   - canManageItem() — per-item UX gate (owner → creator match → scope match),
//     generalized from delete-quiz.js's canDeleteQuiz() to folders/courses.
//     Creator-match now works for folders/courses too via created_by vs.
//     the JWT's admin_users.id (see canManageItem()'s header comment).
//   - renameSharedItem() / deleteSharedItem() — prompt/confirm + the matching
//     /api/admin?action=... server call.
//   - openSharedMoveToDialog() — the Supabase-backed MoveSource adapter for
//     move-to-dialog.js (the localStorage "محتواي" half lives in
//     user-content-folders.js).
//   - refreshSharedArea() — invalidate manifest, refetch, re-render the view.
//
// The server is ALWAYS the real authorization boundary (isAuthorizedForItem
// in api/_trash.js); canManageItem() is UX only.
// =============================================================================

import {
  isAdminAuthenticated,
  getAdminRoleInfo,
  getToken,
} from "../../shared/adminAuth.js";
import {
  invalidateManifestCache,
  getManifest,
} from "../../shared/quizManifest.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import {
  showNotification,
  _confirm,
  _prompt,
} from "../../components/notifications/notifications.js";
import { openMoveToDialogWithSource } from "./move-to-dialog.js";
import { openDescriptionSourceModal } from "./description-source-modal.js";
import { summarizeMoveResults } from "./admin-bulk-model.js";

// ── Type / id resolution ─────────────────────────────────────────────────────
// The item shapes fed into this module (see quizManifest.js):
//   - quiz:    { dbId, id (8-char meta id), title, education_type, author,
//                author_email, author_id, courseId, folderId, ... }
//   - lesson:  { itemType: "lesson", id (lessons.id uuid), title,
//                education_type, courseId, folderId, created_by, ... } —
//                built directly by create-lesson.js (lessons aren't in the
//                manifest/categoryTree yet, see lesson-schema.js's header
//                comment), so it's the one shape here that self-identifies
//                via an explicit `itemType` field rather than needing
//                shape-sniffing the way quiz/folder/course do.
//   - folder:  { id (folder DB uuid), name, education_type, parent (path key),
//                course_id, parent_folder_id, created_by, ... }
//   - course:  { id (course DB uuid), name, education_type, parent: null,
//                created_by, ... }
export function resolveItemType(item) {
  if (!item) return null;
  if (item.itemType === "lesson") return "lesson";
  if (item.itemType === "notebook") return "notebook";
  if (item.itemType === "youtube_video" || item.itemType === "youtube_playlist") return "youtube";
  if (item.dbId) return "quiz";
  // Category-tree folder nodes carry a string `parent` path key; course nodes
  // have parent: null. A folder node is also identifiable by its DB
  // `course_id`/`parent_folder_id` threading (added in quizManifest.js).
  if (
    item.course_id !== undefined ||
    item.parent_folder_id !== undefined ||
    (typeof item.parent === "string" && item.parent)
  ) {
    return "folder";
  }
  if (item.parent === null || item.parent === undefined) {
    return "course";
  }
  return null;
}

/** The DB row id used by every /api/admin item action for this item. */
export function resolveItemId(item) {
  if (!item) return null;
  if (item.dbId) return item.dbId; // quizzes use the Supabase row uuid
  return item.id || null; // lessons/folders/courses key off their own row uuid directly
}

// ── Visibility gate (UX only — the server re-authorizes everything) ──────────

/**
 * Generalized 3-tier admin gate, parallel to delete-quiz.js's canDeleteQuiz():
 *   1. platform owner
 *   2. the item's own creator/uploader (quizzes match author_handle /
 *      author_email against the JWT; folders/courses match created_by, a DB
 *      uuid, against roleInfo.id — the admin's own admin_users.id, carried
 *      in the JWT since api/auth.js's jwt.sign() call)
 *   3. allowed_scopes includes the item's education_type
 * @param {object} item - manifest quiz entry / category-tree course or folder node
 * @returns {boolean}
 */
export function canManageItem(item) {
  if (!item) return false;
  if (!isAdminAuthenticated()) return false;

  const roleInfo = getAdminRoleInfo();
  if (!roleInfo) return false;

  // Tier 1 — platform owner
  if (roleInfo.isOwner) return true;

  // Tier 2 — creator/uploader match (quizzes carry author_handle/author_email)
  if (item.author_handle && roleInfo.handle && item.author_handle === roleInfo.handle) {
    return true;
  }
  if (
    item.author_email &&
    roleInfo.email &&
    String(item.author_email).toLowerCase() === String(roleInfo.email).toLowerCase()
  ) {
    return true;
  }
  // Tier 2, folders/courses — these carry a DB uuid in created_by instead of
  // author_handle/author_email (see the type-shape comment above). Matched
  // against roleInfo.id (admin_users.id, added to the JWT in api/auth.js
  // specifically so this comparison would have something to check against —
  // previously the JWT carried no uuid at all, so this tier could never
  // match for folders/courses and the whole ⋮ dropdown silently failed to
  // appear unless Tier 1 or Tier 3 already covered the admin).
  if (item.created_by && roleInfo.id && item.created_by === roleInfo.id) {
    return true;
  }

  // Tier 3 — scope match
  if (
    item.education_type &&
    roleInfo.allowed_scopes &&
    roleInfo.allowed_scopes.includes(item.education_type)
  ) {
    return true;
  }

  return false;
}

// ── Low-level POST to /api/admin ──────────────────────────────────────────────

/**
 * POSTs an `action=` request to /api/admin with the admin JWT. Shows its own
 * error notification on failure.
 * @param {string} action
 * @param {object} [body]
 * @returns {Promise<object|null>} parsed JSON on 2xx, or null on failure
 */
export async function postAdminAction(action, body = {}) {
  const token = getToken();
  if (!token) {
    showNotification("خطأ", "يجب تسجيل الدخول كمشرف أولاً", "error");
    return null;
  }

  let res;
  try {
    res = await fetch("/api/admin", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action, ...body }),
    });
  } catch (networkErr) {
    console.error("[admin-item-actions] Network error:", networkErr);
    showNotification(
      "خطأ",
      "تعذّر الاتصال بالخادم. تحقق من اتصالك بالإنترنت.",
      "error",
    );
    return null;
  }

  let json = {};
  try {
    json = await res.json();
  } catch (_) { }

  if (!res.ok) {
    console.error(`[admin-item-actions] ${action} failed:`, res.status, json);
    showNotification("خطأ", json.error || "فشل تنفيذ العملية. حاول مرة أخرى.", "error");
    return null;
  }

  return json;
}
// ── Post-mutation refresh ─────────────────────────────────────────────────────

/**
 * Invalidates the in-memory manifest, re-fetches it, and re-renders the
 * current view (root / course / folder / my-content) from the fresh tree.
 * Falls back to a hard reload if anything throws.
 *
 * navigation.js is imported dynamically so this module (which category-view.js
 * and root-view.js import) can call restoreViewFromURL without creating a
 * static import cycle: the static graph stays acyclic, and the dynamic edge
 * only exists at call time, after the whole home-page module graph has
 * already loaded.
 */
export async function refreshSharedArea() {
  try {
    invalidateManifestCache();
    const manifest = await getManifest();

    // The tree must be fresh BEFORE restoreViewFromURL reads it.
    const { setCategoryTree, setRestoring } = await import("./app-state.js");
    setCategoryTree(manifest.categoryTree);

    const { restoreViewFromURL } = await import("./navigation.js");
    setRestoring(true);
    try {
      restoreViewFromURL();
    } finally {
      setRestoring(false);
    }
  } catch (err) {
    console.error("[admin-item-actions] refreshSharedArea failed:", err);
    window.location.reload();
  }
}

// ── Rename ────────────────────────────────────────────────────────────────────

/**
 * Renames a shared (Supabase-backed) quiz/folder/course via
 * action=rename-item. Uses the same _prompt() flow as the localStorage
 * renameItem() in user-content-folders.js.
 * @param {object} item - quiz entry / course / folder node
 * @returns {Promise<boolean>} true on success (refresh already triggered)
 */
export async function renameSharedItem(item) {
  const itemType = resolveItemType(item);
  const itemId = resolveItemId(item);
  if (!itemType || !itemId) {
    showNotification("تعذّرت تغيير العنوان", "تعذّر تحديد المجلد أو العنصر المطلوب. حدّث الصفحة وحاول مرة أخرى.", "error");
    return false;
  }

  const currentTitle = item.title || item.name || "";
  const newName = await _prompt("أدخل الاسم الجديد:", currentTitle, { dismissOnBackdrop: false });
  if (!newName || !newName.trim()) return false;

  const res = await postAdminAction("rename-item", {
    itemType,
    itemId,
    newName,
  });
  if (!res) return false;

  const label = item.title || item.name || "العنصر";
  showNotification(
    "تم تغيير العنوان",
    `تم تغيير اسم "${label}" بنجاح`,
    "success",
  );
  await refreshSharedArea();
  return true;
}

/** Edit description/source for a shared quiz or lesson (description only for a published YouTube item). */
export function editSharedItemMetadata(item) {
  const itemType = resolveItemType(item);
  const itemId = resolveItemId(item);
  if (!["quiz", "lesson", "notebook", "youtube"].includes(itemType) || !itemId) {
    showNotification("تعذّر الوصف والمصدر", "تعذّر تحديد الامتحان أو الدرس أو الدفتر المطلوب.", "error");
    return;
  }
  openDescriptionSourceModal({
    title: item.title || "العنصر المحدد",
    description: item.description || item.meta?.description || "",
    source: item.source || item.meta?.source || "",
    showSource: itemType !== "youtube",
    descriptionMax: itemType === "youtube" ? 5000 : 1200,
    onSave: async ({ description, source }) => {
      const result = await postAdminAction("update-item-metadata", { itemType, itemId, description, ...(itemType === "youtube" ? {} : { source }) });
      if (!result) return false;
      await refreshSharedArea();
      return true;
    },
  });
}

// ── Delete / soft-delete (→ trash) ────────────────────────────────────────────

/**
 * Soft-deletes a shared item: quizzes go through the existing /api/delete-quiz
 * DELETE endpoint (which snapshots into trash_items); folders/courses go
 * through action=delete-folder / delete-course (which cascade the whole
 * subtree into one trash batch). All are fully reversible from the trash UI
 * until purged. Uses the plan's "سيُنقل … إلى سلة المهملات" confirmation
 * wording (no longer "لا يمكن التراجع").
 * @param {object} item
 * @returns {Promise<boolean>} true on success (refresh already triggered)
 */
export async function deleteSharedItem(item) {
  const itemType = resolveItemType(item);
  const itemId = resolveItemId(item);
  if (!itemType || !itemId) {
    showNotification("تعذّر الحذف", "تعذّر تحديد المجلد أو العنصر المطلوب. حدّث الصفحة وحاول مرة أخرى.", "error");
    return false;
  }

  const label = item.title || item.name || "العنصر";
  const copyByType = {
    quiz: `سيُنقل "${label}" إلى سلة المهملات ويمكن استعادته لاحقاً.`,
    lesson: `سيُنقل الدرس "${label}" إلى سلة المهملات ويمكن استعادته لاحقاً.`,
    notebook: `سيُنقل الدفتر "${label}" إلى سلة المهملات ويمكن استعادته لاحقاً.`,
    youtube: `سيُحذف "${label}" من المنصة نهائياً (لا يؤثر على الفيديو في يوتيوب).`,
    folder: `سيُنقل المجلد "${label}" وكل ما يحتويه إلى سلة المهملات ويمكن استعادتها لاحقاً.`,
    course: `سيُنقل المادة "${label}" وكل مجلداتها وامتحاناتها إلى سلة المهملات ويمكن استعادتها لاحقاً.`,
  };

  const confirmed = await _confirm(copyByType[itemType]);
  if (!confirmed) return false;

  if (itemType === "quiz") {
    // Reuse the existing server-validated quiz soft-delete endpoint.
    const { deleteQuizFromDatabase } = await import("./delete-quiz.js");
    const ok = await deleteQuizFromDatabase(item);
    if (!ok) return false;
  } else if (itemType === "youtube") {
    const res = await postAdminAction("unpublish-youtube", { id: itemId });
    if (!res) return false;
    showNotification("تم الحذف", `تم حذف "${label}" من المنصة.`, "success");
  } else if (itemType === "notebook") {
    const res = await postAdminAction("delete-notebook", { id: itemId });
    if (!res) return false;
    showNotification("تم النقل إلى سلة المهملات", `تم نقل "${label}" إلى سلة المهملات.`, "success");
  } else if (itemType === "lesson") {
    // Lessons are a leaf with no cascade of their own (see
    // handleDeleteLesson's header comment) — a direct action=delete-lesson
    // call, same { id } body shape as delete-folder/delete-course.
    const res = await postAdminAction("delete-lesson", { id: itemId });
    if (!res) return false;
    showNotification(
      "تم النقل إلى سلة المهملات",
      `تم نقل "${label}" إلى سلة المهملات.`,
      "success",
    );
  } else {
    const action = itemType === "folder" ? "delete-folder" : "delete-course";
    const res = await postAdminAction(action, { id: itemId });
    if (!res) return false;
    showNotification(
      "تم النقل إلى سلة المهملات",
      `تم نقل "${label}" إلى سلة المهملات.`,
      "success",
    );
  }

  await refreshSharedArea();
  return true;
}

/**
 * Persists the sort preference (field + direction) for a shared course or folder
 * via action=update-container-sort and refreshes the view.
 * @param {object} item - course or folder node
 * @param {"name"|"updated_at"|"created_at"|"type"|null} sortBy
 * @param {"asc"|"desc"|null} sortDir
 * @returns {Promise<boolean>}
 */
export async function updateContainerSort(item, sortBy, sortDir) {
  const itemType = resolveItemType(item);
  const itemId = resolveItemId(item);
  if ((itemType !== "course" && itemType !== "folder") || !itemId) {
    showNotification("تعذّر الترتيب", "تعذّر تحديد المجلد أو المادة المطلوبة. حدّث الصفحة وحاول مرة أخرى.", "error");
    return false;
  }

  const res = await postAdminAction("update-container-sort", {
    itemType,
    itemId,
    sortBy,
    sortDir,
  });
  if (!res) return false;

  item.sort_by = res.sortBy || null;
  item.sort_dir = res.sortDir || null;

  const msg = itemType === "course"
    ? "تم تحديث ترتيب العناصر داخل هذه المادة."
    : "تم تحديث ترتيب العناصر داخل هذا المجلد.";
  showNotification("تم حفظ الترتيب", msg, "success");
  await refreshSharedArea();
  return true;
}
// ── Move (shared MoveSource adapter) ──────────────────────────────────────────

/**
 * Fetches the fresh course/folder tree via the public (anon) Supabase read
 * path — the same read the manifest uses — so the move dialog lists every
 * valid destination, including courses/folders the current category view
 * doesn't render (e.g. a folder with no quizzes).
 * @returns {Promise<Array<{id, prefix, raw, parentId, title, icon}>|null>}
 */
async function fetchSharedDestinationNodes() {
  const supabase = await ensureSharedSupabaseClient();
  if (!supabase) return null;

  const [{ data: courses }, { data: folders }] = await Promise.all([
    supabase.from("courses").select("id, name, icon").order("name", { ascending: true }),
    supabase.from("folders").select("id, course_id, name, parent_folder_id").order("name", { ascending: true }),
  ]);
  if (!Array.isArray(courses) || !Array.isArray(folders)) return null;

  const nodes = [];

  // Courses are the depth-0 roots of the shared/admin tree.
  for (const course of courses) {
    nodes.push({
      id: `course:${course.id}`,
      prefix: "course",
      raw: course,
      parentId: null,
      title: course.name,
      icon: course.icon || "📚",
    });
  }

  const folderById = new Map(folders.map((f) => [f.id, f]));

  function folderParentId(folder) {
    if (folder.parent_folder_id) return `folder:${folder.parent_folder_id}`;
    return `course:${folder.course_id}`;
  }

  for (const folder of folders) {
    nodes.push({
      id: `folder:${folder.id}`,
      prefix: "folder",
      raw: folder,
      parentId: folderParentId(folder),
      title: folder.name,
      icon: folder.icon || "📁",
    });
  }

  return nodes;
}

/** True if `nodePrefix` is (transitively) under `ancestorPrefix`. */
function isFolderDescendant(nodesByPrefix, ancestorPrefix, nodePrefix) {
  let cursor = nodePrefix;
  const seen = new Set();
  while (cursor) {
    if (cursor === ancestorPrefix) return true;
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const node = nodesByPrefix.get(cursor);
    if (!node || node.parentId === null) break;
    cursor = node.parentId;
  }
  return false;
}

/**
 * Builds the MoveSource adapter (see move-to-dialog.js's interface doc) for
 * the shared Supabase-backed courses+folders tree, then opens the shared
 * dialog with it. Mirrors createLocalUserContentMoveSource() in
 * user-content-folders.js but for DB quizzes/folders.
 *
 * Courses are never move targets (they're top-level by construction — the
 * server enforces this via canPlaceItemServer), so this dialog has no root
 * row: every destination is a course or a folder.
 * @param {object} item - quiz entry or folder node
 */
export async function openSharedMoveToDialog(item) {
  const itemType = resolveItemType(item);
  const itemId = resolveItemId(item);
  if (!itemType || !itemId) {
    showNotification("تعذّر النقل", "تعذّر تحديد المجلد أو العنصر المطلوب. حدّث الصفحة وحاول مرة أخرى.", "error");
    return;
  }

  if (itemType === "course") {
    // Courses are top-level only — nowhere to move them to (mirrors the
    // localStorage lone-course guard in createLocalUserContentMoveSource).
    showNotification(
      "لا يمكن النقل",
      "المواد تبقى في المستوى الرئيسي دائماً ولا يمكن نقلها.",
      "warning",
    );
    return;
  }

  const nodes = await fetchSharedDestinationNodes();
  if (!nodes) {
    showNotification(
      "خطأ",
      "تعذّر تحميل قائمة الوجهات. حاول مرة أخرى.",
      "error",
    );
    return;
  }

  const destinationCourseId = itemType === "folder" ? item.course_id : item.courseId;
  if (["folder", "quiz", "lesson", "notebook", "youtube"].includes(itemType) && !destinationCourseId) {
    showNotification(
      "تعذّر النقل",
      "لم يتم العثور على المادة التي ينتمي إليها هذا العنصر. حدّث الصفحة وحاول مرة أخرى.",
      "error",
    );
    return;
  }

  const destinationNodes = ["folder", "quiz", "lesson", "notebook", "youtube"].includes(itemType)
    ? nodes.filter((node) =>
      node.prefix === "course"
        ? node.raw.id === destinationCourseId
        : node.raw.course_id === destinationCourseId)
    : nodes;

  const nodesByPrefix = new Map(destinationNodes.map((n) => [n.id, n]));
  const itemLabel = item.title || item.name
    ? `"${item.title || item.name}"`
    : "العنصر";

  // Current location of the moving item, for the "الموقع الحالي" badge.
  // quiz/lesson carry camelCase folderId/courseId (see the type-shape
  // comment above); folder rows carry the DB's own snake_case columns.
  const currentId =
    itemType === "quiz" || itemType === "lesson" || itemType === "notebook" || itemType === "youtube"
      ? item.folderId
        ? `folder:${item.folderId}`
        : item.courseId
          ? `course:${item.courseId}`
          : null
      : item.parent_folder_id
        ? `folder:${item.parent_folder_id}`
        : item.course_id
          ? `course:${item.course_id}`
          : null;

  const source = {
    itemLabel,
    rootLabel: null,
    includeRoot: false,
    showNotification,

    isCurrentDestination(nodeId) {
      return (nodeId || null) === currentId;
    },

    getNodes() {
      return destinationNodes.map((n) => ({
        id: n.id,
        parentId: n.parentId,
        title: n.title,
        icon: n.icon,
      }));
    },

    getDisabledReason(nodeId) {
      if (itemType === "quiz" || itemType === "youtube") return null; // any course/folder is a valid quiz destination

      // Folder moves: exclude the folder itself and its own subtree (cycle).
      const selfId = `folder:${itemId}`;
      if (nodeId === selfId) return "لا يمكن نقل مجلد إلى نفسه.";
      if (isFolderDescendant(nodesByPrefix, selfId, nodeId)) {
        return "لا يمكن نقل مجلد إلى داخل نفسه أو أحد مجلداته الفرعية.";
      }
      return null;
    },

    isFullyBlocked(nodeId) {
      if (itemType !== "folder") return false;
      const selfId = `folder:${itemId}`;
      return nodeId === selfId || isFolderDescendant(nodesByPrefix, selfId, nodeId);
    },

    async moveTo(nodeId) {
      const targetNode = nodesByPrefix.get(nodeId);
      if (!targetNode) return { moved: 0, blocked: 1 };

      // Server contract: { itemType, itemId, targetFolderId?, targetCourseId }
      const targetCourseId =
        targetNode.prefix === "course"
          ? targetNode.raw.id
          : targetNode.raw.course_id;
      const targetFolderId = targetNode.prefix === "folder" ? targetNode.raw.id : null;

      const res = await postAdminAction("move-item", {
        itemType,
        itemId,
        targetFolderId,
        targetCourseId,
      });
      return res ? { moved: 1, blocked: 0 } : { moved: 0, blocked: 1 };
    },

    async onMoved() {
      await refreshSharedArea();
    },
  };

  openMoveToDialogWithSource(source);
}

/**
 * «نقل» for several items at once (one move-items call). `items` all live in the same course/folder
 * view, so the destinations are that course's tree, like the single-item dialog. The server result
 * is summarised in Arabic (how many moved, and why the others did not); the dialog's own generic
 * notifications are replaced by that summary.
 * @param {object[]} items manifest items (quiz / folder / lesson / notebook / youtube)
 * @param {{onDone?: () => void}} [opts]
 */
const BULK_DELETE_ACTIONS = { youtube: "unpublish-youtube", notebook: "delete-notebook", lesson: "delete-lesson", folder: "delete-folder" };

/**
 * Bulk delete with one confirmation. Quizzes, lessons, notebooks and folders go to the trash;
 * published YouTube items are removed from the platform (as the single delete does). Courses are skipped.
 */
export async function deleteSharedItems(items, { onDone } = {}) {
  const typed = (items || [])
    .map((item) => ({ item, itemType: resolveItemType(item), itemId: resolveItemId(item) }))
    .filter((t) => t.itemType && t.itemType !== "course" && t.itemId);
  if (!typed.length) {
    showNotification("تعذّر الحذف", "لا توجد عناصر قابلة للحذف في التحديد.", "error");
    return false;
  }
  const yt = typed.filter((t) => t.itemType === "youtube").length;
  const trash = typed.length - yt;
  const lines = [`سيتم حذف ${typed.length} عنصر.`];
  if (trash) lines.push(`${trash} منها ستُنقل إلى سلة المهملات ويمكن استعادتها لاحقاً.`);
  if (yt) lines.push(`${yt} من عناصر يوتيوب ستُحذف من المنصة نهائياً (لا يؤثر على الفيديو في يوتيوب).`);
  if (typed.some((t) => t.itemType === "folder")) lines.push("المجلدات تُحذف مع كل ما تحتويه.");
  if (!(await _confirm(lines.join(" ")))) return false;

  let ok = 0;
  const failed = [];
  for (const t of typed) {
    const label = t.item.title || t.item.name || "عنصر";
    let done = false;
    try {
      if (t.itemType === "quiz") {
        const { deleteQuizFromDatabase } = await import("./delete-quiz.js");
        done = await deleteQuizFromDatabase(t.item, { quiet: true });
      } else {
        done = Boolean(await postAdminAction(BULK_DELETE_ACTIONS[t.itemType], { id: t.itemId }));
      }
    } catch (err) {
      console.error("[admin] bulk delete item failed", err);
    }
    if (done) ok += 1; else failed.push(label);
  }
  const failedText = failed.length ? ` • تعذّر حذف ${failed.length}: ${failed.slice(0, 3).join("، ")}${failed.length > 3 ? "…" : ""}` : "";
  showNotification(failed.length ? "اكتمل الحذف جزئياً" : "تم الحذف", `تم حذف ${ok} من ${typed.length}${failedText}`, failed.length ? "warning" : "success", 8);
  if (ok > 0) {
    onDone?.();
    await refreshSharedArea();
  }
  return ok > 0;
}

export async function openSharedBulkMoveDialog(items, { onDone } = {}) {
  const typed = (items || [])
    .map((item) => ({ item, itemType: resolveItemType(item), itemId: resolveItemId(item) }))
    .filter((t) => t.itemType && t.itemType !== "course" && t.itemId);
  if (!typed.length) {
    showNotification("تعذّر النقل", "لا توجد عناصر قابلة للنقل في التحديد.", "error");
    return;
  }
  const courseIdOf = (t) => (t.itemType === "folder" ? t.item.course_id : t.item.courseId);
  const destinationCourseId = courseIdOf(typed[0]);
  if (!destinationCourseId || typed.some((t) => courseIdOf(t) !== destinationCourseId)) {
    showNotification("تعذّر النقل", "العناصر المحددة ليست من المادة نفسها. حدّث الصفحة وحاول مرة أخرى.", "error");
    return;
  }
  const nodes = await fetchSharedDestinationNodes();
  if (!nodes) {
    showNotification("خطأ", "تعذّر تحميل قائمة الوجهات. حاول مرة أخرى.", "error");
    return;
  }
  const destinationNodes = nodes.filter((node) =>
    node.prefix === "course" ? node.raw.id === destinationCourseId : node.raw.course_id === destinationCourseId);
  const nodesByPrefix = new Map(destinationNodes.map((n) => [n.id, n]));
  const movingFolders = typed.filter((t) => t.itemType === "folder").map((t) => `folder:${t.itemId}`);
  const first = typed[0].item;
  const currentId = first.folderId || first.parent_folder_id
    ? `folder:${first.folderId || first.parent_folder_id}`
    : `course:${destinationCourseId}`;

  let summary = null;
  const source = {
    itemLabel: `${typed.length} عنصر`,
    rootLabel: null,
    includeRoot: false,
    // The dialog announces its own generic result; show the detailed summary instead (once).
    showNotification(title, message, type) {
      if (summary) {
        const s = summary;
        summary = null;
        showNotification(s.title, s.message, s.type, 10);
      } else {
        showNotification(title, message, type);
      }
    },
    isCurrentDestination(nodeId) { return (nodeId || null) === currentId; },
    getNodes() { return destinationNodes.map((n) => ({ id: n.id, parentId: n.parentId, title: n.title, icon: n.icon })); },
    getDisabledReason(nodeId) {
      if (movingFolders.includes(nodeId)) return "لا يمكن نقل مجلد إلى نفسه.";
      if (movingFolders.some((f) => isFolderDescendant(nodesByPrefix, f, nodeId))) return "لا يمكن نقل مجلد إلى داخل نفسه أو أحد مجلداته الفرعية.";
      return null;
    },
    isFullyBlocked(nodeId) {
      return movingFolders.includes(nodeId) || movingFolders.some((f) => isFolderDescendant(nodesByPrefix, f, nodeId));
    },
    async moveTo(nodeId) {
      const target = nodesByPrefix.get(nodeId);
      if (!target) return { moved: 0, blocked: typed.length };
      const res = await postAdminAction("move-items", {
        items: typed.map((t) => ({ itemType: t.itemType, itemId: t.itemId })),
        targetCourseId: target.prefix === "course" ? target.raw.id : target.raw.course_id,
        targetFolderId: target.prefix === "folder" ? target.raw.id : null,
      });
      if (!res) return { moved: 0, blocked: 0, saveFailed: true };
      summary = summarizeMoveResults(res.results);
      // Everything is reported by the summary, so the dialog gets no separate "blocked" count.
      return { moved: summary.moved, blocked: summary.moved ? 0 : summary.failed };
    },
    async onMoved() {
      onDone?.();
      await refreshSharedArea();
    },
  };
  openMoveToDialogWithSource(source);
}
