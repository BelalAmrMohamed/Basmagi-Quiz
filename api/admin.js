// =============================================================================
// api/admin.js
// Merged endpoint: admin-control (developer-only admin management) +
// admin-stats (public/admin stats, leaderboard, uploads history, sync).
//
// Routing: admin-control's GET/POST always require an admin JWT and operate
// on { admins, platformStats } / add_admin | remove_admin | update_scopes.
// admin-stats is reachable via query params the control UI never sends
// (?handle=, ?id=, ?leaderboard=true, ?uploads=true) or a POST body without
// an `action` field (progress/avatar/profile sync).
//
// We distinguish the two by:
//   - GET:  ?leaderboard=true | ?uploads=true | ?handle=... | ?id=...
//           → stats. Otherwise (no query, admin JWT) → control.
//   - POST: body has `action` (add_admin/remove_admin/update_scopes)
//           → control. Otherwise → stats sync.
//
// Old paths /api/admin-control and /api/admin-stats are preserved via
// rewrites in vercel.json, so no frontend call sites needed to change.
//
// NOTE: The "change_code" / access-code actions were removed in v6.1.
// =============================================================================
import { publishedPlaylistFields, publishedVideoFields } from "../scripts/lib/youtube-mcp-model.js";
import { applyCors, requireAdminLive, handleAuthError } from "./_middleware.js";
import { getDeveloperEmails } from "./_roles.js";
import { removeAdminAndSessions } from "./_sessions.js";
import { notifySearchEngines } from "./_seoNotify.js";
import { toSlug, absUrl, quizUrl, lessonUrl, notebookUrl } from "./_urls.js";
import { makeClient, envGuard } from "./_supabase.js";
import { resolveFolderPath } from "./_folderPath.js";
import { slugifyHandle, validateHandleFormat, claimHandle } from "./_handle.js";
import { recordAttempts, listAttempts } from "./_attempts.js";
import { creatorStats, topReportedQuestions } from "./_creatorStats.js";
import { isRateLimited } from "./_rateLimit.js";
import { applyLessonVideoBlocks } from "./_lessonVideo.js";
import { parseYoutubeInput, canonicalWatchUrl } from "../scripts/lib/youtube-rules.js";
import { storeImage, removeObject } from "./_media.js";
import {
  resolveAdminId,
  withFreshScopes,
  isAuthorizedForItem,
  getTrashRetentionDays,
  computeExpiresAt,
  sweepExpiredTrash,
  purgeQuizMedia,
  collectCascadeItems,
  planTrashEmpty,
  trashWarnDays,
  trashDeleterNames,
} from "./_trash.js";
import { recordAudit, handleAuditList } from "./_audit.js";
import { REFRESH_MAX_ITEMS, cleanYoutubeDescription, refreshPatch } from "./_youtubeRefresh.js";
import { canPlaceItemServer, validateItemName, hasQuizNameCollision, hasLessonNameCollision, hasNotebookNameCollision } from "./_itemActions.js";
import { validateQuizPayload, computeStats } from "./_validateQuiz.js";
import {
  validateLessonContent,
  validateLessonDescription,
  validateLessonSource,
  validateLessonPasswordHash,
  collectLessonReferenceIds,
} from "./_validateLesson.js";
import {
  validateNotebookContent,
  validateNotebookDescription,
  validateNotebookSource,
  validateNotebookRuntime,
} from "./_validateNotebook.js";
import crypto from "crypto";
import { handleAnalyticsTrack, handleAnalyticsLive } from "./_analytics.js";
import { STORAGE_ACTIONS, handleStorageAction, handleCronPurge } from "./_storageGuard.js";
import { RESULT_VIDEO_ACTIONS, handleResultVideoAction } from "./_resultVideos.js";
import { NOTIFICATION_ACTIONS, handleNotificationAction, pushNotification, notifyUpload } from "./_notifications.js";
import { handleFollowAction } from "./_follows.js";

const MAX_BIO_LENGTH = 280;

/** Audit helper for the handlers below: resolves the actor's admin id unless the caller already has it. */
async function auditAs(supabase, payload, entry, adminId) {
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

// ── admin-stats clients ──────────────────────────────────────────────────────
// Public GET/read paths stay on the anon key so RLS keeps governing what's
// readable (same as render-profile.js). Service-role client is used only
// for the authenticated write path in handleStatsSync.
const supabaseAnon = makeClient("anon");
const supabaseService = makeClient("service");

const getOwnerEmails = getDeveloperEmails;

function normalizeCollegeName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
}

// =============================================================================
// admin-control handlers (developer-only admin management)
// =============================================================================

async function handleControlGet(req, res, payload, supabase) {
  const { data: admins, error: adminsError } = await supabase
    .from("admin_users")
    .select("id, email, created_at, added_by, allowed_scopes")
    .order("created_at", { ascending: false });

  if (adminsError) {
    return res.status(500).json({ error: "Failed to fetch data" });
  }

  // Latest activity per admin: ONE grouped read of admin_sessions.last_seen_at (maintained by
  // touchSession, at most one write per device every 5 minutes), no per-admin queries and no
  // new write on any request. `null` = the lookup failed, so the UI shows nothing instead of
  // claiming "never signed in".
  let lastSeen = null;
  try {
    const { data: seenRows, error: seenError } = await supabase.rpc("admin_last_seen");
    if (seenError) throw seenError;
    lastSeen = new Map((seenRows || []).map((r) => [String(r.admin_email || "").toLowerCase(), r.last_seen_at]));
  } catch (err) {
    console.error("[admin] last-seen lookup failed (ignored):", err?.message || err);
  }

  // Platform stats — quiz & category counts from the quizzes table.
  const { count: quizCount } = await supabase
    .from("quizzes")
    .select("id", { count: "exact", head: true });

  const { data: catData } = await supabase.from("quizzes").select("category");

  const uniqueCategories = new Set((catData || []).map((r) => r.category));

  const { data: colleges, error: collegesError } = await supabase
    .from("colleges")
    .select("id, education_type, name, normalized_name, year_count, terms, is_active")
    .order("education_type", { ascending: true })
    .order("name", { ascending: true });

  if (collegesError) {
    return res.status(500).json({ error: "Failed to fetch colleges" });
  }

  const { data: adminRequests, error: requestsError } = await supabase
    .from("admin_requests")
    .select("id, email, full_name, college, reason, notes, status, created_at, reviewed_by, reviewed_at")
    .order("created_at", { ascending: false });

  if (requestsError) console.error("[admin] Failed to fetch admin requests:", requestsError.message);

  return res.status(200).json({
    admins: (admins || []).map((a) => ({
      ...a,
      last_active_at: lastSeen ? lastSeen.get(String(a.email || "").toLowerCase()) || null : null,
    })),
    lastActiveAvailable: lastSeen !== null,
    colleges: colleges || [],
    adminRequests: adminRequests || [],
    platformStats: {
      totalQuizzes: quizCount ?? 0,
      totalCategories: uniqueCategories.size,
      totalAdmins: (admins || []).length,
      ownerEmail: payload.email,
    },
  });
}

