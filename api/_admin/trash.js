// Trash, scope-stats, and cascading folder/course soft-delete handlers.
import crypto from "crypto";
import { notifySearchEngines } from "../_seoNotify.js";
import { toSlug, absUrl, quizUrl, lessonUrl, notebookUrl } from "../_urls.js";
import {
  isAuthorizedForItem,
  getTrashRetentionDays,
  computeExpiresAt,
  sweepExpiredTrash,
  purgeQuizMedia,
  collectCascadeItems,
  planTrashEmpty,
  trashWarnDays,
  trashDeleterNames,
} from "../_trash.js";
import { auditAs, fetchItemForAuth } from "./shared.js";

const TRASH_BULK_MAX = 50;

const trashRowName = (row) =>
  row?.snapshot?.title || row?.snapshot?.name || row?.snapshot?.data?.meta?.title || "بدون اسم";

function captureRes() {
  const c = { status: 200, body: null };
  const r = {
    status(s) { c.status = s; return r; },
    json(b) { c.body = b; return r; },
  };
  return { c, r };
}

export async function handleScopeStats(req, res, adminPayload, supabase) {
  const scopes = adminPayload.isOwner ? null : Array.isArray(adminPayload.allowed_scopes) ? adminPayload.allowed_scopes : [];
  try {
    const { data, error } = await supabase.rpc("admin_scope_stats", { p_scopes: scopes });
    if (error) throw error;
    return res.status(200).json({ scopes: data || [], all: scopes === null });
  } catch (e) {
    console.error("[admin:scope-stats] failed:", e?.message || e);
    return res.status(500).json({ error: "تعذّر تحميل الإحصائيات." });
  }
}

export async function handleTrashList(req, res, adminPayload, adminId, supabase) {
  await sweepExpiredTrash(supabase);

  let query = supabase
    .from("trash_items")
    .select("id, item_type, original_id, snapshot, parent_folder_id, course_id, education_type, batch_id, deleted_by, deleted_at, expires_at")
    .order("deleted_at", { ascending: false });

  if (!adminPayload.isOwner && adminPayload.allowed_scopes?.length) {
    query = query.in("education_type", adminPayload.allowed_scopes);
  }

  const { data, error } = await query;
  if (error) {
    console.error("[admin:trash-list] failed:", error.message);
    return res.status(500).json({ error: "فشل تحميل سلة المهملات." });
  }

  // Non-owner, non-scoped admins (only the "is uploader" tier) only ever see
  // their own trashed items rather than nothing at all — filtered in-memory
  // since "deleted_by = me OR education_type in scopes" isn't a single
  // .in()/.eq() query, and the row count here is bounded/small.
  let visible = data || [];
  if (!adminPayload.isOwner) {
    const hasScopeMatch = (row) =>
      adminPayload.allowed_scopes?.includes(row.education_type);
    visible = visible.filter((row) => row.deleted_by === adminId || hasScopeMatch(row));
  }

  const deleterNames = await trashDeleterNames(supabase, visible);
  const retentionDays = await getTrashRetentionDays(supabase);

  return res.status(200).json({
    // The current retention setting and the "about to expire" window derived from it (see trashWarnDays).
    retentionDays,
    warnDays: trashWarnDays(retentionDays),
    // Developers may empty everything; everyone else only what they deleted themselves.
    canEmptyAll: !!adminPayload.isOwner,
    items: visible.map((row) => ({
      id: row.id,
      itemType: row.item_type,
      originalId: row.original_id,
      name: row.snapshot?.title || row.snapshot?.name || row.snapshot?.data?.meta?.title || "بدون اسم",
      batchId: row.batch_id,
      deletedBy: row.deleted_by,
      deletedByName: row.deleted_by ? deleterNames.get(row.deleted_by) || null : null,
      deletedByMe: !!adminId && row.deleted_by === adminId,
      deletedAt: row.deleted_at,
      expiresAt: row.expires_at,
      educationType: row.education_type,
    })),
  });
}

