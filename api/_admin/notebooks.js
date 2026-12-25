// Notebook authoring handlers (list/get/create/update/delete).
import crypto from "crypto";
import { notifySearchEngines } from "../_seoNotify.js";
import { notebookUrl } from "../_urls.js";
import { isAuthorizedForItem, getTrashRetentionDays, computeExpiresAt } from "../_trash.js";
import { canPlaceItemServer, validateItemName, hasNotebookNameCollision } from "../_itemActions.js";
import {
  validateNotebookContent,
  validateNotebookDescription,
  validateNotebookSource,
  validateNotebookRuntime,
} from "../_validateNotebook.js";
import { notifyUpload } from "../_notifications.js";
import {
  fetchItemForAuth,
  validateLessonPlacement,
  LESSON_SLUG_RE,
  UUID_SHAPE_RE,
} from "./shared.js";

async function validateNotebookSlug(supabase, rawSlug, excludeId = null) {
  if (typeof rawSlug !== "string" || !rawSlug.trim()) return { ok: true, slug: null };
  const slug = rawSlug.trim().toLowerCase();
  if (slug.length > 80) return { ok: false, error: "الرابط المختصر طويل جدًا (الحد 80 حرفًا)." };
  if (UUID_SHAPE_RE.test(slug) || !LESSON_SLUG_RE.test(slug)) {
    return { ok: false, error: "الرابط المختصر يجب أن يتكون من حروف وأرقام وشرطات فقط." };
  }
  let query = supabase.from("notebooks").select("id").eq("slug", slug).limit(1);
  if (excludeId) query = query.neq("id", excludeId);
  const { data } = await query;
  if (data && data.length > 0) return { ok: false, error: "هذا الرابط المختصر مستخدم لدفتر آخر." };
  return { ok: true, slug };
}

export async function handleCreateNotebook(req, res, adminPayload, adminId, supabase) {
  const { title, runtime, content, description = "", source = "", courseId, folderId = null, slug = null } = req.body || {};

  const nameCheck = validateItemName(title);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });
  if (!courseId) return res.status(400).json({ error: "المادة مطلوبة." });

  const placement = canPlaceItemServer("notebook", folderId);
  if (!placement.ok) return res.status(400).json({ error: placement.error });

  const destinationCheck = await validateLessonPlacement(supabase, courseId, folderId);
  if (!destinationCheck.ok) return res.status(404).json({ error: destinationCheck.error });

  let cleanRuntime;
  let cleanContent;
  let cleanDescription;
  let cleanSource;
  try {
    cleanRuntime = validateNotebookRuntime(runtime);
    cleanContent = validateNotebookContent(content);
    cleanDescription = validateNotebookDescription(description);
    cleanSource = validateNotebookSource(source);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  // Creating content in a course requires the same authority as editing it.
  const { data: course } = await supabase.from("courses").select("education_type").eq("id", courseId).maybeSingle();
  // Same scope rule as upload-quiz.js: scoped admins may only create in their scopes.
  if (!adminPayload.isOwner && adminPayload.allowed_scopes && !adminPayload.allowed_scopes.includes(course?.education_type)) {
    return res.status(403).json({ error: "ليس لديك صلاحية لإضافة دفتر في هذه المادة." });
  }

  const collision = await hasNotebookNameCollision(supabase, { courseId, folderId, title: nameCheck.clean });
  if (collision) return res.status(400).json({ error: "يوجد دفتر آخر بهذا الاسم في هذا المكان." });

  const slugCheck = await validateNotebookSlug(supabase, slug);
  if (!slugCheck.ok) return res.status(400).json({ error: slugCheck.error });

  const insertRow = {
    title: nameCheck.clean,
    description: cleanDescription || null,
    source: cleanSource || null,
    runtime: cleanRuntime,
    content: cleanContent,
    course_id: courseId,
    folder_id: folderId,
    slug: slugCheck.slug,
    created_by: adminId,
  };

  const { data, error } = await supabase.from("notebooks").insert(insertRow).select("id, slug").maybeSingle();
  if (error) {
    if (error.code === "23505") return res.status(400).json({ error: "هذا الرابط المختصر مستخدم لدفتر آخر." });
    console.error("[admin:create-notebook] failed:", error.message);
    return res.status(500).json({ error: "فشل إنشاء الدفتر." });
  }

  notifySearchEngines({ add: [notebookUrl(data.slug || data.id)], reason: "create-notebook" });
  await notifyUpload(supabase, adminId, "notebook", { title: insertRow.title, href: `/notebook/${data.slug || data.id}`, courseKey: courseId });
  return res.status(200).json({ success: true, id: data.id });
}