async function handleControlPost(req, res, payload, supabase) {
  const { action } = req.body;

  if (action === "add_admin") {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "Email is required" });

    const { data, error } = await supabase
      .from("admin_users")
      .insert([{ email: email.toLowerCase(), added_by: payload.email }])
      .select()
      .single();

    if (error) {
      if (error.code === "23505") {
        return res.status(400).json({ error: "Admin already exists" });
      }
      return res.status(500).json({ error: "Failed to add admin" });
    }

    await auditAs(supabase, payload, { action: "admin_add", target: data?.email || email.toLowerCase() });
    return res.status(200).json({ admin: data });
  }

  if (action === "remove_admin") {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: "Email is required" });

    // Ends the admin's sessions BEFORE deleting the row (their JWT keeps role "admin" until it
    // expires; withFreshScopes only drops scopes). See removeAdminAndSessions in _sessions.js.
    const removed = await removeAdminAndSessions(supabase, email);
    if (!removed.ok) {
      console.error("[admin] remove_admin failed at", removed.stage, removed.error?.message || removed.error);
      return res.status(500).json({
        error: removed.stage === "revoke" ? "Failed to end the admin's sessions" : "Failed to remove admin",
      });
    }

    await auditAs(supabase, payload, { action: "admin_remove", target: String(email).toLowerCase() });
    return res.status(200).json({ success: true });
  }

  if (action === "update_scopes") {
    const { email, scopes } = req.body;
    if (!email || !Array.isArray(scopes)) {
      return res
        .status(400)
        .json({ error: "Email and valid scopes array are required" });
    }

    // The value before the change, for the audit log (a failed read only loses the "before").
    let before;
    try {
      const { data: prev } = await supabase
        .from("admin_users")
        .select("allowed_scopes")
        .eq("email", email.toLowerCase())
        .maybeSingle();
      before = prev ? prev.allowed_scopes ?? null : undefined;
    } catch {
      before = undefined;
    }

    const { data, error } = await supabase
      .from("admin_users")
      .update({ allowed_scopes: scopes })
      .eq("email", email.toLowerCase())
      .select("allowed_scopes")
      .single();

    if (error) {
      return res.status(500).json({ error: "Failed to update admin scopes" });
    }

    await auditAs(supabase, payload, {
      action: "admin_scopes_change",
      target: email.toLowerCase(),
      // null = "every scope" (the column default); undefined (unknown) is dropped from the JSON.
      meta: { before, after: data.allowed_scopes ?? null },
    });
    return res.status(200).json({ success: true, allowed_scopes: data.allowed_scopes });
  }

  if (action === "save_college") {
    const { id, name, education_type = "University", year_count, terms, is_active = true } = req.body;
    const cleanName = String(name || "").trim().replace(/\s+/g, " ");
    const years = Number(year_count);
    const cleanTerms = Array.isArray(terms) ? terms.map(Number).filter(Number.isInteger) : [];

    if (!cleanName || !/^(University|Primary|Middle|High)$/.test(education_type)) {
      return res.status(400).json({ error: "Invalid college data" });
    }
    if (!Number.isInteger(years) || years < 1 || years > 12) {
      return res.status(400).json({ error: "Year count must be between 1 and 12" });
    }
    if (!cleanTerms.length || cleanTerms.some((term) => term < 1 || term > 4)) {
      return res.status(400).json({ error: "Select at least one valid term" });
    }

    const values = {
      name: cleanName,
      normalized_name: normalizeCollegeName(cleanName),
      education_type,
      year_count: years,
      terms: [...new Set(cleanTerms)].sort((a, b) => a - b),
      is_active: Boolean(is_active),
      updated_at: new Date().toISOString(),
    };
    const query = id
      ? supabase.from("colleges").update(values).eq("id", id)
      // payload.sub was never a real JWT claim (see api/auth.js's jwt.sign()
      // call — no `sub` field is ever set), so this always inserted
      // created_by: null. payload.id (admin_users.id, added to the JWT
      // alongside the college-management actions above) is the field that
      // actually carries this.
      : supabase.from("colleges").insert({ ...values, created_by: payload.id || null });
    const { data, error } = await query
      .select("id, education_type, name, normalized_name, year_count, terms, is_active")
      .single();

    if (error) {
      if (error.code === "23505") return res.status(400).json({ error: "A college with this name already exists" });
      return res.status(500).json({ error: "Failed to save college" });
    }
    return res.status(200).json({ college: data });
  }

  if (action === "delete_college") {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: "College ID is required" });
    const { error } = await supabase
      .from("colleges")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) return res.status(500).json({ error: "Failed to deactivate college" });
    return res.status(200).json({ success: true });
  }

  if (action === "approve_admin_request") {
    const { requestId, scopes } = req.body;
    if (!requestId) return res.status(400).json({ error: "Request ID is required" });

    const { data: request } = await supabase
      .from("admin_requests")
      .select("email, full_name, status")
      .eq("id", requestId)
      .maybeSingle();
    if (!request) return res.status(404).json({ error: "Request not found" });
    if (request.status !== "pending") return res.status(400).json({ error: "Request already reviewed" });

    const { error: insertErr } = await supabase
      .from("admin_users")
      .insert([{
        email: request.email,
        added_by: payload.email,
        display_name: request.full_name,
        allowed_scopes: scopes || ["Primary", "Middle", "High", "University", "Featured"],
      }]);
    if (insertErr) {
      if (insertErr.code === "23505") {
        return res.status(400).json({ error: "Admin already exists" });
      }
      return res.status(500).json({ error: "Failed to add admin" });
    }

    await supabase.from("admin_requests").update({
      status: "approved",
      reviewed_by: payload.email,
      reviewed_at: new Date().toISOString(),
    }).eq("id", requestId);

    return res.status(200).json({ success: true });
  }

  if (action === "reject_admin_request") {
    const { requestId } = req.body;
    if (!requestId) return res.status(400).json({ error: "Request ID is required" });

    const { error } = await supabase.from("admin_requests").update({
      status: "rejected",
      reviewed_by: payload.email,
      reviewed_at: new Date().toISOString(),
    }).eq("id", requestId);
    if (error) return res.status(500).json({ error: "Failed to reject request" });

    return res.status(200).json({ success: true });
  }

  if (action === "delete_admin_request") {
    const { requestId } = req.body;
    if (!requestId) return res.status(400).json({ error: "Request ID is required" });

    const { error } = await supabase.from("admin_requests").delete().eq("id", requestId);
    if (error) return res.status(500).json({ error: "Failed to delete request" });

    return res.status(200).json({ success: true });
  }

  return res.status(400).json({ error: "Invalid action" });
}

async function handleControl(req, res) {
  applyCors(req, res);

  if (req.method === "OPTIONS") return res.status(200).end();

  let payload;
  try {
    payload = await requireAdminLive(req);
  } catch (err) {
    if (handleAuthError(err, res)) return;
    return res.status(500).json({ error: "Internal server error" });
  }

  // Only developers can access this API.
  if (!payload.isOwner) {
    return res.status(403).json({ error: "You do not have owner privileges" });
  }

  if (envGuard(res)) return;
  const supabase = makeClient("service");

  if (req.method === "GET") return handleControlGet(req, res, payload, supabase);
  if (req.method === "POST") return handleControlPost(req, res, payload, supabase);

  return res.status(405).json({ error: "Method not allowed" });
}

// =============================================================================
// Public admin-request submission (no JWT required)
// =============================================================================

/**
 * Puts a "new admin request" row in every developer's notification center. Several unread
 * requests merge into one row (group_key) that counts them. Never throws: a failed
 * notification must not fail the person's request.
 */
async function notifyDevelopersOfAdminRequest(supabase, fullName, college) {
  try {
    const owners = getOwnerEmails();
    if (!owners.length) return;
    const { data } = await supabase.from("admin_users").select("id, email");
    const devs = (data || []).filter((r) => r.email && owners.includes(r.email.trim().toLowerCase()));
    await Promise.all(
      devs.map((d) =>
        pushNotification(supabase, d.id, {
          type: "admin_request",
          title: "طلب انضمام جديد كمشرف",
          body: college ? `${fullName} — ${college}` : fullName,
          href: "/control",
          meta: { name: fullName, college },
          groupKey: "admin_request",
        }),
      ),
    );
  } catch (e) {
    console.error("[admin] request notification failed:", e?.message || e);
  }
}

async function handleAdminRequest(req, res) {
  applyCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { email, fullName, college, reason, notes } = req.body || {};

  if (!email || typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return res.status(400).json({ error: "يرجى إدخال بريد إلكتروني صالح" });
  }
  if (!fullName || typeof fullName !== "string" || fullName.trim().length < 1 || fullName.trim().length > 100) {
    return res.status(400).json({ error: "يرجى إدخال الاسم الكامل (1-100 حرف)" });
  }
  if (!reason || typeof reason !== "string" || reason.trim().length < 10 || reason.trim().length > 1000) {
    return res.status(400).json({ error: "يرجى كتابة سبب الطلب (10-1000 حرف)" });
  }
  if (college && (typeof college !== "string" || college.trim().length > 200)) {
    return res.status(400).json({ error: "اسم الكلية/المرحلة طويل جداً (الحد الأقصى 200 حرف)" });
  }
  if (notes && (typeof notes !== "string" || notes.trim().length > 500)) {
    return res.status(400).json({ error: "الملاحظات طويلة جداً (الحد الأقصى 500 حرف)" });
  }

  const normalizedEmail = email.trim().toLowerCase();

  if (envGuard(res)) return;
  const supabase = makeClient("service");

  // Check if already an admin
  const { data: existingAdmin } = await supabase
    .from("admin_users")
    .select("id")
    .eq("email", normalizedEmail)
    .maybeSingle();
  if (existingAdmin) {
    return res.status(400).json({ error: "هذا البريد الإلكتروني مسجل بالفعل كمشرف" });
  }

  // Check for existing pending request
  const { data: existingRequest } = await supabase
    .from("admin_requests")
    .select("id")
    .eq("email", normalizedEmail)
    .eq("status", "pending")
    .maybeSingle();
  if (existingRequest) {
    return res.status(400).json({ error: "يوجد طلب انضمام معلّق بالفعل لهذا البريد الإلكتروني" });
  }

  const { error } = await supabase.from("admin_requests").insert({
    email: normalizedEmail,
    full_name: fullName.trim(),
    college: college ? college.trim() : null,
    reason: reason.trim(),
    notes: notes ? notes.trim() : null,
  });

  if (error) {
    console.error("[admin] Failed to insert admin request:", error.message);
    return res.status(500).json({ error: "فشل في تقديم الطلب. حاول مرة أخرى لاحقاً." });
  }

  await notifyDevelopersOfAdminRequest(supabase, fullName.trim(), college ? college.trim() : "");

  return res.status(200).json({ success: true });
}

// =============================================================================
// Item-management actions (trash list/restore/empty/settings, folder/course
// soft-delete, move-item, rename-item) — see docs/plans/Admin actions and
// deletion flow for quizzes.md §2.
//
// Unlike handleControl (developer-only), these reuse the exact 3-tier
// authorization already proven out in college-quiz.js's handleDeleteQuiz
// (owner -> creator/uploader -> scope match), generalized to
// folders/courses via isAuthorizedForItem() in api/_trash.js. Only
// trash-settings (retention days) stays developer-only, since it's a
// platform-wide knob, not a per-item action.
// =============================================================================

