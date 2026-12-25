// Shared helpers and constants used by api/_admin/* handlers.
import crypto from "crypto";
import { getDeveloperEmails } from "../_roles.js";
import { resolveAdminId } from "../_trash.js";
import { recordAudit } from "../_audit.js";

export const MAX_BIO_LENGTH = 280;
export const LESSON_SLUG_RE = /^[a-z0-9\u0621-\u064a]+(?:-[a-z0-9\u0621-\u064a]+)*$/;
export const UUID_SHAPE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const UUID_RE = UUID_SHAPE_RE;

export const getOwnerEmails = getDeveloperEmails;

export async function auditAs(supabase, payload, entry, adminId) {
  let actorAdminId = adminId;
  if (actorAdminId === undefined) {
    try {
      actorAdminId = await resolveAdminId(supabase, payload);
    } catch {
      actorAdminId = null;
    }
  }
  return recordAudit(supabase, { actorEmail: payload?.email, actorAdminId: actorAdminId || null, ...entry });
}

export function normalizeCollegeName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
}

export async function fetchItemForAuth(supabase, itemType, itemId) {
  if (itemType === "quiz") {
    const { data } = await supabase
      .from("quizzes")
      .select("*")
      .eq("id", itemId)
      .maybeSingle();
    return data ? { row: data, creatorId: data.uploaded_by, educationType: data.education_type } : null;
  }
  if (itemType === "lesson") {
    // Lessons have no education_type column of their own — they inherit
    // their course's, the same way folders resolve it through a join
    // (below), since a lesson's placement rule (course-or-folder, never
    // top-level-only) mirrors a quiz's, not a folder's.
    const { data } = await supabase
      .from("lessons")
      .select("*, courses:course_id(education_type)")
      .eq("id", itemId)
      .maybeSingle();
    return data
      ? { row: data, creatorId: data.created_by, educationType: data.courses?.education_type || null }
      : null;
  }
  if (itemType === "notebook") {
    // Same inheritance as lessons: the education_type comes from the course.
    const { data } = await supabase
      .from("notebooks")
      .select("*, courses:course_id(education_type)")
      .eq("id", itemId)
      .maybeSingle();
    return data
      ? { row: data, creatorId: data.created_by, educationType: data.courses?.education_type || null }
      : null;
  }
  if (itemType === "youtube") {
    const { data } = await supabase
      .from("youtube_public")
      .select("*, courses:course_id(education_type)")
      .eq("id", itemId)
      .maybeSingle();
    return data
      ? { row: data, creatorId: data.created_by, educationType: data.courses?.education_type || null }
      : null;
  }
  if (itemType === "folder") {
    const { data } = await supabase
      .from("folders")
      .select("*, courses:course_id(education_type)")
      .eq("id", itemId)
      .maybeSingle();
    return data
      ? { row: data, creatorId: data.created_by, educationType: data.courses?.education_type || null }
      : null;
  }
  if (itemType === "course") {
    const { data } = await supabase
      .from("courses")
      .select("*")
      .eq("id", itemId)
      .maybeSingle();
    return data ? { row: data, creatorId: data.created_by, educationType: data.education_type } : null;
  }
  return null;
}

export async function validateLessonPlacement(supabase, targetCourseId, targetFolderId) {
  const { data: targetCourse } = await supabase.from("courses").select("id").eq("id", targetCourseId).maybeSingle();
  if (!targetCourse) return { ok: false, error: "المادة الوجهة غير موجودة." };

  if (targetFolderId) {
    const { data: targetFolder } = await supabase
      .from("folders")
      .select("id, course_id")
      .eq("id", targetFolderId)
      .maybeSingle();
    if (!targetFolder) return { ok: false, error: "المجلد الوجهة غير موجود." };
    if (targetFolder.course_id !== targetCourseId) {
      return { ok: false, error: "المجلد الوجهة لا ينتمي إلى المادة المحددة." };
    }
  }
  return { ok: true };
}

export function isPlainObjectLoose(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function hashLessonPasswordDigest(passwordHash) {
  return crypto.createHash("sha256").update(passwordHash, "utf8").digest("hex");
}

export function stripLessonSecrets(row) {
  if (!row) return row;
  const { password_hash: _passwordHash, ...safe } = row;
  return { ...safe, passwordProtected: Boolean(row.password_hash) };
}

