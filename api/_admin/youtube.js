// Published YouTube video and playlist admin handlers (youtube_public).
import { publishedPlaylistFields, publishedVideoFields } from "../../scripts/lib/youtube-mcp-model.js";
import { resolveFolderPath } from "../_folderPath.js";
import { isAuthorizedForItem } from "../_trash.js";
import { REFRESH_MAX_ITEMS, refreshPatch } from "../_youtubeRefresh.js";
import { canPlaceItemServer } from "../_itemActions.js";
import { notifyUpload } from "../_notifications.js";
import { auditAs, fetchItemForAuth, validateLessonPlacement, UUID_SHAPE_RE } from "./shared.js";

const YT_PUBLISHED_COLUMNS = "id, kind, youtube_id, playlist_id, title, channel_title, channel_thumbnail_url, course_id, folder_id, item_count, total_count, partial, created_at, unavailable_at, refreshed_at, title_edited, description_edited";

export async function handlePublishYoutube(req, res, adminPayload, adminId, supabase) {
  const body = req.body || {};
  const { kind, courseId } = body;
  let folderId = body.folderId || null;
  if (!folderId && Array.isArray(body.folderPath) && body.folderPath.length && courseId) {
    const resolved = await resolveFolderPath(supabase, courseId, body.folderPath);
    if (!resolved.ok) return res.status(400).json({ error: resolved.error });
    folderId = resolved.folderId;
  }
  if (kind !== "video" && kind !== "playlist") return res.status(400).json({ error: "نوع المحتوى غير صالح." });
  if (!courseId) return res.status(400).json({ error: "المادة مطلوبة." });

  const placement = canPlaceItemServer("youtube", folderId);
  if (!placement.ok) return res.status(400).json({ error: placement.error });
  const destinationCheck = await validateLessonPlacement(supabase, courseId, folderId);
  if (!destinationCheck.ok) return res.status(404).json({ error: destinationCheck.error });

  let fields;
  try {
    fields = kind === "video" ? publishedVideoFields(body) : publishedPlaylistFields(body);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const row = {
    ...fields,
    course_id: courseId,
    folder_id: folderId || null,
    created_by: adminId,
    is_published: true,
  };
  const { data, error } = await supabase.from("youtube_public").insert(row).select(YT_PUBLISHED_COLUMNS).maybeSingle();
  if (error) {
    if (error.code === "23505") return res.status(409).json({ error: "هذا المحتوى منشور بالفعل." });
    console.error("[publish-youtube]", error);
    return res.status(500).json({ error: "تعذّر حفظ المحتوى المنشور." });
  }
  await notifyUpload(supabase, adminId, "youtube", { title: row.title, href: "/" });
  return res.status(200).json({ success: true, item: data });
}

export async function handleListYoutubePublished(req, res, adminPayload, adminId, supabase) {
  const { courseId = null } = req.body || {};
  let q = supabase.from("youtube_public").select(YT_PUBLISHED_COLUMNS).order("created_at", { ascending: false }).limit(200);
  if (courseId) q = q.eq("course_id", courseId);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: "تعذّر تحميل المحتوى المنشور." });
  return res.status(200).json({ items: data || [] });
}

export async function handleUnpublishYoutube(req, res, adminPayload, adminId, supabase) {
  const { id } = req.body || {};
  if (!UUID_SHAPE_RE.test(String(id || ""))) return res.status(400).json({ error: "معرّف غير صالح." });
  const fetched = await fetchItemForAuth(supabase, "youtube", id);
  if (!fetched) return res.status(404).json({ error: "المحتوى غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لحذف هذا العنصر." });
  }
  const { error, count } = await supabase.from("youtube_public").delete({ count: "exact" }).eq("id", id);
  if (error) return res.status(500).json({ error: "تعذّر إلغاء النشر." });
  if (!count) return res.status(404).json({ error: "المحتوى غير موجود." });
  return res.status(200).json({ success: true });
}

export async function handleRefreshYoutubeMetadata(req, res, adminPayload, adminId, supabase) {
  const { items } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: "لا توجد عناصر للتحديث." });
  if (items.length > REFRESH_MAX_ITEMS) {
    return res.status(400).json({ error: `يمكن تحديث ${REFRESH_MAX_ITEMS} عنصراً كحد أقصى في الطلب الواحد.` });
  }
  const byId = new Map();
  for (const it of items) if (typeof it?.id === "string" && !byId.has(it.id)) byId.set(it.id, it);

  const valid = [...byId.keys()].filter((id) => UUID_SHAPE_RE.test(id));
  const { data: rows, error: readError } = valid.length
    ? await supabase.from("youtube_public").select("*, courses:course_id(education_type)").in("id", valid)
    : { data: [], error: null };
  if (readError) {
    console.error("[admin:refresh-youtube-metadata] read failed:", readError.message);
    return res.status(500).json({ error: "تعذّر تحميل العناصر." });
  }
  const rowById = new Map((rows || []).map((r) => [r.id, r]));
  const nowIso = new Date().toISOString();
  const counts = { updated: 0, unavailable: 0, restored: 0, stillUnavailable: 0, failed: 0, added: 0 };
  const results = [];
  const fail = (id, error) => { counts.failed++; results.push({ id, ok: false, error }); };

  for (const [id, it] of byId) {
    if (!UUID_SHAPE_RE.test(id)) { fail(id, "معرّف غير صالح."); continue; }
    const row = rowById.get(id);
    if (!row) { fail(id, "العنصر غير موجود."); continue; }
    if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: row.created_by, educationType: row.courses?.education_type || null })) {
      fail(id, "ليس لديك صلاحية لتحديث هذا العنصر.");
      continue;
    }
    let patch;
    let outcome;
    if (it.state === "missing") {
      if (row.unavailable_at) { counts.stillUnavailable++; results.push({ id, ok: true, outcome: "still_unavailable" }); continue; }
      patch = { unavailable_at: nowIso, updated_at: nowIso };
      outcome = "unavailable";
    } else if (it.state === "ok") {
      try {
        patch = refreshPatch(row, it.meta, nowIso);
      } catch (e) {
        fail(id, e?.message || "بيانات غير صالحة.");
        continue;
      }
      outcome = row.unavailable_at ? "restored" : "updated";
    } else {
      fail(id, "حالة غير صالحة.");
      continue;
    }
    const { error } = await supabase.from("youtube_public").update(patch).eq("id", id);
    if (error) {
      console.error("[admin:refresh-youtube-metadata] update failed:", error.message);
      fail(id, "تعذّر حفظ التحديث.");
      continue;
    }
    counts[outcome]++;
    if (row.kind === "playlist" && patch.items) {
      const known = new Set((row.items || []).map((v) => v.videoId));
      counts.added += patch.items.filter((v) => !known.has(v.videoId)).length;
    }
    results.push({ id, ok: true, outcome });
  }

  await auditAs(supabase, adminPayload, { action: "youtube_refresh", target: `${byId.size}`, meta: { requested: byId.size, ...counts } }, adminId);
  return res.status(200).json({ success: true, ...counts, results });
}