export async function handleTrashRestore(req, res, adminPayload, adminId, supabase) {
  const body = req.body || {};
  const ids = Array.isArray(body.trashItemIds)
    ? [...new Set(body.trashItemIds.filter((i) => typeof i === "string" && i))].slice(0, TRASH_BULK_MAX)
    : body.trashItemId ? [body.trashItemId] : [];
  const bulk = Array.isArray(body.trashItemIds);
  if (!ids.length) return res.status(400).json({ error: "معرف العنصر المطلوب استعادته مفقود." });

  // Names for the audit row, read before the rows disappear (best effort).
  let named = [];
  try {
    const { data } = await supabase.from("trash_items").select("id, item_type, snapshot").in("id", ids);
    named = (data || []).map((r) => ({ type: r.item_type, name: String(trashRowName(r)).slice(0, 120) }));
  } catch {
    named = [];
  }

  let restored = 0;
  const failed = [];
  let denied = 0;
  let missing = 0;
  let single = null;
  for (const id of ids) {
    const { c, r } = captureRes();
    await restoreTrashAnchor({ body: { trashItemId: id } }, r, adminPayload, adminId, supabase);
    single = c;
    if (c.status === 403) denied += 1;
    else if (c.status === 404) missing += 1;
    else {
      restored += c.body?.restored || 0;
      failed.push(...(c.body?.failed || []));
    }
  }

  if (restored > 0) {
    await auditAs(supabase, adminPayload, {
      action: "trash_restore",
      target: named.length === 1 ? named[0].name : `${ids.length} عناصر`,
      meta: { requested: ids.length, restored, failed: failed.length, items: named.slice(0, 10) },
    }, adminId);
  }

  if (!bulk) return res.status(single.status).json(single.body);
  if (restored === 0 && denied === ids.length) {
    return res.status(403).json({ error: "ليس لديك صلاحية لاستعادة العناصر المحددة." });
  }
  return res.status(restored === 0 && failed.length ? 500 : 200).json({
    success: restored > 0,
    restored,
    failed,
    denied,
    missing,
  });
}

