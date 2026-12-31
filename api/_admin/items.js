// Shared item move/rename/metadata handlers and quiz editor read/update handlers.
import crypto from "crypto";
import { notifySearchEngines } from "../_seoNotify.js";
import { toSlug, absUrl, quizUrl, lessonUrl, notebookUrl } from "../_urls.js";
import { isAuthorizedForItem, collectCascadeItems } from "../_trash.js";
import { cleanYoutubeDescription } from "../_youtubeRefresh.js";
import { canPlaceItemServer, validateItemName, hasQuizNameCollision, hasLessonNameCollision, hasNotebookNameCollision } from "../_itemActions.js";
import { validateQuizPayload, computeStats } from "../_validateQuiz.js";
import { validateLessonDescription, validateLessonSource } from "../_validateLesson.js";
import { auditAs, fetchItemForAuth } from "./shared.js";

const MOVE_ITEMS_MAX = 50;

export async function moveOneItem(supabase, adminPayload, adminId, { itemType, itemId, targetFolderId = null, targetCourseId }, ctx = {}) {

  if (!itemType || !itemId || !targetCourseId) {
    return { status: 400, error: "بيانات النقل غير مكتملة." };
  }
  if (itemType !== "quiz" && itemType !== "folder" && itemType !== "lesson" && itemType !== "notebook" && itemType !== "youtube") {
    return { status: 400, error: "لا يمكن نقل هذا النوع من العناصر." };
  }

  const placement = canPlaceItemServer(itemType, targetFolderId);
  if (!placement.ok) return { status: 400, error: placement.error };

  const fetched = await fetchItemForAuth(supabase, itemType, itemId);
  if (!fetched) return { status: 404, error: "العنصر غير موجود." };

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return { status: 403, error: "ليس لديك صلاحية لنقل هذا العنصر." };
  }

  // Confirm the destination actually exists and belongs to the target course
  // (prevents moving a quiz "into" a folder that lives in a different course
  // than targetCourseId claims, which would corrupt the tree).
  const destinations = ctx.destinations || new Map();
  const lookupDestination = async (key, run) => {
    if (!destinations.has(key)) destinations.set(key, await run());
    return destinations.get(key);
  };
  const targetCourse = await lookupDestination(`course:${targetCourseId}`, async () =>
    (await supabase.from("courses").select("id").eq("id", targetCourseId).maybeSingle()).data);
  if (!targetCourse) return { status: 404, error: "المادة الوجهة غير موجودة." };

  if (targetFolderId) {
    const targetFolder = await lookupDestination(`folder:${targetFolderId}`, async () =>
      (await supabase.from("folders").select("id, course_id").eq("id", targetFolderId).maybeSingle()).data);
    if (!targetFolder) return { status: 404, error: "المجلد الوجهة غير موجود." };
    if (targetFolder.course_id !== targetCourseId) {
      return { status: 400, error: "المجلد الوجهة لا ينتمي إلى المادة المحددة." };
    }
  }

  // Prevent moving a folder into its own descendant (would create a cycle).
  if (itemType === "folder" && targetFolderId) {
    let cursor = targetFolderId;
    const seen = new Set();
    while (cursor) {
      if (cursor === itemId) {
        return { status: 400, error: "لا يمكن نقل مجلد إلى داخل نفسه أو أحد مجلداته الفرعية." };
      }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const { data: parent } = await supabase.from("folders").select("parent_folder_id").eq("id", cursor).maybeSingle();
      cursor = parent?.parent_folder_id || null;
    }
  }

  if (itemType === "quiz") {
    const collision = await hasQuizNameCollision(supabase, {
      courseId: targetCourseId,
      folderId: targetFolderId,
      title: fetched.row.title,
      excludeId: itemId,
    });
    if (collision) {
      return { status: 400, error: "يوجد امتحان آخر بهذا الاسم في المكان الوجهة." };
    }
  }
  if (itemType === "lesson") {
    const collision = await hasLessonNameCollision(supabase, {
      courseId: targetCourseId,
      folderId: targetFolderId,
      title: fetched.row.title,
      excludeId: itemId,
    });
    if (collision) {
      return { status: 400, error: "يوجد درس آخر بهذا الاسم في المكان الوجهة." };
    }
  }

  if (itemType === "notebook") {
    const collision = await hasNotebookNameCollision(supabase, {
      courseId: targetCourseId,
      folderId: targetFolderId,
      title: fetched.row.title,
      excludeId: itemId,
    });
    if (collision) {
      return { status: 400, error: "يوجد دفتر آخر بهذا الاسم في المكان الوجهة." };
    }
  }

  const table = itemType === "quiz" ? "quizzes" : itemType === "lesson" ? "lessons" : itemType === "notebook" ? "notebooks" : itemType === "youtube" ? "youtube_public" : "folders";
  const updates =
    itemType === "folder"
      ? { course_id: targetCourseId, parent_folder_id: targetFolderId }
      : { course_id: targetCourseId, folder_id: targetFolderId };

  const { error } = await supabase.from(table).update(updates).eq("id", itemId);
  if (error) {
    // 23505 = unique_violation: folders_unique_name_per_parent (see
    // supabase/migrations/20260901195646_courses_and_folders.sql) — moving
    // a folder into a destination that already has a same-named child hits
    // this the same way a rename can (see handleRenameItem's matching
    // branch). Quizzes/lessons are pre-checked above instead (no DB
    // constraint to trip), so this branch only ever fires for
    // itemType === "folder" in practice — kept keyed on the error code
    // rather than itemType so it stays correct if that ever changes.
    if (error.code === "23505") {
      return { status: 400, error: itemType === "youtube" ? "هذا المحتوى موجود بالفعل في المكان الوجهة." : "يوجد عنصر آخر بهذا الاسم في المكان الوجهة." };
    }
    console.error("[admin:move-item] failed:", error.message);
    return { status: 500, error: "فشل نقل العنصر." };
  }

  // Fire-and-forget SEO/GEO publish signal (plan §7.2). A quiz's URL
  // (/quiz/{meta.id}) doesn't change when it moves between folders/courses
  // — only its llms-full.txt/feed listing context does — so this is a
  // content-changed "add", not a remove+add pair. Folder moves change the
  // folder's own URL (new ancestor slug chain); left to the daily cron
  // sweep rather than resolved inline here to keep this handler's blast
  // radius limited to what it already touches.
  if (itemType === "quiz") {
    const { data: movedQuiz } = await supabase.from("quizzes").select("data, password").eq("id", itemId).maybeSingle();
    const movedMetaId = movedQuiz?.data?.meta?.id;
    if (movedMetaId && !movedQuiz.password) {
      notifySearchEngines({ add: [quizUrl(movedMetaId)], reason: "move-item:quiz" });
    }
  }
  if (itemType === "lesson") {
    // A lesson's URL (/lesson/{id-or-slug}) doesn't change when it moves
    // between folders/courses — same reasoning as the quiz branch above.
    const { data: movedLesson } = await supabase.from("lessons").select("id, slug").eq("id", itemId).maybeSingle();
    if (movedLesson?.id) {
      notifySearchEngines({ add: [lessonUrl(movedLesson.slug || movedLesson.id)], reason: "move-item:lesson" });
    }
  }

  if (itemType === "notebook") {
    // Like lessons, a notebook's URL doesn't change when it moves.
    const { data: movedNotebook } = await supabase.from("notebooks").select("id, slug").eq("id", itemId).maybeSingle();
    if (movedNotebook?.id) {
      notifySearchEngines({ add: [notebookUrl(movedNotebook.slug || movedNotebook.id)], reason: "move-item:notebook" });
    }
  }

  // Moving a folder into a DIFFERENT course must cascade the new course_id
  // to every descendant folder and quiz. The DB consistency triggers
  // (folders_enforce_course_consistency / quizzes_enforce_course_consistency
  // in 20260901195646_courses_and_folders.sql) only fire on the row being
  // written — they would NOT rewrite the moved folder's children, leaving
  // them with a stale course_id (which both breaks "everything in this
  // course" queries and would fail on any later write to those children).
  //
  // collectCascadeItems returns folders breadth-first (parent before child),
  // so each descendant is updated only after its own parent already has the
  // new course_id — updating them one-by-one in that order (rather than a
  // single .in() batch) keeps folders_enforce_course_consistency happy: it
  // re-reads the parent's course_id from the live table on every row write,
  // so a batch with unspecified row order could intermittently trip it.
  if (itemType === "folder") {
    const { folders: childFolders, quizzes: childQuizzes, lessons: childLessons, notebooks: childNotebooks } =
      await collectCascadeItems(supabase, { folderId: itemId });

    for (const childFolder of childFolders) {
      const { error: folderCascadeErr } = await supabase
        .from("folders")
        .update({ course_id: targetCourseId, updated_at: new Date().toISOString() })
        .eq("id", childFolder.id);
      if (folderCascadeErr) {
        console.error("[admin:move-item] folder course cascade failed:", folderCascadeErr.message);
        return { status: 500, error: "فشل نقل المجلدات الفرعية التابعة. حاول مجددًا." };
      }
    }

    const childQuizIds = childQuizzes.map((q) => q.id);
    if (childQuizIds.length) {
      const { error: quizCascadeErr } = await supabase
        .from("quizzes")
        .update({ course_id: targetCourseId })
        .in("id", childQuizIds);
      if (quizCascadeErr) {
        console.error("[admin:move-item] quiz course cascade failed:", quizCascadeErr.message);
        return { status: 500, error: "فشل نقل الامتحانات التابعة. حاول مجددًا." };
      }
    }

    const childLessonIds = childLessons.map((l) => l.id);
    if (childLessonIds.length) {
      const { error: lessonCascadeErr } = await supabase
        .from("lessons")
        .update({ course_id: targetCourseId })
        .in("id", childLessonIds);
      if (lessonCascadeErr) {
        console.error("[admin:move-item] lesson course cascade failed:", lessonCascadeErr.message);
        return { status: 500, error: "فشل نقل الدروس التابعة. حاول مجددًا." };
      }
    }

    const childNotebookIds = childNotebooks.map((n) => n.id);
    if (childNotebookIds.length) {
      const { error: notebookCascadeErr } = await supabase
        .from("notebooks")
        .update({ course_id: targetCourseId })
        .in("id", childNotebookIds);
      if (notebookCascadeErr) {
        console.error("[admin:move-item] notebook course cascade failed:", notebookCascadeErr.message);
        return { status: 500, error: "فشل نقل الدفاتر التابعة. حاول مجددًا." };
      }
    }
  }

  return { status: 200 };
}

