// Lesson authoring handlers (list/get/create/update/set-video/delete).
import crypto from "crypto";
import { notifySearchEngines } from "../_seoNotify.js";
import { lessonUrl } from "../_urls.js";
import { applyLessonVideoBlocks } from "../_lessonVideo.js";
import { parseYoutubeInput, canonicalWatchUrl } from "../../scripts/lib/youtube-rules.js";
import { isAuthorizedForItem, getTrashRetentionDays, computeExpiresAt } from "../_trash.js";
import { canPlaceItemServer, validateItemName, hasLessonNameCollision } from "../_itemActions.js";
import {
  validateLessonContent,
  validateLessonDescription,
  validateLessonSource,
  validateLessonPasswordHash,
  collectLessonReferenceIds,
} from "../_validateLesson.js";
import { notifyUpload } from "../_notifications.js";
import {
  auditAs,
  fetchItemForAuth,
  validateLessonPlacement,
  LESSON_SLUG_RE,
  UUID_SHAPE_RE,
  UUID_RE,
  isPlainObjectLoose,
  hashLessonPasswordDigest,
  stripLessonSecrets,
} from "./shared.js";

async function validateLessonSlug(supabase, rawSlug, excludeId = null) {
  if (typeof rawSlug !== "string" || !rawSlug.trim()) return { ok: true, slug: null };
  const slug = rawSlug.trim().toLowerCase();
  if (slug.length > 80) return { ok: false, error: "الرابط المختصر طويل جدًا (الحد 80 حرفًا)." };
  if (UUID_SHAPE_RE.test(slug) || !LESSON_SLUG_RE.test(slug)) {
    return { ok: false, error: "الرابط المختصر يجب أن يتكون من حروف وأرقام وشرطات فقط." };
  }
  let query = supabase.from("lessons").select("id").eq("slug", slug).limit(1);
  if (excludeId) query = query.neq("id", excludeId);
  const { data } = await query;
  if (data && data.length > 0) return { ok: false, error: "هذا الرابط المختصر مستخدم لدرس آخر." };
  return { ok: true, slug };
}

async function validateLessonReferenceGraph(supabase, rootId, rootContent) {
  const queue = [{ id: rootId, content: rootContent, path: [rootId] }];
  const visited = new Set([rootId]);

  while (queue.length) {
    const batch = queue.splice(0, 25);
    const requested = new Set();
    for (const node of batch) {
      for (const refId of collectLessonReferenceIds(node.content)) {
        if (!UUID_RE.test(refId)) {
          throw new Error("لا يمكن نشر رابط درس غير منشور داخل درس منشور.");
        }
        if (node.path.includes(refId)) {
          throw new Error("لا يمكن للدرس أن يحتوي على نفسه أو سلسلة مرجعية تؤدي إليه.");
        }
        requested.add(refId);
      }
    }
    if (!requested.size) continue;

    const ids = [...requested];
    const { data, error } = await supabase
      .from("lessons")
      .select("id, content")
      .in("id", ids);
    if (error) throw new Error("تعذر التحقق من روابط الدروس المرتبطة.");

    const byId = new Map((data || []).map((row) => [row.id, row]));
    for (const node of batch) {
      for (const refId of collectLessonReferenceIds(node.content)) {
        const target = byId.get(refId);
        if (!target || visited.has(refId)) continue;
        visited.add(refId);
        queue.push({ id: refId, content: target.content, path: [...node.path, refId] });
      }
    }
  }
}