const ITEM_ACTIONS = new Set([
  "trash-list",
  "trash-restore",
  "trash-empty",
  "trash-settings",
  "audit-log-list",
  "scope-stats",
  "delete-folder",
  "delete-course",
  "move-item",
  "rename-item",
  "update-item-metadata",
  "update-quiz",
  "create-lesson",
  "get-lesson",
  "list-lessons",
  "update-lesson",
  "set-lesson-video",
  "delete-lesson",
  "list-notebooks",
  "get-notebook",
  "create-notebook",
  "update-notebook",
  "delete-notebook",
  "publish-youtube",
  "list-youtube-public",
  "unpublish-youtube",
  "move-items",
  "refresh-youtube-metadata",
  ...STORAGE_ACTIONS,
  ...RESULT_VIDEO_ACTIONS,
  ...NOTIFICATION_ACTIONS,
]);

async function fetchItemForAuth(supabase, itemType, itemId) {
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

// ── action=scope-stats ───────────────────────────────────────────────────────
// Content and open-report counts per scope for the /admin dashboard. ONE SQL call
// (admin_scope_stats, migration 20261129120000). A developer sees every scope; everyone else only
// the scopes they hold right now (withFreshScopes), and none when they hold none.
async function handleScopeStats(req, res, adminPayload, supabase) {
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

// ── action=trash-list ────────────────────────────────────────────────────────
// Lists trash_items, scoped by the caller's allowed_scopes unless they're an
// owner (same scoping semantics as the rest of item-management). Opportunis-
// tically sweeps expired rows first (see sweepExpiredTrash's doc comment for
// why this is a lazy vacuum-on-access rather than a scheduled job).
async function handleTrashList(req, res, adminPayload, adminId, supabase) {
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

// ── action=trash-restore ─────────────────────────────────────────────────────
// Body: { trashItemId } — restores that item AND every other row sharing its
// batch_id (a cascade-trashed folder/course brings its whole subtree back
// together). Falls back to "restore to root/course-level" when the original
// parent_folder_id/course_id no longer exists (it may itself have been
// purged since).
const TRASH_BULK_MAX = 50;

/** A minimal `res` that records status + body, so the single-item restore can be reused per id. */
function captureRes() {
  const c = { status: 200, body: null };
  const r = {
    status(s) { c.status = s; return r; },
    json(b) { c.body = b; return r; },
  };
  return { c, r };
}

const trashRowName = (row) =>
  row?.snapshot?.title || row?.snapshot?.name || row?.snapshot?.data?.meta?.title || "بدون اسم";

// Body: { trashItemId } (one item + its batch) or { trashItemIds: [...] } (several, up to 50).
// Authorization is per item, exactly as for a single restore (restoreTrashAnchor). ONE audit row
// per request.
async function handleTrashRestore(req, res, adminPayload, adminId, supabase) {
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

// ── action=trash-empty ───────────────────────────────────────────────────────
// Body: { trashItemId } (purge one item + its batch) OR { all: true } (purge
// everything in the caller's scope). Permanently deletes trash_items rows
// AND cleans up any associated quiz media.
async function handleTrashEmpty(req, res, adminPayload, adminId, supabase) {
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

// ── action=trash-settings ────────────────────────────────────────────────────
// GET-like (no body beyond action) returns the current retention window;
// providing { retentionDays } updates it. developer-only — a platform-wide knob,
// not a per-item action.
async function handleTrashSettings(req, res, adminPayload, adminId, supabase) {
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

// ── action=delete-folder / delete-course ─────────────────────────────────────
// Soft-deletes the folder/course itself AND cascades to every quiz/subfolder
// nested under it (to any depth), all sharing one batch_id so the whole tree
// restores or purges together (see api/_trash.js#collectCascadeItems and the
// migration's batch_id comment).
async function handleDeleteTree(req, res, adminPayload, adminId, supabase, itemType) {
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

// ── action=move-item ──────────────────────────────────────────────────────────
// Body: { itemType: 'quiz'|'folder', itemId, targetFolderId, targetCourseId }
// targetFolderId null = move directly under targetCourseId (root of that
// course). Courses themselves are never move-item targets (see
// canPlaceItemServer) — they're always top-level.
// Shared by move-item and move-items so both apply EXACTLY the same validation. Returns
// { status: 200 } on success or { status, error } (Arabic) on failure; never writes to `res`.
// `ctx.destinations` (optional) memoizes the destination lookups across one bulk request.
async function moveOneItem(supabase, adminPayload, adminId, { itemType, itemId, targetFolderId = null, targetCourseId }, ctx = {}) {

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

async function handleMoveItem(req, res, adminPayload, adminId, supabase) {
  const result = await moveOneItem(supabase, adminPayload, adminId, req.body || {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  return res.status(200).json({ success: true });
}

// ── action=move-items ─────────────────────────────────────────────────────────
// Body: { items: [{ itemType, itemId }] (1..50), targetFolderId, targetCourseId }
// One destination for the whole request. Each item runs through moveOneItem (the same code path
// as move-item, authorization included, evaluated against the freshly re-read scopes), one after
// the other so later items see earlier moves (name collisions, folder cycles). One HTTP call,
// per-item results, one audit row.
const MOVE_ITEMS_MAX = 50;

async function handleMoveItems(req, res, adminPayload, adminId, supabase) {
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

// ── action=rename-item ────────────────────────────────────────────────────────
// Body: { itemType: 'quiz'|'folder'|'course', itemId, newName }
// Quizzes are renamed via their `title` column (meta.title inside `data` is
// left as-is — the manifest/render paths read the column, not the JSONB
// field, for title; see quizManifest.js). Folders/courses use `name`.
async function handleRenameItem(req, res, adminPayload, adminId, supabase) {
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

// ── action=update-item-metadata ──────────────────────────────────────────────
// Shared metadata editor for platform quizzes and lessons. This intentionally
// updates only description/source, preserving the content and placement.
async function handleUpdateItemMetadata(req, res, adminPayload, adminId, supabase) {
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

// ── action=update-quiz ──────────────────────────────────────────────────────
// Body: { id: <quizzes.id UUID>, quiz: {meta, stats, questions} } — the same
// {meta, stats, questions} shape validated by _validateQuiz.js on the create
// path (upload-quiz.js), built client-side by create-quiz.js's
// buildQuizPayload() for its edit-mode save. `id` is the Supabase row UUID
// (what ?id=<dbId>&mode=edit carries and what loadFullQuizData/
// loadDbQuizData already fetch by) — NOT the 8-char data.meta.id used by
// college-quiz.js's handleDeleteQuiz, which looks the row up a different
// way (data->meta->>id) since DELETE only ever gets that shorter public ID
// from the client. Both identify the same row; callers must send the one
// this action expects.
//
// Fields intentionally NOT touched by an edit-mode save:
//   - path/filename/category/subject/subfolder/college/year/term/course_id/
//     folder_id — placement is changed only via action=move-item, never as
//     a side effect of editing content. Re-deriving fullPath/filename here
//     from a possibly-changed title (the way upload-quiz.js does on create)
//     would silently relocate the quiz's storage path, which move-item's
//     own path bookkeeping doesn't expect.
//   - uploaded_by/author_id — ownership never changes via an edit.
//   - password — see below.
//
// Password semantics: the client never gets to see the existing hash
// (quiz-data-loader.js's public read selects `id, data` only — password is
// stored in its own column, hashed, and stripped out of `data` at upload
// time by upload-quiz.js), so the edit form's password field always starts
// blank. That makes "blank" ambiguous between "leave the password alone"
// and "remove the password" — resolved via an explicit clearPassword flag
// from the client (rather than inferring intent from an empty string) so
// there's no silent password removal just because the admin didn't retype
// it. A non-empty meta.password re-hashes and replaces it, same as create.
async function handleUpdateQuiz(req, res, adminPayload, adminId, supabase) {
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

// =============================================================================
// Lesson authoring actions (create-lesson / update-lesson / delete-lesson)
// — see docs/plans/lessons-feature-plan.md's Phase 3 item 4. Follow the
// exact existing pattern of handleRenameItem/handleMoveItem/handleUpdateQuiz
// above: auth-check via fetchItemForAuth + isAuthorizedForItem, validation
// via a shared validator (_validateLesson.js here, mirroring
// _validateQuiz.js), a Supabase write, and friendly error mapping —
// nothing here is a new authorization model.
//
// Like quizzes, lessons remain unscored. Lesson password updates use the
// explicit `password` / `clearPassword` flags below, while no points/level
// side effects are ever generated by lesson editing.
// =============================================================================

/**
 * Confirms targetFolderId (when given) actually exists and belongs to
 * targetCourseId — the same destination-integrity check handleMoveItem
 * already does inline for move-item, extracted here since create-lesson
 * needs the identical check on first placement (there's no existing row to
 * move FROM, but the destination still has to be validated the same way).
 * @returns {Promise<{ok: true}|{ok: false, error: string}>}
 */
async function validateLessonPlacement(supabase, targetCourseId, targetFolderId) {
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

const LESSON_SLUG_RE = /^[a-z0-9\u0621-\u064a]+(?:-[a-z0-9\u0621-\u064a]+)*$/;
const UUID_SHAPE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates an optional lesson slug. The viewer and render-course.js decide
 * whether /lesson/:x is an id or a slug by UUID shape, and look slugs up with
 * maybeSingle() — so a UUID-shaped slug would be read as an id, and a duplicate
 * slug would make the lookup error out. Both are rejected here; the partial
 * unique index in 20260919130000_lesson_slug_unique.sql is the race backstop.
 * @returns {Promise<{ok:true, slug:string|null}|{ok:false, error:string}>}
 */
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

// ── action=create-lesson ────────────────────────────────────────────────────
// Body: { title, content, description?, source?, courseId, folderId?, slug?, readerPrefsDefault?, passwordHash? }
// courseId is required (a lesson can go directly under a course or under
// any folder, never top-level-only — see canPlaceItemServer); folderId null
// means "directly under the course."
// ── Published YouTube videos and playlists (youtube_public) ─────────────────
// Metadata is fetched by the admin's browser through /api/youtube, so this
// server never needs the YouTube key. Every field is re-validated here.
const YT_PUBLISHED_COLUMNS = "id, kind, youtube_id, playlist_id, title, channel_title, channel_thumbnail_url, course_id, folder_id, item_count, total_count, partial, created_at, unavailable_at, refreshed_at, title_edited, description_edited";

async function handlePublishYoutube(req, res, adminPayload, adminId, supabase) {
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

async function handleListYoutubePublished(req, res, adminPayload, adminId, supabase) {
  const { courseId = null } = req.body || {};
  let q = supabase.from("youtube_public").select(YT_PUBLISHED_COLUMNS).order("created_at", { ascending: false }).limit(200);
  if (courseId) q = q.eq("course_id", courseId);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: "تعذّر تحميل المحتوى المنشور." });
  return res.status(200).json({ items: data || [] });
}

async function handleUnpublishYoutube(req, res, adminPayload, adminId, supabase) {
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

// ── action=refresh-youtube-metadata ──────────────────────────────────────────
// Manual only. Body: { items: [{ id, state: "ok", meta } | { id, state: "missing" }] } (1..200), built
// by the admin's browser from /api/youtube answers (`missing` = ids YouTube no longer returns).
// Ids the browser could not fetch (network/quota) are simply not sent. Edited title/description are
// skipped, rows are never deleted, one audit row per request.
async function handleRefreshYoutubeMetadata(req, res, adminPayload, adminId, supabase) {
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
  const counts = { updated: 0, unavailable: 0, restored: 0, stillUnavailable: 0, failed: 0 };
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
    results.push({ id, ok: true, outcome });
  }

  await auditAs(supabase, adminPayload, { action: "youtube_refresh", target: `${byId.size}`, meta: { requested: byId.size, ...counts } }, adminId);
  return res.status(200).json({ success: true, ...counts, results });
}

async function handleCreateLesson(req, res, adminPayload, adminId, supabase) {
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

// ── action=update-lesson ────────────────────────────────────────────────────
// Body: { id, title, content, description?, source?, slug?, readerPrefsDefault?, passwordHash?, clearPassword? }
// Placement (courseId/folderId) is changed only via action=move-item, never
// as a side effect of an editing save — same convention as
// handleUpdateQuiz's header comment on this exact point for quizzes.
async function handleUpdateLesson(req, res, adminPayload, adminId, supabase) {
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

// ── action=set-lesson-video ─────────────────────────────────────────────────
// Body: { id, url, info, top, bottom } or { id, remove: true }. The three flags
// are the wanted state: an unticked "info" clears lessons.youtube_url, an
// unticked "top"/"bottom" removes the block this feature added there.
async function handleSetLessonVideo(req, res, adminPayload, adminId, supabase) {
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

// ── action=delete-lesson ────────────────────────────────────────────────────
// Body: { id }
// A lesson has no cascade of its own (it's a leaf — see the plan's ground
// rules on lessons never being a hierarchy level), so this is a direct
// single-row soft-delete, unlike handleDeleteTree's folder/course cascade.
async function handleDeleteLesson(req, res, adminPayload, adminId, supabase) {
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

/** Loose plain-object check for the optional readerPrefsDefault field — a
 * small author-set font/highlight seed (see the lessons migration), never
 * validated beyond "don't store something that isn't a plain object,"
 * since the actual choices it can carry are a closed, small set already
 * enumerated client-side in lesson-reader-prefs.js's FONT_CHOICES/
 * HIGHLIGHT_CHOICES — an invalid id there just falls back to a default, it
 * can't cause harm, so there's nothing worth a stricter whitelist here. */
function isPlainObjectLoose(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hashLessonPasswordDigest(passwordHash) {
  return crypto.createHash("sha256").update(passwordHash, "utf8").digest("hex");
}

function stripLessonSecrets(row) {
  if (!row) return row;
  const { password_hash: _passwordHash, ...safe } = row;
  return { ...safe, passwordProtected: Boolean(row.password_hash) };
}

/** Reject recursive/self lesson embedding on the publish path. Missing target
 * lessons are intentionally non-fatal so old/stale blocks can render a
 * fallback card instead of making an otherwise valid lesson unpublishable. */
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

async function handleListLessons(req, res, adminPayload, adminId, supabase) {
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

// Quiz payload for the editor. Browsers can no longer read quizzes.data
// directly (migration 20261118120000: protected quizzes hide their questions
// until the password is verified), so authorized admins load it here. The
// password itself is never returned, only whether one is set.
// Body: { id }
async function handleGetQuiz(req, res, adminPayload, adminId, supabase) {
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

async function handleGetLesson(req, res, adminPayload, adminId, supabase) {
  const id = req.body?.id;
  if (!id) return res.status(400).json({ error: "معرف الدرس مطلوب." });
  const fetched = await fetchItemForAuth(supabase, "lesson", id);
  if (!fetched) return res.status(404).json({ error: "الدرس غير موجود." });
  if (!isAuthorizedForItem(adminPayload, adminId, { creatorId: fetched.creatorId, educationType: fetched.educationType })) {
    return res.status(403).json({ error: "ليس لديك صلاحية لعرض هذا الدرس." });
  }
  return res.status(200).json({ lesson: stripLessonSecrets(fetched.row) });
}

// =============================================================================
// Notebook authoring actions (list/get/create/update/delete-notebook) — see
// docs/plans/matlab-notebook-integration.md Phase 1. Same authorization model
// as lessons (fetchItemForAuth + isAuthorizedForItem), validated through
// _validateNotebook.js (shared content-rules), written only through this API.
// Notebooks are never scored: nothing here touches points/levels/attempts.
// =============================================================================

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

// Body: { title, runtime, content, description?, source?, courseId, folderId?, slug? }
async function handleCreateNotebook(req, res, adminPayload, adminId, supabase) {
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

// Body: { id, title, runtime, content, description?, source?, slug? }
// Placement is changed only via move-item, never as a side effect of a save.
async function handleUpdateNotebook(req, res, adminPayload, adminId, supabase) {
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

// Body: { id } — single-row soft delete into trash_items (full row snapshot).
async function handleDeleteNotebook(req, res, adminPayload, adminId, supabase) {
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

async function handleListNotebooks(req, res, adminPayload, adminId, supabase) {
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

async function handleGetNotebook(req, res, adminPayload, adminId, supabase) {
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

async function handleItemActions(req, res) {
  applyCors(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  let payload;
  try {
    payload = await requireAdminLive(req);
  } catch (err) {
    if (handleAuthError(err, res)) return;
    return res.status(500).json({ error: "Internal server error" });
  }

  if (envGuard(res)) return;
  const supabase = makeClient("service");
  // Re-read the admin's scopes so a developer's change applies immediately (see withFreshScopes).
  payload = await withFreshScopes(supabase, payload);
  const adminId = await resolveAdminId(supabase, payload);
  const { action } = req.body || {};

  if (action === "trash-list") return handleTrashList(req, res, payload, adminId, supabase);
  if (action === "trash-restore") return handleTrashRestore(req, res, payload, adminId, supabase);
  if (action === "trash-empty") return handleTrashEmpty(req, res, payload, adminId, supabase);
  if (action === "trash-settings") return handleTrashSettings(req, res, payload, adminId, supabase);
  if (action === "audit-log-list") return handleAuditList(req, res, payload, supabase);
  if (action === "scope-stats") return handleScopeStats(req, res, payload, supabase);
  if (action === "delete-folder") return handleDeleteTree(req, res, payload, adminId, supabase, "folder");
  if (action === "delete-course") return handleDeleteTree(req, res, payload, adminId, supabase, "course");
  if (action === "move-item") return handleMoveItem(req, res, payload, adminId, supabase);
  if (action === "move-items") return handleMoveItems(req, res, payload, adminId, supabase);
  if (action === "refresh-youtube-metadata") return handleRefreshYoutubeMetadata(req, res, payload, adminId, supabase);
  if (action === "rename-item") return handleRenameItem(req, res, payload, adminId, supabase);
  if (action === "update-item-metadata") return handleUpdateItemMetadata(req, res, payload, adminId, supabase);
  if (action === "update-quiz") return handleUpdateQuiz(req, res, payload, adminId, supabase);
  if (action === "get-quiz") return handleGetQuiz(req, res, payload, adminId, supabase);
  if (action === "list-lessons") return handleListLessons(req, res, payload, adminId, supabase);
  if (action === "get-lesson") return handleGetLesson(req, res, payload, adminId, supabase);
  if (action === "create-lesson") return handleCreateLesson(req, res, payload, adminId, supabase);
  if (action === "update-lesson") return handleUpdateLesson(req, res, payload, adminId, supabase);
  if (action === "set-lesson-video") return handleSetLessonVideo(req, res, payload, adminId, supabase);
  if (action === "delete-lesson") return handleDeleteLesson(req, res, payload, adminId, supabase);
  if (action === "list-notebooks") return handleListNotebooks(req, res, payload, adminId, supabase);
  if (action === "get-notebook") return handleGetNotebook(req, res, payload, adminId, supabase);
  if (action === "create-notebook") return handleCreateNotebook(req, res, payload, adminId, supabase);
  if (action === "update-notebook") return handleUpdateNotebook(req, res, payload, adminId, supabase);
  if (action === "delete-notebook") return handleDeleteNotebook(req, res, payload, adminId, supabase);
  if (action === "publish-youtube") return handlePublishYoutube(req, res, payload, adminId, supabase);
  if (action === "list-youtube-public") return handleListYoutubePublished(req, res, payload, adminId, supabase);
  if (action === "unpublish-youtube") return handleUnpublishYoutube(req, res, payload, adminId, supabase);
  if (STORAGE_ACTIONS.has(action)) return handleStorageAction(req, res, action, adminId, supabase, payload);
  if (RESULT_VIDEO_ACTIONS.has(action)) return handleResultVideoAction(req, res, action, adminId, supabase, payload);
  if (NOTIFICATION_ACTIONS.has(action)) return handleNotificationAction(req, res, action, payload, adminId, supabase);

  return res.status(400).json({ error: "Invalid action" });
}

// =============================================================================
// admin-stats handlers (public/admin stats, leaderboard, uploads, sync)
// =============================================================================

// ── POST: write path for the owner's own admin_users row ────────────────────
// Two independent things can be synced here, either together or alone:
//   1. Progress mirror (totalPoints/totalQuizzes/totalBadges/currentLevel) —
//      local (gameEngine/localStorage) is always the source of truth for
//      what's *displayed* on the owner's own dashboard. This just keeps the
//      DB row from being permanently stuck at its seeded/zero values, since
//      visitor view and the leaderboard read from this row.
//   2. avatarUrl — persisted here (rather than a new endpoint, mindful of
//      the Vercel function-count limit) when an admin/dev picks/uploads an
//      avatar via avatarPicker.js. Regular/anonymous users have no DB row
//      to write to, so this only ever applies to authenticated admins.
// Both are scoped to the caller's own JWT email — never trust an id/handle
// from the request body, so one admin can't overwrite another's row.
async function handleStatsSync(req, res) {
  let payload;
  try {
    payload = await requireAdminLive(req);
  } catch (err) {
    if (handleAuthError(err, res)) return;
    return res.status(401).json({ error: "غير مصرح" });
  }

  // Server-owned profile operations (attempt history, image upload) — see
  // supabase/migrations/20261203090000_profiles_attempts_media.sql.
  const opAction = req.body && req.body.action;
  if (opAction === "attempts" || opAction === "upload-image" || opAction === "delete-attempt" || opAction === "attempts-list" || opAction === "creator-reports" || ADMIN_FOLLOW_ACTIONS[opAction]) {
    return handleAdminProfileOps(req, res, payload, opAction);
  }

  const {
    totalPoints,
    totalQuizzes,
    totalBadges,
    currentLevel,
    avatarUrl,
    thumbnailUrl,
    displayName,
    activityHeatmap,
    bio,
    handle,
    socialLinks,
    weeklyGoal,
  } = req.body || {};

  const hasProgressFields =
    totalPoints !== undefined ||
    totalQuizzes !== undefined ||
    totalBadges !== undefined ||
    currentLevel !== undefined;

  const isFiniteNonNegative = (n) =>
    typeof n === "number" && Number.isFinite(n) && n >= 0;
  const isPlainObject = (value) =>
    value && typeof value === "object" && !Array.isArray(value);

  const updates = {};

  // Never let an empty device wipe real progress: all-zero totals are ignored
  // when the stored row already has some.
  // Points/level/badges/heatmap are now written only by record_profile_attempts (server-side
  // history), so client-sent totals are ignored: two devices can no longer overwrite each other.
  let skipProgress = hasProgressFields || activityHeatmap !== undefined;
  if (false && hasProgressFields && !Number(totalPoints) && !Number(totalQuizzes) && !Number(totalBadges)) {
    const { data: cur } = await supabaseService
      .from("admin_users")
      .select("total_points, passed_quizzes, total_badges")
      .ilike("email", payload.email.trim().toLowerCase().replace(/[%_\\]/g, "\\$&"))
      .maybeSingle();
    if (cur && (cur.total_points > 0 || cur.passed_quizzes > 0 || cur.total_badges > 0)) skipProgress = true;
  }

  if (hasProgressFields && !skipProgress) {
    if (
      !isFiniteNonNegative(totalPoints) ||
      !isFiniteNonNegative(totalQuizzes) ||
      !isFiniteNonNegative(totalBadges) ||
      !isFiniteNonNegative(currentLevel)
    ) {
      return res.status(400).json({ error: "Invalid progress payload" });
    }
    updates.total_points = Math.round(totalPoints);
    updates.passed_quizzes = Math.round(totalQuizzes);
    updates.total_badges = Math.round(totalBadges);
    // Level is derived server-side from points (same formula as gameEngine.calculateLevel),
    // so a client can never post a level that disagrees with its points.
    updates.current_level = Math.max(1, Math.floor(Math.sqrt(updates.total_points / 100)));
  }

  if (activityHeatmap !== undefined && !(skipProgress)) {
    if (!isPlainObject(activityHeatmap)) {
      return res.status(400).json({ error: "Invalid activityHeatmap payload" });
    }
    for (const [key, value] of Object.entries(activityHeatmap)) {
      if (
        typeof key !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(key) ||
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0
      ) {
        return res
          .status(400)
          .json({ error: "Invalid activityHeatmap payload" });
      }
    }
    updates.activity_heatmap = activityHeatmap;
  }

  if (avatarUrl !== undefined) {
    // avatarEngine.saveAvatar() already validates/compresses before this
    // is ever called — here we just guard against obviously-wrong types
    // and an unbounded payload size reaching the DB.
    if (
      avatarUrl !== null &&
      (typeof avatarUrl !== "string" || avatarUrl.length > 500000)
    ) {
      return res.status(400).json({ error: "Invalid avatar payload" });
    }
    // Images live in Storage now; a base64 data URL is never persisted.
    if (typeof avatarUrl === "string" && avatarUrl.startsWith("data:")) {
      // ignored on purpose — client uploads via action=upload-image
    } else {
      updates.avatar_url = avatarUrl;
      if (avatarUrl === null) updates.avatar_object = null;
    }
  }

  if (thumbnailUrl !== undefined) {
    // Same shape/size contract as avatarUrl above: either a processed data
    // URL (avatarEngine.processImageFile, already validated/compressed) or
    // a relative path into public/assets/profile-featured/thumbnails/ (the
    // Featured Thumbnails picker) — both are plain strings well under this
    // cap, so the same guard covers both sources.
    if (
      thumbnailUrl !== null &&
      (typeof thumbnailUrl !== "string" || thumbnailUrl.length > 500000)
    ) {
      return res.status(400).json({ error: "Invalid thumbnail payload" });
    }
    if (typeof thumbnailUrl === "string" && thumbnailUrl.startsWith("data:")) {
      // ignored on purpose — client uploads via action=upload-image
    } else {
      updates.thumbnail_url = thumbnailUrl;
      if (thumbnailUrl === null) updates.thumbnail_object = null;
    }
  }

  if (displayName !== undefined) {
    if (displayName !== null && typeof displayName !== "string") {
      return res.status(400).json({ error: "Invalid display_name payload" });
    }
    updates.display_name = displayName;
  }

  // Profile description ("bio") — free text, editable any time from the
  // owner's own dashboard. NULL/empty string clears it (matches the
  // displayName/avatarUrl convention above: explicit null wipes the field
  // rather than being ignored).
  if (bio !== undefined) {
    if (bio !== null && typeof bio !== "string") {
      return res.status(400).json({ error: "Invalid bio payload" });
    }
    const cleanBio = bio === null ? null : bio.trim();
    if (cleanBio && cleanBio.length > MAX_BIO_LENGTH) {
      return res.status(400).json({
        error: `الوصف طويل جداً (الحد الأقصى ${MAX_BIO_LENGTH} حرف)`,
      });
    }
    updates.bio = cleanBio || null;
  }

  // Weekly goal (quizzes per week). Only touches the column when it is sent, so a deploy that
  // runs before migration 20261204090000 keeps every other profile edit working.
  if (weeklyGoal !== undefined) {
    const goal = Number(weeklyGoal);
    if (!Number.isInteger(goal) || goal < 1 || goal > 50) {
      return res.status(400).json({ error: "الهدف الأسبوعي يجب أن يكون بين 1 و 50" });
    }
    updates.weekly_goal = goal;
  }

  // Social links (LinkedIn, GitHub, Telegram, WhatsApp) — editable any time
  // from the owner's own dashboard. Allowed platforms are strictly limited.
  if (socialLinks !== undefined) {
    if (socialLinks !== null && (typeof socialLinks !== "object" || Array.isArray(socialLinks))) {
      return res.status(400).json({ error: "Invalid socialLinks payload" });
    }
    if (socialLinks === null) {
      updates.social_links = {};
    } else {
      const allowedKeys = ["linkedin", "github", "telegram", "whatsapp"];
      const cleanSocial = {};
      for (const key of allowedKeys) {
        const val = socialLinks[key];
        if (typeof val === "string") {
          const trimmed = val.trim();
          if (trimmed.length > 300) {
            return res.status(400).json({ error: `رابط ${key} طويل جداً (الحد الأقصى 300 حرف)` });
          }
          if (trimmed) {
            cleanSocial[key] = trimmed;
          }
        }
      }
      updates.social_links = cleanSocial;
    }
  }

  // Handle is claimed via claimHandle() below rather than a plain column
  // update — see api/_handle.js. This needs to happen before the generic
  // `updates` write below (or independently, if it's the only field being
  // changed), since it has its own validation/collision-retry path and its
  // own success/failure response shape.
  let claimedHandle;
  if (handle !== undefined) {
    if (handle === null) {
      return res.status(400).json({ error: "لا يمكن حذف المعرّف" });
    }
    const cleanHandle = slugifyHandle(handle);
    const format = validateHandleFormat(cleanHandle);
    if (!format.valid) {
      return res.status(400).json({ error: format.message });
    }

    // requireAdmin() only gives us the email claim, not the row id — fetch
    // it here (cheap, single lookup) since claimHandle needs the admin's
    // own id both to skip "is this candidate already mine" and to scope
    // the UPDATE.
    const normalizedEmailForId = payload.email
      .trim()
      .toLowerCase()
      .replace(/[%_\\]/g, "\\$&");
    const { data: selfRow, error: selfErr } = await supabaseService
      .from("admin_users")
      .select("id")
      .ilike("email", normalizedEmailForId)
      .maybeSingle();

    if (selfErr || !selfRow) {
      return res.status(404).json({ error: "Admin not found" });
    }

    const { handle: newHandle, error: claimErr } = await claimHandle(
      supabaseService,
      selfRow.id,
      cleanHandle,
      // Editing is a single explicit candidate the user typed, not an
      // auto-derived slug — don't silently rename it to "foo3" behind
      // their back. Only retry to recover from the exact-candidate race
      // with another request; a real conflict should be reported so the
      // user can pick a different handle themselves.
      1,
    );
    if (claimErr) {
      return res.status(409).json({ error: claimErr });
    }
    claimedHandle = newHandle;
  }

  if (Object.keys(updates).length === 0 && claimedHandle === undefined && skipProgress) {
    return res.status(200).json({ synced: false, skipped: true });
  }
  if (Object.keys(updates).length === 0 && claimedHandle === undefined) {
    return res.status(400).json({ error: "Nothing to sync" });
  }

  let updatedHandle = claimedHandle;
  if (Object.keys(updates).length > 0) {
    const normalizedEmail = payload.email
      .trim()
      .toLowerCase()
      .replace(/[%_\\]/g, "\\$&");
    // Level / badge notifications compare against what the row held BEFORE this sync.
    let before = null;
    if (updates.current_level !== undefined || updates.total_badges !== undefined) {
      const { data: prev } = await supabaseService
        .from("admin_users")
        .select("id, current_level, total_badges")
        .ilike("email", normalizedEmail)
        .maybeSingle();
      before = prev || null;
    }

    const { data: updated, error } = await supabaseService
      .from("admin_users")
      .update(updates)
      .ilike("email", normalizedEmail)
      .select("handle")
      .maybeSingle();

    if (error) {
      console.error("[admin] stats sync write failed", error);
      return res.status(500).json({ error: error.message });
    }
    if (!updated) {
      return res.status(404).json({ error: "Admin not found" });
    }
    if (updatedHandle === undefined) updatedHandle = updated.handle;

    // Only real increases from a known (> 0) previous value, so the first sync of a freshly
    // seeded row never announces "level 7" out of nowhere. dedupe_key: each value fires once.
    if (before?.id) {
      if (updates.current_level > 0 && before.current_level > 0 && updates.current_level > before.current_level) {
        await pushNotification(supabaseService, before.id, {
          type: "level_up",
          title: String(updates.current_level),
          href: "/profile",
          meta: { level: updates.current_level },
          dedupeKey: `level:${updates.current_level}`,
        });
      }
      if (updates.total_badges > 0 && before.total_badges > 0 && updates.total_badges > before.total_badges) {
        await pushNotification(supabaseService, before.id, {
          type: "badge",
          title: String(updates.total_badges),
          href: "/profile",
          meta: { total: updates.total_badges, gained: updates.total_badges - before.total_badges },
          dedupeKey: `badges:${updates.total_badges}`,
        });
      }
    }
  }

  return res.status(200).json({ synced: true, handle: updatedHandle });
}

async function handleStats(req, res) {
  if (req.method === "POST") {
    return handleStatsSync(req, res);
  }

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const supabase = supabaseAnon;
  const handle = req.query.handle;
  const id = req.query.id;

  const isPlatformStats = req.query.platformStats === "true";

  // ── Public platform stats (about.html) ──────────────────────────────────
  // Computed with the anon client (public/RLS-governed reads only) and
  // stripped of anything developer-only: no ownerEmail, and "creators" is a
  // plain count rather than the admin_users management list. This is the
  // only stats shape meant to be shown to every visitor, not just the
  // signed-in owner.
  if (isPlatformStats) {
    const { count: quizCount } = await supabase
      .from("quizzes")
      .select("id", { count: "exact", head: true });

    const { count: lessonCount } = await supabase
      .from("lesson_public")
      .select("id", { count: "exact", head: true });

    const { count: notebookCount } = await supabase
      .from("notebook_public")
      .select("id", { count: "exact", head: true });

    const { count: courseCount } = await supabase
      .from("courses")
      .select("id", { count: "exact", head: true });

    // Count education tracks represented by courses (e.g. University and
    // High), rather than college rows; some stages have no college record.
    const { data: courseTracks } = await supabase
      .from("courses")
      .select("education_type")
      .neq("education_type", "Featured");
    const uniqueEducationTracks = new Set((courseTracks || []).map((row) => row.education_type).filter(Boolean));

    // Tooltip data: the active tracks with how many courses each holds.
    const trackCounts = new Map();
    (courseTracks || []).forEach((row) => {
      if (row.education_type) trackCounts.set(row.education_type, (trackCounts.get(row.education_type) || 0) + 1);
    });
    const educationTracks = [...trackCounts.entries()]
      .map(([type, courses]) => ({ type, courses }))
      .sort((a, b) => b.courses - a.courses);

    const { count: creatorCount } = await supabase
      .from("admin_users")
      .select("id", { count: "exact", head: true });

    // Tooltip data: top creators by quizzes + lessons + notebooks. Same public fields the
    // ?leaderboard=true endpoint already exposes (never the email).
    const { data: creatorRows } = await supabase
      .from("admin_users")
      .select("display_name, handle, uploaded_quizzes, uploaded_lessons, uploaded_notebooks, avatar_url, thumbnail_url, email")
      .limit(200);
    const ownerEmailList = getOwnerEmails();
    const topCreators = (creatorRows || [])
      .map((row) => ({
        handle: row.handle || null,
        displayName: row.display_name || null,
        quizzes: row.uploaded_quizzes || 0,
        lessons: row.uploaded_lessons || 0,
        notebooks: row.uploaded_notebooks || 0,
        avatarUrl: row.avatar_url || row.thumbnail_url || null,
        isOwner: !!(row.email && ownerEmailList.includes(row.email.trim().toLowerCase())),
      }))
      .sort((a, b) => b.quizzes + b.lessons + b.notebooks - (a.quizzes + a.lessons + a.notebooks))
      .slice(0, 5);

    return res.status(200).json({
      totalQuizzes: quizCount ?? 0,
      totalLessons: lessonCount ?? 0,
      totalNotebooks: notebookCount ?? 0,
      totalCourses: courseCount ?? 0,
      totalEducationTracks: uniqueEducationTracks.size,
      totalCreators: creatorCount ?? 0,
      educationTracks,
      topCreators,
    });
  }

  const isLeaderboard = req.query.leaderboard === "true";

  if (isLeaderboard) {
    const { data, error } = await supabase
      .from("admin_users")
      .select(
        "display_name, handle, uploaded_quizzes, uploaded_lessons, uploaded_notebooks, current_level, avatar_url, thumbnail_url, total_points, email",
      )
      .not("handle", "is", null)
      .neq("handle", "")
      .order("uploaded_quizzes", { ascending: false })
      // Admin rows are few. Pull them all and rank by quizzes + lessons + notebooks in
      // JS below (PostgREST can't order by a sum of three columns), then keep
      // the top 10 — so a lesson- or notebook-heavy admin isn't cut off by the SQL order.
      .limit(200);

    if (error) {
      return res.status(500).json({ error: error.message });
    }

    // Shape to match what the client (Top Admins gallery) reads: totalQuizzes,
    // totalLessons, totalNotebooks, and displayName.
    // Exclude uninitialized admins who have no public handle / have never signed in.
    const ownerEmails = getOwnerEmails();
    const leaderboard = (data || [])
      .filter((row) => row.handle && row.handle.trim())
      .slice()
      .sort(
        (a, b) =>
          (b.uploaded_quizzes || 0) +
          (b.uploaded_lessons || 0) +
          (b.uploaded_notebooks || 0) -
          ((a.uploaded_quizzes || 0) + (a.uploaded_lessons || 0) + (a.uploaded_notebooks || 0)),
      )
      .slice(0, 10)
      .map((row) => ({
      handle: row.handle,
      displayName: row.display_name || null,
      totalQuizzes: row.uploaded_quizzes || 0,
      totalLessons: row.uploaded_lessons || 0,
      totalNotebooks: row.uploaded_notebooks || 0,
      currentLevel: row.current_level || 1,
      avatarUrl: row.avatar_url || null,
      thumbnailUrl: row.thumbnail_url || null,
      totalPoints: row.total_points || 0,
      role: "admin",
      isOwner: !!(
        row.email && ownerEmails.includes(row.email.trim().toLowerCase())
      ),
    }));

    return res.status(200).json(leaderboard);
  }

  // ── Uploaded Quizzes History ────────────────────────────────────────────
  // ?uploads=true&handle=X (or Bearer token for the owner's own dashboard).
  // Reuses this route's existing handle/JWT resolution below rather than a
  // dedicated endpoint, mindful of the Vercel function-count limit — same
  // reasoning as avatarUrl/thumbnailUrl sharing the POST path above.
  const isUploads = req.query.uploads === "true";

  let adminUser = null;

  if (id) {
    const { data } = await supabase
      .from("admin_users")
      .select(
        "id, display_name, bio, total_points, passed_quizzes, total_badges, current_level, handle, email, avatar_url, thumbnail_url, uploaded_quizzes, uploaded_lessons, uploaded_notebooks, social_links, activity_heatmap",
      )
      .eq("id", id)
      .maybeSingle();
    adminUser = data;
  } else if (handle) {
    // Find admin id and stats
    const normalizedHandle = handle
      .trim()
      .toLowerCase()
      .replace(/[%_\\]/g, "\\$&");
    const { data } = await supabase
      .from("admin_users")
      .select(
        "id, display_name, bio, total_points, passed_quizzes, total_badges, current_level, handle, email, avatar_url, thumbnail_url, uploaded_quizzes, uploaded_lessons, uploaded_notebooks, social_links, activity_heatmap",
      )
      .ilike("handle", normalizedHandle)
      .maybeSingle();
    adminUser = data;
  } else {
    // If no handle provided, try to resolve via JWT Authorization header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.split(" ")[1];
      try {
        // Only used to find WHICH admin row to return, and that row is the same public
        // profile data /@handle serves to anyone. Strict verification here made an expired
        // (not yet renewed) token return 401 and left the owner's dashboard empty, so the
        // payload is decoded leniently, as before. Writes (POST) still verify fully.
        const payload = JSON.parse(
          Buffer.from(token.split(".")[1], "base64").toString("utf8"),
        );
        if (payload.email) {
          // admin_users.email is stored as entered (e.g. at signup time), while
          // the JWT's email claim may come from a different casing (OAuth
          // providers, Supabase auth, manual entry, etc). A plain `.eq()` is
          // case-sensitive, so an admin/dev could authenticate successfully
          // yet never resolve a row here -> silent 404 -> no handle shown.
          // Use ilike with an escaped, trimmed, lowercased value for a safe
          // case-insensitive exact match instead.
          const normalizedEmail = payload.email
            .trim()
            .toLowerCase()
            .replace(/[%_\\]/g, "\\$&");
          const { data } = await supabase
            .from("admin_users")
            .select(
              "id, display_name, bio, total_points, passed_quizzes, total_badges, current_level, handle, email, avatar_url, thumbnail_url, uploaded_quizzes, uploaded_lessons, uploaded_notebooks, social_links, activity_heatmap",
            )
            .ilike("email", normalizedEmail)
            .maybeSingle();
          adminUser = data;
        }
      } catch (err) {
        console.error("Error decoding token for admin stats", err);
      }
    }
  }

  if (!adminUser) {
    return res
      .status(404)
      .json({ error: "Admin not found or missing handle parameter" });
  }

  const ownerEmails = getOwnerEmails();
  const isOwner = !!(
    adminUser.email &&
    ownerEmails.includes(adminUser.email.trim().toLowerCase())
  );
  // Every row in admin_users is, by schema/naming, an admin — see
  // Database-Schema.sql. Developers are additionally admins.
  const role = "admin";

  // Public creator stats (counter totals + per-item breakdown); ?creatorStats=true[&all=1]&handle=X
  if (req.query.creatorStats === "true") {
    const clientIp = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
    if (isRateLimited(`${clientIp}:creator-stats`, 30, creatorStatsLog)) {
      return res.status(429).json({ error: "طلبات كثيرة، حاول لاحقاً" });
    }
    try {
      const stats = await creatorStats(supabase, adminUser.id, { all: req.query.all === "1" });
      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return res.status(200).json(stats);
    } catch (err) {
      console.error("[admin-stats:creator-stats]", err?.message || err);
      return res.status(500).json({ error: "تعذر تحميل الإحصائيات" });
    }
  }

  if (isUploads) {
    // Public (anon-key) read, same as the rest of this GET path — visitor
    // profiles need this too, so no auth gate here beyond resolving which
    // admin's uploads to list (already done above via handle or JWT).
    //
    // Returns everything the admin/dev uploaded — quizzes AND lessons — as one
    // list, newest first, plus the raw upload timestamps of the current year
    // for the "نشاط" heatmap.
    //
    // Links are built HERE (single source of truth) because the identifier a
    // public URL needs is not the row's primary key:
    //   - quizzes live at /quiz/<8-char base32 id> (data->meta->>id, the same
    //     key api/render-quiz.js resolves) — NOT quizzes.id (a UUID).
    //   - lessons live at /lesson/<slug> when a slug exists, else /lesson/<id>
    //     (see api/_urls.js lessonUrl / api/render-course.js).
    const LIST_LIMIT = 50; // per type; merged list is capped below
    const ACTIVITY_LIMIT = 2000; // per type; timestamps only (tiny rows)
    // Heatmap shows the current calendar year in the viewer's local time.
    // Start one day early so timezone offsets can't clip Jan 1.
    const activitySince = new Date(
      Date.UTC(new Date().getUTCFullYear(), 0, 1) - 24 * 60 * 60 * 1000,
    ).toISOString();

    const [quizList, lessonList, notebookList, quizActivity, lessonActivity, notebookActivity] =
      await Promise.all([
        supabase
          .from("quiz_public")
          .select(
            "id, title, category, subject, created_at, meta_id:data->meta->>id",
          )
          .eq("uploaded_by", adminUser.id)
          .order("created_at", { ascending: false })
          .limit(LIST_LIMIT),
        supabase
          .from("lessons")
          .select("id, slug, title, created_at, course:courses(name)")
          .eq("created_by", adminUser.id)
          .order("created_at", { ascending: false })
          .limit(LIST_LIMIT),
        supabase
          .from("notebooks")
          .select("id, slug, title, created_at, course:courses(name)")
          .eq("created_by", adminUser.id)
          .order("created_at", { ascending: false })
          .limit(LIST_LIMIT),
        supabase
          .from("quizzes")
          .select("created_at")
          .eq("uploaded_by", adminUser.id)
          .gte("created_at", activitySince)
          .limit(ACTIVITY_LIMIT),
        supabase
          .from("lessons")
          .select("created_at")
          .eq("created_by", adminUser.id)
          .gte("created_at", activitySince)
          .limit(ACTIVITY_LIMIT),
        supabase
          .from("notebooks")
          .select("created_at")
          .eq("created_by", adminUser.id)
          .gte("created_at", activitySince)
          .limit(ACTIVITY_LIMIT),
      ]);

    const failed = [quizList, lessonList, notebookList, quizActivity, lessonActivity, notebookActivity].find(
      (r) => r.error,
    );
    if (failed) {
      console.error("[admin-stats:uploads] query failed:", failed.error.message);
      return res.status(500).json({ error: failed.error.message });
    }

    const quizItems = (quizList.data || []).map((q) => ({
      type: "quiz",
      id: q.id,
      title: q.title,
      category: q.category,
      subject: q.subject,
      createdAt: q.created_at,
      // No short id => no valid public URL: send null so the client renders no
      // button rather than a link that 404s.
      href: q.meta_id ? `/quiz/${encodeURIComponent(q.meta_id)}` : null,
    }));

    const lessonItems = (lessonList.data || []).map((l) => ({
      type: "lesson",
      id: l.id,
      title: l.title,
      course: l.course?.name || null,
      createdAt: l.created_at,
      href: `/lesson/${encodeURIComponent(l.slug || l.id)}`,
    }));

    const notebookItems = (notebookList.data || []).map((n) => ({
      type: "notebook",
      id: n.id,
      title: n.title,
      course: n.course?.name || null,
      createdAt: n.created_at,
      href: `/notebook/${encodeURIComponent(n.slug || n.id)}`,
    }));

    const uploads = [...quizItems, ...lessonItems, ...notebookItems]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, LIST_LIMIT * 3);

    const activity = [
      ...(quizActivity.data || []),
      ...(lessonActivity.data || []),
      ...(notebookActivity.data || []),
    ].map((r) => r.created_at);

    return res.status(200).json({
      handle: adminUser.handle,
      uploads,
      activity,
    });
  }

  // Count quizzes uploaded
  const { count: quizzesCount } = await supabase
    .from("quizzes")
    .select("id", { count: "exact", head: true })
    .eq("uploaded_by", adminUser.id);

  // For reports, we count them based on the quizzes uploaded by this admin
  // Since we don't have a complex view, we can just fetch quiz IDs first, then count reports
  const { data: adminQuizzes } = await supabase
    .from("quizzes")
    .select("id")
    .eq("uploaded_by", adminUser.id);

  const quizIds = (adminQuizzes || []).map((q) => q.id);

  let reportsCount = 0;
  if (quizIds.length > 0) {
    const { count } = await supabase
      .from("reports")
      .select("id", { count: "exact", head: true })
      .in("quiz_id", quizIds);
    reportsCount = count || 0;
  }

  const { count: resolvedCount } = await supabase
    .from("reports")
    .select("id", { count: "exact", head: true })
    .eq("resolved_by_admin_id", adminUser.id);

  // Best effort and separate from the main select: a deploy that runs before the weekly_goal
  // migration must not take the whole profile endpoint down.
  let weeklyGoal = 5;
  try {
    const { data: g, error: gErr } = await supabase.from("admin_users").select("weekly_goal").eq("id", adminUser.id).maybeSingle();
    if (!gErr && g && Number.isInteger(g.weekly_goal)) weeklyGoal = g.weekly_goal;
  } catch (_) { /* keep the default */ }

  return res.status(200).json({
    handle: adminUser.handle,
    // NOTE: email intentionally omitted from this response — this endpoint
    // is reachable by anonymous visitors (visitor-view profile pages), and
    // the RLS SELECT policy on admin_users only restricts rows, not columns,
    // so returning email here would make it enumerable via handle. See
    // handoff notes: "Known follow-up" under the RLS fix.
    uploadedQuizzes:
      typeof adminUser.uploaded_quizzes !== "undefined"
        ? adminUser.uploaded_quizzes
        : quizzesCount || 0,
    // Lessons: trigger-maintained counter (see
    // 20261028180000_admin_uploaded_lessons.sql). That migration must be
    // applied BEFORE this code is deployed — the admin_users selects above
    // name the column.
    uploadedLessons:
      typeof adminUser.uploaded_lessons !== "undefined"
        ? adminUser.uploaded_lessons || 0
        : 0,
    uploadedNotebooks:
      typeof adminUser.uploaded_notebooks !== "undefined"
        ? adminUser.uploaded_notebooks || 0
        : 0,
    socialLinks: adminUser.social_links || {},
    weeklyGoal,
    reportsCount: reportsCount,
    resolvedReports: resolvedCount || 0,
    totalPoints: adminUser.total_points || 0,
    totalQuizzes: adminUser.passed_quizzes || 0,
    totalBadges: adminUser.total_badges || 0,
    currentLevel: adminUser.current_level || 1,
    avatarUrl: adminUser.avatar_url || null,
    thumbnailUrl: adminUser.thumbnail_url || null,
    displayName: adminUser.display_name || null,
    activityHeatmap: adminUser.activity_heatmap || {},
    bio: adminUser.bio || null,
    role,
    isOwner,
  });
}

// =============================================================================
// Dispatcher
// =============================================================================

// save_college/delete_college route here too — added to handleControlPost
// (developer-only college management, alongside admin management) without this
// set being updated to match, which meant POST /api/admin-control with
// either action fell through to handleStats/handleStatsSync (the catch-all
// for anything not in CONTROL_ACTIONS or ITEM_ACTIONS below) and 400'd
// there instead, since that handler expects an entirely different
// progress/avatar/profile-sync payload shape.
const creatorStatsLog = new Map();

const CONTROL_ACTIONS = new Set([
  "add_admin",
  "remove_admin",
  "update_scopes",
  "save_college",
  "delete_college",
  "approve_admin_request",
  "reject_admin_request",
  "delete_admin_request",
]);

function isStatsGet(req) {
  const q = req.query || {};
  return (
    q.leaderboard === "true" ||
    q.uploads === "true" ||
    q.creatorStats === "true" ||
    q.platformStats === "true" ||
    q.me === "true" || // the signed-in admin's own dashboard (resolved from the JWT)
    typeof q.handle !== "undefined" ||
    typeof q.id !== "undefined"
  );
}

// Exported so tests can drive the handlers with an injected Supabase client (the default export builds its own).
// Attempt history + image upload for the signed-in admin/developer.
// Admins/developers follow admins and courses like students do (their notifications land in the admin inbox).
const ADMIN_FOLLOW_ACTIONS = { "follows-list": "student-follows", "follows-follow": "student-follow", "follows-unfollow": "student-unfollow", "follows-people": "student-follow-people" };

async function handleAdminProfileOps(req, res, payload, action) {
  try {
    const email = String(payload.email || "").trim().toLowerCase();
    const { data: row } = await supabaseService.from("admin_users")
      .select("id, avatar_object, thumbnail_object, profile_updated_at").ilike("email", email.replace(/[%_\\]/g, "\\$&")).maybeSingle();
    if (!row) return res.status(404).json({ error: "الحساب غير موجود" });
    const body = req.body || {};
    if (ADMIN_FOLLOW_ACTIONS[action]) {
      return await handleFollowAction(ADMIN_FOLLOW_ACTIONS[action], body, res, supabaseService, row.id);
    }
    if (action === "attempts-list") {
      return res.status(200).json({ attempts: await listAttempts(supabaseService, "admin", row.id) });
    }
    if (action === "creator-reports") {
      // Verified token (see handleStatsPost): only the creator's own quizzes, never another admin's.
      res.setHeader("Cache-Control", "private, no-store");
      return res.status(200).json({ items: await topReportedQuestions(supabaseService, row.id) });
    }
    if (action === "attempts") {
      const r = await recordAttempts(supabaseService, "admin", row.id, body.attempts, body.badgeIds);
      if (r.error) { console.error("[admin attempts]", r.error); return res.status(500).json({ error: "تعذر حفظ النتائج" }); }
      return res.status(200).json({ inserted: r.inserted, rejected: r.rejected, totals: r.totals });
    }
    if (action === "delete-attempt") {
      const { data, error } = await supabaseService.rpc("delete_profile_attempt", { p_owner_type: "admin", p_owner_id: row.id, p_attempt_id: String(body.attemptId || "") });
      if (error) return res.status(500).json({ error: "تعذر الحذف" });
      return res.status(200).json({ deleted: !!data });
    }
    // upload-image: kind avatar|thumbnail(banner) — compressed by the client, validated here.
    const kind = body.kind === "avatar" ? "avatar" : body.kind === "banner" || body.kind === "thumbnail" ? "banner" : null;
    if (!kind) return res.status(400).json({ error: "نوع الصورة غير صالح" });
    const up = await storeImage(supabaseService, "admin", row.id, kind, body.image);
    if (up.error) return res.status(up.status || 400).json({ error: up.error });
    const [urlCol, objCol] = kind === "avatar" ? ["avatar_url", "avatar_object"] : ["thumbnail_url", "thumbnail_object"];
    const { error } = await supabaseService.from("admin_users")
      .update({ [urlCol]: up.url, [objCol]: up.path, profile_updated_at: new Date().toISOString() }).eq("id", row.id);
    if (error) return res.status(500).json({ error: "تعذر حفظ الصورة" });
    if (row[objCol] && row[objCol] !== up.path) await removeObject(supabaseService, row[objCol]);
    return res.status(200).json({ url: up.url, kind });
  } catch (e) {
    console.error("[admin profile ops]", e);
    return res.status(500).json({ error: "خطأ في الخادم" });
  }
}

export { handleControlGet, handleControlPost, handleTrashList, handleTrashRestore, handleTrashEmpty, handleScopeStats, handleMoveItem, handleMoveItems, handleRenameItem, handleUpdateItemMetadata, handleRefreshYoutubeMetadata };

export default async function handler(req, res) {
  // GET: route by query params — control has none of these.
  if (req.method === "GET") {
    if (req.query && req.query.config === "google") {
      // Public (browser-side) Google OAuth values; the client ID / API key / project number are not secrets.
      res.setHeader("Cache-Control", "public, max-age=300");
      return res.status(200).json({ clientId: process.env.GOOGLE_DRIVE_CLIENT_ID || "", apiKey: process.env.GOOGLE_PICKER_API_KEY || "", projectNumber: process.env.GOOGLE_PROJECT_NUMBER || "" });
    }
    if (req.query && req.query.cron === "purge-drafts") return handleCronPurge(req, res, supabaseService);
    if (req.query && req.query.liveStats === "true") return handleAnalyticsLive(req, res, supabaseAnon);
    if (isStatsGet(req)) return handleStats(req, res);
    return handleControl(req, res);
  }

  // POST: route by body.action — control uses a fixed action set, item
  // actions (trash/move/rename/folder-course delete) use their own set,
  // everything else (progress/avatar/profile sync) goes to stats.
  if (req.method === "POST") {
    const action = req.body && req.body.action;
    if (action === "track" || action === "ping") return handleAnalyticsTrack(req, res, supabaseService);
    if (action === "request_admin") return handleAdminRequest(req, res);
    if (CONTROL_ACTIONS.has(action)) return handleControl(req, res);
    if (ITEM_ACTIONS.has(action)) return handleItemActions(req, res);
    return handleStats(req, res);
  }

  if (req.method === "OPTIONS") {
    applyCors(req, res);
    return res.status(200).end();
  }

  return res.status(405).json({ error: "Method not allowed" });
}