export async function handleMoveItem(req, res, adminPayload, adminId, supabase) {
  const result = await moveOneItem(supabase, adminPayload, adminId, req.body || {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.status(200).json({ success: true });
}

export async function handleMoveItems(req, res, adminPayload, adminId, supabase) {
  const { items, targetFolderId = null, targetCourseId } = req.body || {};
  if (!Array.isArray(items) || items.length === 0 || !targetCourseId) {
    return res.status(400).json({ error: "بيانات النقل غير مكتملة." });
  }
  if (items.length > MOVE_ITEMS_MAX) {
    return res.status(400).json({ error: `يمكن نقل ${MOVE_ITEMS_MAX} عنصراً كحد أقصى في المرة الواحدة.` });
  }
  const seen = new Set();
  const unique = [];
  for (const it of items) {
    const itemId = String(it?.itemId || "");
    if (seen.has(`${it?.itemType}:${itemId}`)) continue;
    seen.add(`${it?.itemType}:${itemId}`);
    unique.push({ itemType: it?.itemType, itemId });
  }

  const ctx = { destinations: new Map() };
  const results = [];
  for (const it of unique) {
    let r;
    try {
      r = it.itemId
        ? await moveOneItem(supabase, adminPayload, adminId, { itemType: it.itemType, itemId: it.itemId, targetFolderId, targetCourseId }, ctx)
        : { status: 400, error: "بيانات النقل غير مكتملة." };
    } catch (e) {
      console.error("[admin:move-items] item failed:", e?.message || e);
      r = { status: 500, error: "فشل نقل العنصر." };
    }
    results.push(r.error ? { id: it.itemId, ok: false, error: r.error } : { id: it.itemId, ok: true });
  }
  const moved = results.filter((r) => r.ok).length;
  await auditAs(supabase, adminPayload, {
    action: "item_move_bulk",
    target: targetFolderId || targetCourseId,
    meta: { requested: unique.length, moved, failed: unique.length - moved, targetCourseId, targetFolderId },
  }, adminId);
  return res.status(200).json({ success: true, moved, failed: unique.length - moved, results });
}

export async function handleRenameItem(req, res, adminPayload, adminId, supabase) {
  const { itemType, itemId, newName } = req.body || {};
  if (!itemType || !itemId) return res.status(400).json({ error: "بيانات تغيير العنوان غير مكتملة." });

  const nameCheck = validateItemName(newName);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });

  const fetched = await fetchItemForAuth(supabase, itemType, itemId);
  if (!fetched) return res.status(404).json({ error: "العنصر غير موجود." });

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لتغيير العنوان هذا العنصر." });
  }

  if (itemType === "quiz") {
    const collision = await hasQuizNameCollision(supabase, {
      courseId: fetched.row.course_id,
      folderId: fetched.row.folder_id,
      title: nameCheck.clean,
      excludeId: itemId,
    });
    if (collision) {
      return res.status(400).json({ error: "يوجد امتحان آخر بهذا الاسم في نفس المكان." });
    }

    const updatedData = { ...fetched.row.data, meta: { ...fetched.row.data?.meta, title: nameCheck.clean } };
    const { error } = await supabase
      .from("quizzes")
      .update({ title: nameCheck.clean, data: updatedData })
      .eq("id", itemId);
    if (error) {
      console.error("[admin:rename-item] quiz rename failed:", error.message);
      return res.status(500).json({ error: "فشل تغيير العنوان الامتحان." });
    }
    // Fire-and-forget SEO/GEO publish signal (plan §7.2). A quiz's URL is
    // /quiz/{meta.id}, which a title-only rename never changes — so this is
    // an "add" (re-announce updated content at the same URL), not a
    // remove+add pair.
    const metaId = updatedData?.meta?.id;
    if (metaId && !fetched.row.password) {
      notifySearchEngines({ add: [quizUrl(metaId)], reason: "rename-item:quiz" });
    }
  } else if (itemType === "lesson") {
    const collision = await hasLessonNameCollision(supabase, {
      courseId: fetched.row.course_id,
      folderId: fetched.row.folder_id,
      title: nameCheck.clean,
      excludeId: itemId,
    });
    if (collision) {
      return res.status(400).json({ error: "يوجد درس آخر بهذا الاسم في نفس المكان." });
    }

    const { error } = await supabase
      .from("lessons")
      .update({ title: nameCheck.clean, updated_at: new Date().toISOString() })
      .eq("id", itemId);
    if (error) {
      console.error("[admin:rename-item] lesson rename failed:", error.message);
      return res.status(500).json({ error: "فشل تغيير العنوان الدرس." });
    }
    // A lesson's URL only changes on a *slug* change, not a title-only
    // rename (see the lessons migration's comment on slug being separate
    // from title) — so this is an "add" (content changed at the same URL),
    // same reasoning as the quiz branch above.
    notifySearchEngines({ add: [lessonUrl(fetched.row.slug || itemId)], reason: "rename-item:lesson" });
  } else if (itemType === "notebook") {
    const collision = await hasNotebookNameCollision(supabase, {
      courseId: fetched.row.course_id,
      folderId: fetched.row.folder_id,
      title: nameCheck.clean,
      excludeId: itemId,
    });
    if (collision) {
      return res.status(400).json({ error: "يوجد دفتر آخر بهذا الاسم في نفس المكان." });
    }

    const { error } = await supabase
      .from("notebooks")
      .update({ title: nameCheck.clean, updated_at: new Date().toISOString() })
      .eq("id", itemId);
    if (error) {
      console.error("[admin:rename-item] notebook rename failed:", error.message);
      return res.status(500).json({ error: "فشل تغيير العنوان الدفتر." });
    }
    notifySearchEngines({ add: [notebookUrl(fetched.row.slug || itemId)], reason: "rename-item:notebook" });
  } else if (itemType === "youtube") {
    // Title column only; the edit flag keeps refresh-youtube-metadata from overwriting it.
    const { error } = await supabase
      .from("youtube_public")
      .update({ title: nameCheck.clean, title_edited: true, updated_at: new Date().toISOString() })
      .eq("id", itemId);
    if (error) {
      console.error("[admin:rename-item] youtube rename failed:", error.message);
      return res.status(500).json({ error: "فشل تغيير العنوان." });
    }
    await auditAs(supabase, adminPayload, { action: "youtube_rename", target: itemId, meta: { field: "title", kind: fetched.row.kind } }, adminId);
  } else {
    const table = itemType === "folder" ? "folders" : "courses";
    const { error } = await supabase
      .from(table)
      .update({ name: nameCheck.clean, updated_at: new Date().toISOString() })
      .eq("id", itemId);
    if (error) {
      // 23505 = unique_violation: folders_unique_name_per_parent /
      // courses_unique_slot (see supabase/migrations/
      // 20260901195646_courses_and_folders.sql) already enforce
      // same-level name uniqueness at the DB layer — validateItemName()
      // deliberately doesn't duplicate that check itself (see its header
      // comment), so this is where the constraint's rejection actually
      // surfaces. Without this branch it fell through to the generic 500
      // below, which read as an unexplained failure rather than "name
      // already taken."
      if (error.code === "23505") {
        return res.status(400).json({ error: "يوجد عنصر آخر بهذا الاسم في نفس المكان." });
      }
      console.error("[admin:rename-item] failed:", error.message);
      return res.status(500).json({ error: "فشل تغيير العنوان." });
    }
    // Fire-and-forget SEO/GEO publish signal (plan §7.2): a course/folder
    // rename changes its slug, i.e. its URL — both the OLD url (now 404,
    // "remove") and the freshly-slugged NEW url ("add") should ideally be
    // reported. Building the full ancestor-slug chain for a folder here
    // would need an extra walk this handler doesn't otherwise do; kept
    // simple/best-effort by only announcing the course case (single
    // segment, cheap) and letting the daily cron sweep (api/seo.js
    // handleCron, keyed off updated_at) pick up renamed folders within 24h.
    if (itemType === "course") {
      notifySearchEngines({ add: [absUrl(`/course/${toSlug(nameCheck.clean)}`)], reason: "rename-item:course" });
    }
  }

  return res.status(200).json({ success: true, name: nameCheck.clean });
}