export async function handleCreateLesson(req, res, adminPayload, adminId, supabase) {
  const { title, content, description = "", source = "", courseId, folderId = null, slug = null, readerPrefsDefault = null, passwordHash = "" } = req.body || {};

  const nameCheck = validateItemName(title);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });
  if (!courseId) return res.status(400).json({ error: "المادة مطلوبة." });

  const placement = canPlaceItemServer("lesson", folderId);
  if (!placement.ok) return res.status(400).json({ error: placement.error });

  const destinationCheck = await validateLessonPlacement(supabase, courseId, folderId);
  if (!destinationCheck.ok) return res.status(404).json({ error: destinationCheck.error });

  let cleanContent;
  try {
    cleanContent = validateLessonContent(content);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  let cleanDescription = "";
  let cleanSource = "";
  let cleanPassword = "";
  try {
    cleanDescription = validateLessonDescription(description);
    cleanSource = validateLessonSource(source);
    cleanPassword = validateLessonPasswordHash(passwordHash);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  const collision = await hasLessonNameCollision(supabase, {
    courseId,
    folderId,
    title: nameCheck.clean,
  });
  if (collision) {
    return res.status(400).json({ error: "يوجد درس آخر بهذا الاسم في هذا المكان." });
  }

  const slugCheck = await validateLessonSlug(supabase, slug);
  if (!slugCheck.ok) return res.status(400).json({ error: slugCheck.error });

  const insertRow = {
    title: nameCheck.clean,
    description: cleanDescription || null,
    source: cleanSource || null,
    content: cleanContent,
    password_hash: cleanPassword ? hashLessonPasswordDigest(cleanPassword) : null,
    course_id: courseId,
    folder_id: folderId,
    slug: slugCheck.slug,
    reader_prefs_default: isPlainObjectLoose(readerPrefsDefault) ? readerPrefsDefault : null,
    created_by: adminId,
  };

  const { data, error } = await supabase.from("lessons").insert(insertRow).select("id, slug").maybeSingle();
  if (error) {
    if (error.code === "23505") return res.status(400).json({ error: "هذا الرابط المختصر مستخدم لدرس آخر." });
    console.error("[admin:create-lesson] failed:", error.message);
    return res.status(500).json({ error: "فشل إنشاء الدرس." });
  }

  try {
    await validateLessonReferenceGraph(supabase, data.id, cleanContent);
  } catch (e) {
    await supabase.from("lessons").delete().eq("id", data.id);
    return res.status(400).json({ error: e.message });
  }

  notifySearchEngines({ add: [lessonUrl(data.slug || data.id)], reason: "create-lesson" });
  await notifyUpload(supabase, adminId, "lesson", { title: insertRow.title, href: `/lesson/${data.slug || data.id}`, courseKey: courseId });

  return res.status(200).json({ success: true, id: data.id, passwordProtected: Boolean(insertRow.password_hash) });
}

export async function handleUpdateLesson(req, res, adminPayload, adminId, supabase) {
  const { id, title, content, description, source, slug, readerPrefsDefault, passwordHash, clearPassword = false } = req.body || {};
  if (!id) return res.status(400).json({ error: "معرف الدرس مطلوب." });

  const nameCheck = validateItemName(title);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });

  const fetched = await fetchItemForAuth(supabase, "lesson", id);
  if (!fetched) return res.status(404).json({ error: "الدرس غير موجود." });

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لتعديل هذا الدرس." });
  }

  let cleanContent;
  try {
    cleanContent = validateLessonContent(content);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  let cleanDescription;
  let cleanSource;
  let cleanPassword = "";
  try {
    if (description !== undefined) cleanDescription = validateLessonDescription(description);
    if (source !== undefined) cleanSource = validateLessonSource(source);
    if (passwordHash !== undefined && passwordHash !== "") cleanPassword = validateLessonPasswordHash(passwordHash);
    if (clearPassword && passwordHash === undefined) cleanPassword = "";
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  try {
    await validateLessonReferenceGraph(supabase, id, cleanContent);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  const collision = await hasLessonNameCollision(supabase, {
    courseId: fetched.row.course_id,
    folderId: fetched.row.folder_id,
    title: nameCheck.clean,
    excludeId: id,
  });
  if (collision) {
    return res.status(400).json({ error: "يوجد درس آخر بهذا الاسم في نفس المكان." });
  }

  const updates = {
    title: nameCheck.clean,
    content: cleanContent,
    updated_at: new Date().toISOString(),
  };
  if (cleanDescription !== undefined) updates.description = cleanDescription || null;
  if (cleanSource !== undefined) updates.source = cleanSource || null;
  if (cleanPassword) updates.password_hash = hashLessonPasswordDigest(cleanPassword);
  else if (clearPassword && passwordHash === undefined) updates.password_hash = null;
  if (typeof slug === "string") {
    const slugCheck = await validateLessonSlug(supabase, slug, id);
    if (!slugCheck.ok) return res.status(400).json({ error: slugCheck.error });
    updates.slug = slugCheck.slug;
  }
  if (readerPrefsDefault !== undefined) {
    updates.reader_prefs_default = isPlainObjectLoose(readerPrefsDefault) ? readerPrefsDefault : null;
  }

  const { error } = await supabase.from("lessons").update(updates).eq("id", id);
  if (error) {
    if (error.code === "23505") return res.status(400).json({ error: "هذا الرابط المختصر مستخدم لدرس آخر." });
    console.error("[admin:update-lesson] failed:", error.message);
    return res.status(500).json({ error: "فشل حفظ التعديلات." });
  }

  const finalSlug = updates.slug !== undefined ? updates.slug : fetched.row.slug;
  notifySearchEngines({ add: [lessonUrl(finalSlug || id)], reason: "update-lesson" });

  return res.status(200).json({ success: true, id });
}

export async function handleSetLessonVideo(req, res, adminPayload, adminId, supabase) {
  const { id, url, info = false, top = false, bottom = false, remove = false } = req.body || {};
  if (!UUID_SHAPE_RE.test(String(id || ""))) return res.status(400).json({ error: "معرف الدرس مطلوب." });

  let videoUrl = "";
  if (!remove) {
    const parsed = parseYoutubeInput(url);
    if (parsed.kind !== "video") return res.status(400).json({ error: "رابط فيديو يوتيوب غير صالح." });
    if (!info && !top && !bottom) return res.status(400).json({ error: "اختر مكاناً واحداً على الأقل لإضافة الفيديو." });
    videoUrl = canonicalWatchUrl(parsed.videoId);
  }

  const fetched = await fetchItemForAuth(supabase, "lesson", id);
  if (!fetched) return res.status(404).json({ error: "الدرس غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لتعديل هذا الدرس." });
  }

  const updates = {
    youtube_url: !remove && info ? videoUrl : null,
    updated_at: new Date().toISOString(),
  };
  const current = fetched.row.content;
  const next = applyLessonVideoBlocks(current, { url: videoUrl, top: Boolean(top), bottom: Boolean(bottom) });
  if (JSON.stringify(next) !== JSON.stringify(current)) {
    try {
      updates.content = validateLessonContent(next);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
  }

  const { error } = await supabase.from("lessons").update(updates).eq("id", id);
  if (error) {
    console.error("[admin:set-lesson-video] failed:", error.message);
    return res.status(500).json({ error: "فشل حفظ فيديو الدرس." });
  }
  await auditAs(supabase, adminPayload, {
    action: remove ? "lesson_video_remove" : "lesson_video_set",
    target: id,
    meta: remove ? {} : { url: videoUrl, info: Boolean(info), top: Boolean(top), bottom: Boolean(bottom) },
  }, adminId);
  notifySearchEngines({ add: [lessonUrl(fetched.row.slug || id)], reason: "set-lesson-video" });
  return res.status(200).json({ success: true, id, youtubeUrl: updates.youtube_url });
}

export async function handleDeleteLesson(req, res, adminPayload, adminId, supabase) {
  const { id } = req.body || {};
  if (!id) return res.status(400).json({ error: "معرف الدرس مطلوب." });

  const fetched = await fetchItemForAuth(supabase, "lesson", id);
  if (!fetched) return res.status(404).json({ error: "الدرس غير موجود." });

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لحذف هذا الدرس." });
  }

  const retentionDays = await getTrashRetentionDays(supabase);
  const expiresAt = computeExpiresAt(retentionDays);

  const { error: insertErr } = await supabase.from("trash_items").insert({
    item_type: "lesson",
    original_id: fetched.row.id,
    snapshot: fetched.row,
    parent_folder_id: fetched.row.folder_id,
    course_id: fetched.row.course_id,
    education_type: fetched.educationType,
    batch_id: crypto.randomUUID(),
    deleted_by: adminId,
    expires_at: expiresAt,
  });
  if (insertErr) {
    console.error("[admin:delete-lesson] trash insert failed:", insertErr.message);
    return res.status(500).json({ error: "فشل نقل الدرس إلى سلة المهملات." });
  }

  const { error: deleteErr } = await supabase.from("lessons").delete().eq("id", id);
  if (deleteErr) {
    console.error("[admin:delete-lesson] delete failed:", deleteErr.message);
    return res.status(500).json({ error: "فشل حذف الدرس بعد نقله لسلة المهملات." });
  }

  // No delete verb in the IndexNow-style protocol this project uses (see
  // handleDeleteTree's matching comment) — the sitemap/feed/llms-full
  // simply stop listing this URL once the catalog is regenerated.
  notifySearchEngines({ remove: [lessonUrl(fetched.row.slug || id)], reason: "delete-lesson" });

  return res.status(200).json({ success: true, trashed: true });
}

export async function handleListLessons(req, res, adminPayload, adminId, supabase) {
  const { data, error } = await supabase
    .from("lessons")
    .select("id, slug, title, description, source, content, reader_prefs_default, course_id, folder_id, created_at, updated_at, password_hash, created_by")
    .order("updated_at", { ascending: false });
  if (error) {
    console.error("[admin:list-lessons] failed:", error.message);
    return res.status(500).json({ error: "فشل تحميل الدروس." });
  }
  return res.status(200).json({ lessons: (data || []).map(stripLessonSecrets) });
}

export async function handleGetLesson(req, res, adminPayload, adminId, supabase) {
  const id = req.body?.id;
  if (!id) return res.status(400).json({ error: "معرف الدرس مطلوب." });
  const fetched = await fetchItemForAuth(supabase, "lesson", id);
  if (!fetched) return res.status(404).json({ error: "الدرس غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لعرض هذا الدرس." });
  }
  return res.status(200).json({ lesson: stripLessonSecrets(fetched.row) });
}