async function restoreTrashAnchor(req, res, adminPayload, adminId, supabase) {
  const { trashItemId } = req.body || {};
  if (!trashItemId) return res.status(400).json({ error: "معرف العنصر المطلوب استعادته مفقود." });

  const { data: anchor, error: anchorErr } = await supabase
    .from("trash_items")
    .select("*")
    .eq("id", trashItemId)
    .maybeSingle();

  if (anchorErr || !anchor) return res.status(404).json({ error: "العنصر غير موجود في سلة المهملات." });

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: anchor.deleted_by, educationType: anchor.education_type })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لاستعادة هذا العنصر." });
  }

  const { data: batchRows, error: batchErr } = await supabase
    .from("trash_items")
    .select("*")
    .eq("batch_id", anchor.batch_id)
    .order("deleted_at", { ascending: true });

  if (batchErr || !batchRows?.length) return res.status(404).json({ error: "تعذر تحميل عناصر الدفعة." });

  // Restore parent-first: courses, then folders (already ordered by
  // deleted_at, which was itself written parent-before-children by the
  // cascade-delete handlers below), then quizzes/lessons (order between
  // these two doesn't matter — neither is ever a parent of the other).
  const order = { course: 0, folder: 1, quiz: 2, lesson: 2, notebook: 2 };
  const sorted = [...batchRows].sort((a, b) => order[a.item_type] - order[b.item_type]);

  // Tracks which original ids were actually restored in this pass, so a
  // child whose parent is *also* in this batch can point at it even if the
  // parent's original UUID happens to collide with something else meanwhile
  // (practically never, but keeps the fallback logic simple/explicit).
  const restoredIds = new Set();
  const restoredNames = [];
  const failures = [];
  const restoredUrls = []; // batched for one notifySearchEngines call after the loop (plan §7.2)

  for (const row of sorted) {
    try {
      if (row.item_type === "course") {
        const snap = { ...row.snapshot };
        const { error } = await supabase.from("courses").insert(snap);
        if (error) throw new Error(error.message);
        restoredIds.add(row.original_id);
        restoredNames.push(snap.name);
        restoredUrls.push(absUrl(`/course/${toSlug(snap.name)}`));
      } else if (row.item_type === "folder") {
        const snap = { ...row.snapshot };
        // Fall back to root-of-course if the parent folder no longer exists
        // (purged separately, or genuinely never part of this batch).
        if (snap.parent_folder_id) {
          const parentStillGone = !restoredIds.has(snap.parent_folder_id);
          if (parentStillGone) {
            const { data: parentExists } = await supabase
              .from("folders")
              .select("id")
              .eq("id", snap.parent_folder_id)
              .maybeSingle();
            if (!parentExists) snap.parent_folder_id = null;
          }
        }
        // Fall back to "no course" is not valid (folders require course_id)
        // — if the course itself was purged, skip restoring this folder;
        // its quizzes will fall back the same way below.
        const { data: courseExists } = await supabase
          .from("courses")
          .select("id")
          .eq("id", snap.course_id)
          .maybeSingle();
        if (!courseExists && !restoredIds.has(snap.course_id)) {
          failures.push({ name: snap.name, reason: "المادة الأصلية لم تعد موجودة." });
          continue;
        }
        const { error } = await supabase.from("folders").insert(snap);
        if (error) throw new Error(error.message);
        restoredIds.add(row.original_id);
        restoredNames.push(snap.name);
      } else if (row.item_type === "quiz") {
        const snap = { ...row.snapshot };
        if (snap.folder_id) {
          const parentStillGone = !restoredIds.has(snap.folder_id);
          if (parentStillGone) {
            const { data: folderExists } = await supabase
              .from("folders")
              .select("id")
              .eq("id", snap.folder_id)
              .maybeSingle();
            if (!folderExists) snap.folder_id = null;
          }
        }
        if (snap.course_id) {
          const courseGone = !restoredIds.has(snap.course_id);
          if (courseGone) {
            const { data: courseExists } = await supabase
              .from("courses")
              .select("id")
              .eq("id", snap.course_id)
              .maybeSingle();
            if (!courseExists) {
              failures.push({ name: snap.title, reason: "المادة الأصلية لم تعد موجودة." });
              continue;
            }
          }
        }
        const { error } = await supabase.from("quizzes").insert(snap);
        if (error) throw new Error(error.message);
        restoredIds.add(row.original_id);
        restoredNames.push(snap.title);
        const restoredMetaId = snap.data?.meta?.id;
        if (restoredMetaId && !snap.password) restoredUrls.push(quizUrl(restoredMetaId));
        if (snap.uploaded_by) {
          try {
            await supabase.rpc("increment_uploaded_quizzes", { p_admin_id: snap.uploaded_by });
          } catch (rpcErr) {
            console.error("[admin:trash-restore] increment_uploaded_quizzes failed:", rpcErr.message || rpcErr);
          }
        }
      } else if (row.item_type === "lesson") {
        // Mirrors the quiz branch above exactly (same folder_id/course_id
        // fallback logic), minus the password/uploaded-quizzes-count bits
        // that don't apply to lessons (no password concept, no scoring —
        // see the lessons migration and the plan's ground rules).
        const snap = { ...row.snapshot };
        if (snap.folder_id) {
          const parentStillGone = !restoredIds.has(snap.folder_id);
          if (parentStillGone) {
            const { data: folderExists } = await supabase
              .from("folders")
              .select("id")
              .eq("id", snap.folder_id)
              .maybeSingle();
            if (!folderExists) snap.folder_id = null;
          }
        }
        if (snap.course_id) {
          const courseGone = !restoredIds.has(snap.course_id);
          if (courseGone) {
            const { data: courseExists } = await supabase
              .from("courses")
              .select("id")
              .eq("id", snap.course_id)
              .maybeSingle();
            if (!courseExists) {
              failures.push({ name: snap.title, reason: "المادة الأصلية لم تعد موجودة." });
              continue;
            }
          }
        }
        const { error } = await supabase.from("lessons").insert(snap);
        if (error) throw new Error(error.message);
        restoredIds.add(row.original_id);
        restoredNames.push(snap.title);
        if (snap.id) restoredUrls.push(lessonUrl(snap.slug || snap.id));
      } else if (row.item_type === "notebook") {
        // Same placement-fallback logic as lessons. The snapshot is the full
        // notebooks row, so runtime + versioned content are restored intact.
        const snap = { ...row.snapshot };
        if (snap.folder_id) {
          const parentStillGone = !restoredIds.has(snap.folder_id);
          if (parentStillGone) {
            const { data: folderExists } = await supabase
              .from("folders")
              .select("id")
              .eq("id", snap.folder_id)
              .maybeSingle();
            if (!folderExists) snap.folder_id = null;
          }
        }
        if (snap.course_id) {
          const courseGone = !restoredIds.has(snap.course_id);
          if (courseGone) {
            const { data: courseExists } = await supabase
              .from("courses")
              .select("id")
              .eq("id", snap.course_id)
              .maybeSingle();
            if (!courseExists) {
              failures.push({ name: snap.title, reason: "المادة الأصلية لم تعد موجودة." });
              continue;
            }
          }
        }
        const { error } = await supabase.from("notebooks").insert(snap);
        if (error) throw new Error(error.message);
        restoredIds.add(row.original_id);
        restoredNames.push(snap.title);
        if (snap.id) restoredUrls.push(notebookUrl(snap.slug || snap.id));
      }
    } catch (e) {
      failures.push({ name: row.snapshot?.name || row.snapshot?.title || "?", reason: e.message });
    }
  }

  // Only remove trash_items rows that were actually restored — a failure
  // (e.g. parent course purged) leaves that row in trash so nothing is
  // silently lost.
  const restoredTrashRowIds = sorted
    .filter((row) => restoredIds.has(row.original_id))
    .map((row) => row.id);
  if (restoredTrashRowIds.length) {
    await supabase.from("trash_items").delete().in("id", restoredTrashRowIds);
  }

  // Fire-and-forget SEO/GEO publish signal (plan §7.2) — a restored quiz
  // is a "new YouTube video drops" event same as a fresh upload; folder
  // URLs aren't announced here (would need an extra ancestor-slug walk)
  // but the daily cron sweep (api/seo.js handleCron) picks them up via
  // updated_at/created_at regardless.
  if (restoredUrls.length > 0) {
    notifySearchEngines({ add: restoredUrls, reason: "trash-restore" });
  }

  return res.status(failures.length && !restoredNames.length ? 500 : 200).json({
    success: restoredNames.length > 0,
    restored: restoredNames.length,
    failed: failures,
  });
}