export async function handleUpdateNotebook(req, res, adminPayload, adminId, supabase) {
  const { id, title, runtime, content, description, source, slug } = req.body || {};
  if (!id) return res.status(400).json({ error: "معرف الدفتر مطلوب." });

  const nameCheck = validateItemName(title);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });

  const fetched = await fetchItemForAuth(supabase, "notebook", id);
  if (!fetched) return res.status(404).json({ error: "الدفتر غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لتعديل هذا الدفتر." });
  }

  let cleanRuntime;
  let cleanContent;
  let cleanDescription;
  let cleanSource;
  try {
    cleanRuntime = validateNotebookRuntime(runtime);
    cleanContent = validateNotebookContent(content);
    if (description !== undefined) cleanDescription = validateNotebookDescription(description);
    if (source !== undefined) cleanSource = validateNotebookSource(source);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  const collision = await hasNotebookNameCollision(supabase, {
    courseId: fetched.row.course_id,
    folderId: fetched.row.folder_id,
    title: nameCheck.clean,
    excludeId: id,
  });
  if (collision) return res.status(400).json({ error: "يوجد دفتر آخر بهذا الاسم في نفس المكان." });

  const updates = {
    title: nameCheck.clean,
    runtime: cleanRuntime,
    content: cleanContent,
    updated_at: new Date().toISOString(),
  };
  if (cleanDescription !== undefined) updates.description = cleanDescription || null;
  if (cleanSource !== undefined) updates.source = cleanSource || null;
  if (typeof slug === "string") {
    const slugCheck = await validateNotebookSlug(supabase, slug, id);
    if (!slugCheck.ok) return res.status(400).json({ error: slugCheck.error });
    updates.slug = slugCheck.slug;
  }

  const { error } = await supabase.from("notebooks").update(updates).eq("id", id);
  if (error) {
    if (error.code === "23505") return res.status(400).json({ error: "هذا الرابط المختصر مستخدم لدفتر آخر." });
    console.error("[admin:update-notebook] failed:", error.message);
    return res.status(500).json({ error: "فشل حفظ التعديلات." });
  }

  const finalSlug = updates.slug !== undefined ? updates.slug : fetched.row.slug;
  notifySearchEngines({ add: [notebookUrl(finalSlug || id)], reason: "update-notebook" });
  return res.status(200).json({ success: true, id });
}

export async function handleDeleteNotebook(req, res, adminPayload, adminId, supabase) {
  const { id } = req.body || {};
  if (!id) return res.status(400).json({ error: "معرف الدفتر مطلوب." });

  const fetched = await fetchItemForAuth(supabase, "notebook", id);
  if (!fetched) return res.status(404).json({ error: "الدفتر غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لحذف هذا الدفتر." });
  }

  const retentionDays = await getTrashRetentionDays(supabase);
  const expiresAt = computeExpiresAt(retentionDays);

  // The snapshot is the notebooks row as read (minus the joined `courses`
  // helper object fetchItemForAuth adds), so restore re-inserts it verbatim.
  const { courses: _courses, ...snapshot } = fetched.row;
  const { error: insertErr } = await supabase.from("trash_items").insert({
    item_type: "notebook",
    original_id: snapshot.id,
    snapshot,
    parent_folder_id: snapshot.folder_id,
    course_id: snapshot.course_id,
    education_type: fetched.educationType,
    batch_id: crypto.randomUUID(),
    deleted_by: adminId,
    expires_at: expiresAt,
  });
  if (insertErr) {
    console.error("[admin:delete-notebook] trash insert failed:", insertErr.message);
    return res.status(500).json({ error: "فشل نقل الدفتر إلى سلة المهملات." });
  }

  const { error: deleteErr } = await supabase.from("notebooks").delete().eq("id", id);
  if (deleteErr) {
    console.error("[admin:delete-notebook] delete failed:", deleteErr.message);
    return res.status(500).json({ error: "فشل حذف الدفتر بعد نقله لسلة المهملات." });
  }

  notifySearchEngines({ remove: [notebookUrl(fetched.row.slug || id)], reason: "delete-notebook" });
  return res.status(200).json({ success: true, trashed: true });
}

export async function handleListNotebooks(req, res, adminPayload, adminId, supabase) {
  const { data, error } = await supabase
    .from("notebooks")
    .select("id, slug, title, description, source, runtime, content, course_id, folder_id, sort_order, created_at, updated_at, created_by, courses:course_id(education_type)")
    .order("updated_at", { ascending: false });
  if (error) {
    console.error("[admin:list-notebooks] failed:", error.message);
    return res.status(500).json({ error: "فشل تحميل الدفاتر." });
  }
  // Same scoping as the rest of item management: developers see everything,
  // others only what they created or what falls within their scopes.
  const rows = (data || [])
    .filter((row) => isAuthorizedForItem(adminPayload, adminId, { creatorId: row.created_by, educationType: row.courses?.education_type || null }))
    .map(({ courses: _courses, ...row }) => row);
  return res.status(200).json({ notebooks: rows });
}

export async function handleGetNotebook(req, res, adminPayload, adminId, supabase) {
  const id = req.body?.id;
  if (!id) return res.status(400).json({ error: "معرف الدفتر مطلوب." });
  const fetched = await fetchItemForAuth(supabase, "notebook", id);
  if (!fetched) return res.status(404).json({ error: "الدفتر غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لعرض هذا الدفتر." });
  }
  const { courses: _courses, ...row } = fetched.row;
  return res.status(200).json({ notebook: row });
}