export async function handleUpdateItemMetadata(req, res, adminPayload, adminId, supabase) {
  const { itemType, itemId, description, source } = req.body || {};
  if (!["quiz", "lesson", "notebook", "youtube"].includes(itemType) || !itemId) {
    return res.status(400).json({ error: "بيانات الوصف والمصدر غير مكتملة." });
  }
  let cleanDescription;
  let cleanSource;
  try {
    // Published YouTube items have a description only (no source) and their own length limit.
    cleanDescription = itemType === "youtube" ? cleanYoutubeDescription(description) : validateLessonDescription(description);
    cleanSource = itemType === "youtube" ? "" : validateLessonSource(source);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  const fetched = await fetchItemForAuth(supabase, itemType, itemId);
  if (!fetched) return res.status(404).json({ error: "العنصر غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لتعديل الوصف والمصدر لهذا العنصر." });
  }

  let query;
  if (itemType === "youtube") {
    query = supabase.from("youtube_public").update({
      description: cleanDescription,
      description_edited: true,
      updated_at: new Date().toISOString(),
    }).eq("id", itemId);
  } else if (itemType === "quiz") {
    const data = fetched.row.data || {};
    const updatedData = {
      ...data,
      meta: { ...(data.meta || {}), description: cleanDescription, source: cleanSource },
    };
    query = supabase.from("quizzes").update({ data: updatedData }).eq("id", itemId);
  } else if (itemType === "notebook") {
    query = supabase.from("notebooks").update({
      description: cleanDescription || null,
      source: cleanSource || null,
      updated_at: new Date().toISOString(),
    }).eq("id", itemId);
  } else {
    query = supabase.from("lessons").update({
      description: cleanDescription || null,
      source: cleanSource || null,
      updated_at: new Date().toISOString(),
    }).eq("id", itemId);
  }

  const { error } = await query;
  if (error) {
    console.error("[admin:update-item-metadata] failed:", error.message);
    return res.status(500).json({ error: "تعذّر حفظ الوصف والمصدر." });
  }
  if (itemType === "youtube") {
    await auditAs(supabase, adminPayload, { action: "youtube_rename", target: itemId, meta: { field: "description", kind: fetched.row.kind } }, adminId);
  } else if (itemType === "notebook") {
    notifySearchEngines({ add: [notebookUrl(fetched.row.slug || itemId)], reason: "update-item-metadata:notebook" });
  } else if (itemType === "lesson") {
    notifySearchEngines({ add: [lessonUrl(fetched.row.slug || itemId)], reason: "update-item-metadata:lesson" });
  } else if (fetched.row.data?.meta?.id && !fetched.row.password) {
    notifySearchEngines({ add: [quizUrl(fetched.row.data.meta.id)], reason: "update-item-metadata:quiz" });
  }
  return res.status(200).json({ success: true, itemType, itemId });
}