export async function handleTrashEmpty(req, res, adminPayload, adminId, supabase) {
  const { trashItemId, all, dryRun, expected } = req.body || {};

  if (!trashItemId && !all) {
    return res.status(400).json({ error: "حدد عنصراً للحذف النهائي أو استخدم all لإفراغ السلة." });
  }

  let rowsToPurge = [];
  let emptyPlan = null;

  if (trashItemId) {
    const { data: anchor } = await supabase.from("trash_items").select("*").eq("id", trashItemId).maybeSingle();
    if (!anchor) return res.status(404).json({ error: "العنصر غير موجود في سلة المهملات." });
    if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: anchor.deleted_by, educationType: anchor.education_type })) {
      return res.status(403).json({ error: "ليس لديك صلاحية لحذف هذا العنصر نهائياً." });
    }
    const { data: batchRows } = await supabase.from("trash_items").select("*").eq("batch_id", anchor.batch_id);
    rowsToPurge = batchRows || [anchor];
  } else {
    // "إفراغ السلة": a developer empties everything; every other admin only the items they
    // deleted themselves. Items other admins deleted in their scopes stay and are counted in
    // `skipped` (see planTrashEmpty in _trash.js).
    let plan;
    try {
      plan = await planTrashEmpty(supabase, adminPayload, adminId);
    } catch (e) {
      console.error("[admin:trash-empty] plan failed:", e?.message || e);
      return res.status(500).json({ error: "تعذّر تحديد العناصر التي سيتم حذفها." });
    }
    emptyPlan = plan;
    rowsToPurge = plan.purge;
    // The dialog told the admin exactly how many items go; if that changed meanwhile, ask again.
    if (!dryRun && Number.isInteger(expected) && expected !== plan.purge.length) {
      return res.status(409).json({
        error: "تغيّرت محتويات السلة منذ عرض رسالة التأكيد. أعد المحاولة.",
        willPurge: plan.purge.length,
      });
    }
    if (dryRun) {
      return res.status(200).json({
        dryRun: true,
        willPurge: plan.purge.length,
        byType: plan.byType,
        skipped: plan.skipped,
        isOwner: plan.isOwner,
      });
    }
  }

  if (rowsToPurge.length === 0) {
    return res.status(200).json({ success: true, purged: 0, skipped: emptyPlan?.skipped || 0 });
  }

  const quizSnapshots = rowsToPurge
    .filter((row) => row.item_type === "quiz")
    .map((row) => row.snapshot?.data)
    .filter(Boolean);
  await purgeQuizMedia(supabase, quizSnapshots);

  const ids = rowsToPurge.map((row) => row.id);
  const { error: deleteErr } = await supabase.from("trash_items").delete().in("id", ids);
  if (deleteErr) {
    console.error("[admin:trash-empty] failed:", deleteErr.message);
    return res.status(500).json({ error: "فشل الحذف النهائي. حاول مجددًا." });
  }

  await auditAs(supabase, adminPayload, {
    action: "trash_purge",
    target: trashItemId ? String(trashRowName(rowsToPurge.find((r) => r.id === trashItemId) || rowsToPurge[0])).slice(0, 200) : "إفراغ السلة",
    meta: trashItemId
      ? { mode: "item", count: ids.length }
      : { mode: "all", count: ids.length, skipped: emptyPlan?.skipped || 0, byType: emptyPlan?.byType || {}, owner: !!adminPayload.isOwner },
  }, adminId);

  return res.status(200).json({ success: true, purged: ids.length, skipped: emptyPlan?.skipped || 0 });
}

