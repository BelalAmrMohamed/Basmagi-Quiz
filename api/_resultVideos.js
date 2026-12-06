// =============================================================================
// api/_resultVideos.js
// Developer-only management of the result-page videos (routed through api/admin.js
// handleItemActions, so no new Vercel function). Table: result_videos, bucket: result-videos
// (see supabase/migrations/20261206120000_result_videos.sql).
//
//   result-video-list          -> { videos, limits }
//   result-video-prepare       -> reserve space + signed upload URLs for one video and its poster
//   result-video-save          -> verify the uploaded files, insert the row
//   result-video-update        -> theme / title / credit / score range / enabled
//   result-video-delete        -> remove the row and both files, release the space
//
// Files are compressed in the browser BEFORE upload; the limits below are the server-side backstop.
// =============================================================================
import { randomUUID } from "node:crypto";
import { recordAudit } from "./_audit.js";

export const RESULT_VIDEO_BUCKET = "result-videos";
export const RESULT_VIDEO_THEMES = ["quran", "dawah", "meme_positive", "meme_negative"];
export const RESULT_VIDEO_LIMITS = {
  maxVideoBytes: 6 * 1024 * 1024,
  maxPosterBytes: 512 * 1024,
  maxDurationSec: 30,
};

export const RESULT_VIDEO_ACTIONS = new Set([
  "result-video-list",
  "result-video-prepare",
  "result-video-save",
  "result-video-update",
  "result-video-delete",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIELDS = "id, theme, title, credit, video_path, poster_path, size_bytes, duration_sec, min_pct, max_pct, enabled, created_at";

const videoPath = (id) => `${id}/video.mp4`;
const posterPath = (id) => `${id}/poster.webp`;

/** Validates the editable fields. Returns { value } or { error }. `partial` = update (only present keys are checked). */
export function cleanResultVideoFields(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => body[k] !== undefined;

  if (!partial || has("theme")) {
    if (!RESULT_VIDEO_THEMES.includes(body.theme)) return { error: "الموضوع غير صالح." };
    out.theme = body.theme;
  }
  if (!partial || has("title")) {
    const title = String(body.title ?? "").trim();
    if (title.length < 1 || title.length > 120) return { error: "العنوان مطلوب (حتى 120 حرفاً)." };
    out.title = title;
  }
  if (!partial || has("credit")) {
    const credit = String(body.credit ?? "").trim();
    if (credit.length > 200) return { error: "المصدر طويل جداً (حتى 200 حرف)." };
    out.credit = credit || null;
  }
  if (!partial || has("minPct") || has("maxPct")) {
    const min = Number(body.minPct);
    const max = Number(body.maxPct);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > 100 || min > max) {
      return { error: "نطاق النسبة غير صالح (0 إلى 100، والحد الأدنى لا يتجاوز الأقصى)." };
    }
    out.min_pct = min;
    out.max_pct = max;
  }
  if (partial && has("enabled")) {
    if (typeof body.enabled !== "boolean") return { error: "قيمة التفعيل غير صالحة." };
    out.enabled = body.enabled;
  }
  return { value: out };
}

async function reserve(supabase, path, size, kind, adminId) {
  const { data, error } = await supabase.rpc("storage_reserve", {
    p_bucket: RESULT_VIDEO_BUCKET, p_path: path, p_size: size, p_kind: kind, p_owner: String(adminId || ""),
  });
  if (error) throw error;
  return data;
}

async function cleanup(supabase, id) {
  const paths = [videoPath(id), posterPath(id)];
  await supabase.storage.from(RESULT_VIDEO_BUCKET).remove(paths).catch(() => {});
  await supabase.rpc("storage_release", { p_bucket: RESULT_VIDEO_BUCKET, p_paths: paths }).catch(() => {});
}

export async function handleResultVideoAction(req, res, action, adminId, supabase, payload) {
  if (!payload?.isOwner) return res.status(403).json({ error: "هذه الصلاحية للمطوّر فقط." });
  const body = req.body || {};
  try {
    if (action === "result-video-list") {
      const { data, error } = await supabase.from("result_videos").select(FIELDS).order("created_at", { ascending: false });
      if (error) throw error;
      return res.status(200).json({ videos: data || [], limits: RESULT_VIDEO_LIMITS, themes: RESULT_VIDEO_THEMES });
    }

    if (action === "result-video-prepare") {
      const vSize = Number(body.videoSize);
      const pSize = Number(body.posterSize);
      if (!Number.isInteger(vSize) || vSize < 1 || vSize > RESULT_VIDEO_LIMITS.maxVideoBytes) {
        return res.status(413).json({ error: "حجم الفيديو أكبر من 6MB. اضغطه أكثر أو اقصّه." });
      }
      if (!Number.isInteger(pSize) || pSize < 1 || pSize > RESULT_VIDEO_LIMITS.maxPosterBytes) {
        return res.status(413).json({ error: "حجم الصورة المصغّرة أكبر من 512KB." });
      }
      if (body.videoMime !== "video/mp4" || body.posterMime !== "image/webp") {
        return res.status(400).json({ error: "الصيغة غير مسموحة: MP4 للفيديو و WebP للصورة." });
      }
      const id = randomUUID();
      const v = await reserve(supabase, videoPath(id), vSize, "video", adminId);
      if (!v.ok) return res.status(413).json({ error: "تم الوصول إلى حد تخزين الوسائط أو حجم الملف.", reason: v.reason });
      const p = await reserve(supabase, posterPath(id), pSize, "image", adminId);
      if (!p.ok) {
        await cleanup(supabase, id);
        return res.status(413).json({ error: "تم الوصول إلى حد تخزين الوسائط.", reason: p.reason });
      }
      const bucket = supabase.storage.from(RESULT_VIDEO_BUCKET);
      const [vs, ps] = await Promise.all([bucket.createSignedUploadUrl(videoPath(id)), bucket.createSignedUploadUrl(posterPath(id))]);
      if (vs.error || ps.error) {
        await cleanup(supabase, id);
        throw vs.error || ps.error;
      }
      return res.status(200).json({
        id,
        video: { path: videoPath(id), token: vs.data.token },
        poster: { path: posterPath(id), token: ps.data.token },
      });
    }

    if (action === "result-video-save") {
      const id = String(body.id || "");
      if (!UUID_RE.test(id)) return res.status(400).json({ error: "معرّف غير صالح." });
      const fields = cleanResultVideoFields(body);
      if (fields.error) { await cleanup(supabase, id); return res.status(400).json({ error: fields.error }); }
      const duration = Number(body.durationSec);
      if (!(duration > 0 && duration <= RESULT_VIDEO_LIMITS.maxDurationSec + 1)) {
        await cleanup(supabase, id);
        return res.status(400).json({ error: `مدة الفيديو يجب ألا تتجاوز ${RESULT_VIDEO_LIMITS.maxDurationSec} ثانية.` });
      }

      // Trust the stored objects, not the client: both must exist and fit what was reserved.
      const { data: files, error: lErr } = await supabase.storage.from(RESULT_VIDEO_BUCKET).list(id);
      if (lErr) throw lErr;
      const sizeOf = (name) => Number(files?.find((f) => f.name === name)?.metadata?.size || 0);
      const vActual = sizeOf("video.mp4");
      const pActual = sizeOf("poster.webp");
      const { data: reserved } = await supabase.from("storage_objects").select("path, size")
        .eq("bucket", RESULT_VIDEO_BUCKET).in("path", [videoPath(id), posterPath(id)]);
      const reservedOf = (p) => Number(reserved?.find((r) => r.path === p)?.size || 0);
      const ok = vActual > 0 && pActual > 0
        && vActual <= RESULT_VIDEO_LIMITS.maxVideoBytes && pActual <= RESULT_VIDEO_LIMITS.maxPosterBytes
        && vActual <= reservedOf(videoPath(id)) && pActual <= reservedOf(posterPath(id));
      if (!ok) {
        await cleanup(supabase, id);
        return res.status(400).json({ error: "الملفات المرفوعة غير مكتملة أو أكبر من المحجوز. أعد المحاولة." });
      }

      const row = {
        id,
        ...fields.value,
        video_path: videoPath(id),
        poster_path: posterPath(id),
        size_bytes: vActual,
        duration_sec: Math.round(duration * 100) / 100,
        enabled: true,
        created_by: payload.email || null,
      };
      const { data: inserted, error } = await supabase.from("result_videos").insert(row).select(FIELDS);
      if (error) { await cleanup(supabase, id); throw error; }
      const data = Array.isArray(inserted) ? inserted[0] : inserted;
      await recordAudit(supabase, {
        actorEmail: payload.email, actorAdminId: adminId || null, action: "result_video_add",
        target: row.title, meta: { id, theme: row.theme, min: row.min_pct, max: row.max_pct, bytes: vActual },
      });
      return res.status(200).json({ video: data });
    }

    if (action === "result-video-update") {
      const id = String(body.id || "");
      if (!UUID_RE.test(id)) return res.status(400).json({ error: "معرّف غير صالح." });
      const fields = cleanResultVideoFields(body, { partial: true });
      if (fields.error) return res.status(400).json({ error: fields.error });
      if (!Object.keys(fields.value).length) return res.status(400).json({ error: "لا توجد تغييرات." });
      const { data, error } = await supabase.from("result_videos").update(fields.value).eq("id", id).select(FIELDS).maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: "الفيديو غير موجود." });
      await recordAudit(supabase, {
        actorEmail: payload.email, actorAdminId: adminId || null, action: "result_video_update",
        target: data.title, meta: { id, changed: Object.keys(fields.value) },
      });
      return res.status(200).json({ video: data });
    }

    if (action === "result-video-delete") {
      const id = String(body.id || "");
      if (!UUID_RE.test(id)) return res.status(400).json({ error: "معرّف غير صالح." });
      const { data: row, error: gErr } = await supabase.from("result_videos").select("id, title, theme").eq("id", id).maybeSingle();
      if (gErr) throw gErr;
      if (!row) return res.status(404).json({ error: "الفيديو غير موجود." });
      // Row first: once it is gone nobody can be served the file; then free the bytes.
      const { error: dErr } = await supabase.from("result_videos").delete().eq("id", id);
      if (dErr) throw dErr;
      await cleanup(supabase, id);
      await recordAudit(supabase, {
        actorEmail: payload.email, actorAdminId: adminId || null, action: "result_video_delete",
        target: row.title, meta: { id, theme: row.theme },
      });
      return res.status(200).json({ deleted: true });
    }
  } catch (e) {
    console.error(`[admin:${action}] failed:`, e?.message || e);
    return res.status(500).json({ error: "فشلت عملية إدارة فيديوهات النتيجة." });
  }
  return res.status(400).json({ error: "Invalid action" });
}