export async function handleUpdateQuiz(req, res, adminPayload, adminId, supabase) {
  const { id, quiz, clearPassword } = req.body || {};
  if (!id || !quiz) {
    return res.status(400).json({ error: "بيانات التعديل غير مكتملة." });
  }

  const fetched = await fetchItemForAuth(supabase, "quiz", id);
  if (!fetched) return res.status(404).json({ error: "الامتحان غير موجود." });

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لتعديل هذا الامتحان." });
  }

  // validateQuizPayload requires meta.id to already be the existing
  // 8-char id (edit never changes it) — the client's buildQuizPayload()
  // doesn't set meta.id at all (it's a local-quiz helper repurposed here),
  // so it's threaded in from the existing row rather than trusted from the
  // request body, exactly like create's placeholder-then-overwrite dance
  // in upload-quiz.js, except here the real id already exists and must be
  // preserved unchanged rather than freshly derived from a path.
  const existingMetaId = fetched.row.data?.meta?.id;
  if (typeof existingMetaId !== "string") {
    // Should be unreachable for any row created through the normal upload
    // path, but fail loudly rather than silently minting a new id that
    // would desync from the row's own path-derived filename.
    console.error("[admin:update-quiz] existing row missing data.meta.id:", id);
    return res.status(500).json({ error: "تعذّر تحديد هوية الامتحان الحالية." });
  }
  quiz.meta = { ...(quiz.meta || {}), id: existingMetaId };

  let cleanQuiz;
  try {
    cleanQuiz = validateQuizPayload(quiz);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  cleanQuiz.stats = computeStats(cleanQuiz.questions);

  // Preserve path-derived fields from the existing row — see header comment.
  cleanQuiz.meta.path = fetched.row.data?.meta?.path;
  cleanQuiz.meta.author_id = fetched.row.data?.meta?.author_id ?? fetched.row.uploaded_by ?? null;

  const titleCollision = await hasQuizNameCollision(supabase, {
    courseId: fetched.row.course_id,
    folderId: fetched.row.folder_id,
    title: cleanQuiz.meta.title,
    excludeId: id,
  });
  if (titleCollision) {
    return res.status(400).json({ error: "يوجد امتحان آخر بهذا الاسم في نفس المكان." });
  }

  const updates = {
    title: cleanQuiz.meta.title,
    data: cleanQuiz,
  };

  if (clearPassword) {
    updates.password = null;
    delete cleanQuiz.meta.password;
  } else if (cleanQuiz.meta.password) {
    updates.password = crypto
      .createHash("sha256")
      .update(cleanQuiz.meta.password)
      .digest("hex");
    delete cleanQuiz.meta.password;
  } else {
    // Neither a new password nor an explicit clear — leave the existing
    // hash column untouched (omit it from `updates`) and keep whatever
    // meta.password state the current row already has out of the new
    // data blob (there never is one — see header comment — but this stays
    // correct even if that ever changes).
    delete cleanQuiz.meta.password;
  }

  const { error } = await supabase.from("quizzes").update(updates).eq("id", id);
  if (error) {
    console.error("[admin:update-quiz] failed:", error.message);
    return res.status(500).json({ error: "فشل حفظ التعديلات." });
  }

  return res.status(200).json({ success: true, id, quizId: existingMetaId });
}