export async function handleTrashSettings(req, res, adminPayload, adminId, supabase) {
  const { retentionDays } = req.body || {};

  if (retentionDays === undefined) {
    const days = await getTrashRetentionDays(supabase);
    return res.status(200).json({ retentionDays: days });
  }

  if (!adminPayload.isOwner) {
    return res.status(403).json({ error: "فقط المالك يمكنه تعديل مدة الاحتفاظ." });
  }

  const days = Number(retentionDays);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    return res.status(400).json({ error: "مدة الاحتفاظ يجب أن تكون بين 1 و 365 يوماً." });
  }

  const { error } = await supabase
    .from("admin_settings")
    .update({ trash_retention_days: days, updated_by: adminId, updated_at: new Date().toISOString() })
    .eq("id", true);

  if (error) {
    console.error("[admin:trash-settings] failed:", error.message);
    return res.status(500).json({ error: "فشل تحديث الإعداد." });
  }

  return res.status(200).json({ success: true, retentionDays: days });
}

export async function handleDeleteTree(req, res, adminPayload, adminId, supabase, itemType) {
  const { id } = req.body || {};
  if (!id) return res.status(400).json({ error: "معرف العنصر مطلوب." });

  const fetched = await fetchItemForAuth(supabase, itemType, id);
  if (!fetched) return res.status(404).json({ error: "العنصر غير موجود." });

  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لحذف هذا العنصر." });
  }

  const { folders, quizzes, lessons, notebooks } =
    itemType === "course"
      ? await collectCascadeItems(supabase, { courseId: id })
      : await collectCascadeItems(supabase, { folderId: id });

  const retentionDays = await getTrashRetentionDays(supabase);
  const expiresAt = computeExpiresAt(retentionDays);
  // One shared batch_id groups the root item + every cascaded descendant so
  // they can be restored (or purged) together as a unit.
  const batchId = crypto.randomUUID();

  const trashRows = [];

  if (itemType === "course") {
    trashRows.push({
      item_type: "course",
      original_id: fetched.row.id,
      snapshot: fetched.row,
      parent_folder_id: null,
      course_id: null,
      education_type: fetched.row.education_type,
      batch_id: batchId,
      deleted_by: adminId,
      expires_at: expiresAt,
    });
  } else {
    trashRows.push({
      item_type: "folder",
      original_id: fetched.row.id,
      snapshot: {
        id: fetched.row.id,
        course_id: fetched.row.course_id,
        parent_folder_id: fetched.row.parent_folder_id,
        name: fetched.row.name,
        icon: fetched.row.icon,
        created_by: fetched.row.created_by,
        created_at: fetched.row.created_at,
        updated_at: fetched.row.updated_at,
      },
      parent_folder_id: fetched.row.parent_folder_id,
      course_id: fetched.row.course_id,
      education_type: fetched.educationType,
      batch_id: batchId,
      deleted_by: adminId,
      expires_at: expiresAt,
    });
  }

  for (const folder of folders) {
    trashRows.push({
      item_type: "folder",
      original_id: folder.id,
      snapshot: folder,
      parent_folder_id: folder.parent_folder_id,
      course_id: folder.course_id,
      education_type: fetched.educationType,
      batch_id: batchId,
      deleted_by: adminId,
      expires_at: expiresAt,
    });
  }

  for (const quiz of quizzes) {
    trashRows.push({
      item_type: "quiz",
      original_id: quiz.id,
      snapshot: quiz,
      parent_folder_id: quiz.folder_id || null,
      course_id: quiz.course_id || null,
      education_type: quiz.education_type || fetched.educationType,
      batch_id: batchId,
      deleted_by: adminId,
      expires_at: expiresAt,
    });
  }

  // Lessons cascade the same way quizzes do — see collectCascadeItems'
  // updated header comment on why this branch didn't exist before Phase 3.
  // Lessons have no education_type column of their own, so this falls back
  // to fetched.educationType (the folder/course being deleted) same as a
  // quiz row that happens to have a null education_type would.
  for (const lesson of lessons) {
    trashRows.push({
      item_type: "lesson",
      original_id: lesson.id,
      snapshot: lesson,
      parent_folder_id: lesson.folder_id || null,
      course_id: lesson.course_id || null,
      education_type: fetched.educationType,
      batch_id: batchId,
      deleted_by: adminId,
      expires_at: expiresAt,
    });
  }

  // Notebooks cascade exactly like lessons (full row snapshot, so runtime and
  // document content survive a restore).
  for (const notebook of notebooks) {
    trashRows.push({
      item_type: "notebook",
      original_id: notebook.id,
      snapshot: notebook,
      parent_folder_id: notebook.folder_id || null,
      course_id: notebook.course_id || null,
      education_type: fetched.educationType,
      batch_id: batchId,
      deleted_by: adminId,
      expires_at: expiresAt,
    });
  }

  const { error: insertErr } = await supabase.from("trash_items").insert(trashRows);
  if (insertErr) {
    console.error(`[admin:delete-${itemType}] trash insert failed:`, insertErr.message);
    return res.status(500).json({ error: "فشل نقل العنصر إلى سلة المهملات." });
  }

  // Delete children first (FKs point up: quizzes/lessons/folders reference
  // the course/parent folder), then the root item itself.
  const quizIds = quizzes.map((q) => q.id);
  const lessonIds = lessons.map((l) => l.id);
  const notebookIds = notebooks.map((n) => n.id);
  const folderIds = folders.map((f) => f.id);

  // Published YouTube items inside the subtree are deleted with it (owner
  // decision). The FKs also cascade; this makes it explicit and countable.
  // They are not restorable from the trash: re-publish them if needed.
  let youtubeDeleted = 0;
  {
    const base = supabase.from("youtube_public").delete({ count: "exact" });
    const { error, count } = itemType === "course"
      ? await base.eq("course_id", id)
      : await base.in("folder_id", [...new Set([id, ...folderIds])]);
    if (error) console.error(`[admin:delete-${itemType}] youtube cascade delete failed:`, error.message);
    else youtubeDeleted = count || 0;
  }

  if (quizIds.length) {
    const { error } = await supabase.from("quizzes").delete().in("id", quizIds);
    if (error) {
      console.error(`[admin:delete-${itemType}] quiz cascade delete failed:`, error.message);
    } else {
      // Trash restore increments uploaded_quizzes, so deleting must decrement
      // or every delete+restore cycle inflates the counter.
      for (const q of quizzes) {
        if (!q.uploaded_by) continue;
        try {
          await supabase.rpc("decrement_uploaded_quizzes", { p_admin_id: q.uploaded_by });
        } catch (rpcErr) {
          console.error(`[admin:delete-${itemType}] decrement_uploaded_quizzes failed:`, rpcErr.message || rpcErr);
        }
      }
    }
  }
  if (lessonIds.length) {
    const { error } = await supabase.from("lessons").delete().in("id", lessonIds);
    if (error) console.error(`[admin:delete-${itemType}] lesson cascade delete failed:`, error.message);
  }
  if (notebookIds.length) {
    const { error } = await supabase.from("notebooks").delete().in("id", notebookIds);
    if (error) console.error(`[admin:delete-${itemType}] notebook cascade delete failed:`, error.message);
  }
  if (folderIds.length) {
    // Delete deepest folders first so parent_folder_id FKs never point at an
    // already-deleted row mid-batch — folders were collected breadth-first
    // (parent before child), so deleting in reverse order is child-before-parent.
    const { error } = await supabase.from("folders").delete().in("id", [...folderIds].reverse());
    if (error) console.error(`[admin:delete-${itemType}] folder cascade delete failed:`, error.message);
  }

  const { error: rootDeleteErr } = await supabase.from(itemType === "course" ? "courses" : "folders").delete().eq("id", id);
  if (rootDeleteErr) {
    console.error(`[admin:delete-${itemType}] root delete failed:`, rootDeleteErr.message);
    return res.status(500).json({ error: "فشل حذف العنصر الأساسي بعد نقل محتوياته لسلة المهملات." });
  }

  // Optional SEO/GEO log signal (plan §7.1: "remove" URLs aren't submitted
  // to IndexNow — no delete verb in the protocol — this only affects the
  // log line; actual removal is reflected by the sitemap/feed/llms-full
  // simply no longer listing these URLs once regenerated).
  const removedQuizUrls = quizzes
    .filter((q) => !q.password && q.data?.meta?.id)
    .map((q) => quizUrl(q.data.meta.id));
  if (removedQuizUrls.length > 0) {
    notifySearchEngines({ remove: removedQuizUrls, reason: `delete-${itemType}` });
  }

  return res.status(200).json({
    success: true,
    trashed: true,
    cascaded: { folders: folders.length, quizzes: quizzes.length, lessons: lessons.length, notebooks: notebooks.length, youtube: youtubeDeleted },
  });
}