export async function handleGetQuiz(req, res, adminPayload, adminId, supabase) {
  const id = req.body?.id;
  if (!id) return res.status(400).json({ error: "معرف الامتحان مطلوب." });
  const fetched = await fetchItemForAuth(supabase, "quiz", id);
  if (!fetched) return res.status(404).json({ error: "الامتحان غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لعرض هذا الامتحان." });
  }
  const data = fetched.row.data && typeof fetched.row.data === "object" ? { ...fetched.row.data } : {};
  if (data.meta && typeof data.meta === "object") {
    const { password: _pw, passwordHash: _ph, ...safeMeta } = data.meta;
    data.meta = safeMeta;
  }
  return res.status(200).json({
    quiz: { dbId: fetched.row.id, data, passwordProtected: Boolean(fetched.row.password) },
  });
}

const VALID_SORT_BY = new Set(["name", "updated_at", "created_at", "type"]);
const VALID_SORT_DIR = new Set(["asc", "desc"]);

export async function handleUpdateContainerSort(req, res, adminPayload, adminId, supabase) {
  const { itemType, itemId, sortBy = null, sortDir = null } = req.body || {};
  if ((itemType !== "course" && itemType !== "folder") || !itemId) {
    return res.status(400).json({ error: "نوع أو معرف العنصر غير صالح." });
  }

  const nextSortBy = sortBy == null || sortBy === "" ? null : String(sortBy);
  const nextSortDir = sortDir == null || sortDir === "" ? null : String(sortDir);

  if (nextSortBy !== null && !VALID_SORT_BY.has(nextSortBy)) {
    return res.status(400).json({ error: "خيار الترتيب غير صالح." });
  }
  if (nextSortDir !== null && !VALID_SORT_DIR.has(nextSortDir)) {
    return res.status(400).json({ error: "اتجاه الترتيب غير صالح." });
  }

  const fetched = await fetchItemForAuth(supabase, itemType, itemId);
  if (!fetched) return res.status(404).json({ error: "العنصر غير موجود." });

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لتعديل ترتيب هذا العنصر." });
  }

  const table = itemType === "course" ? "courses" : "folders";
  const updates = {
    sort_by: nextSortBy,
    sort_dir: nextSortBy ? (nextSortDir || (nextSortBy === "created_at" || nextSortBy === "updated_at" ? "desc" : "asc")) : null,
  };

  const { error } = await supabase.from(table).update(updates).eq("id", itemId);
  if (error) {
    console.error("[admin:update-container-sort] failed:", error.message);
    return res.status(500).json({ error: "فشل حفظ إعدادات الترتيب." });
  }

  await auditAs(supabase, adminPayload, {
    action: "update-container-sort",
    itemType,
    itemId,
    summary: `Sort ${itemType} "${fetched.row.name || itemId}" → ${updates.sort_by || "default"} ${updates.sort_dir || ""}`.trim(),
  }, adminId);

  return res.status(200).json({ success: true, itemType, itemId, sortBy: updates.sort_by, sortDir: updates.sort_dir });
}

