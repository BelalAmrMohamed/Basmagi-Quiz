// Public/admin stats, leaderboard, uploads history, profile sync, and profile ops (formerly admin-stats).
import { requireAdminLive, handleAuthError } from "../_middleware.js";
import { makeClient } from "../_supabase.js";
import { slugifyHandle, validateHandleFormat, claimHandle } from "../_handle.js";
import { recordAttempts, updateAttemptScore, listAttempts } from "../_attempts.js";
import { creatorStats, topReportedQuestions } from "../_creatorStats.js";
import { isRateLimitedAsync } from "../_rateLimit.js";
import { storeImage, removeObject } from "../_media.js";
import { pushNotification } from "../_notifications.js";
import { handleFollowAction } from "../_follows.js";
import { MAX_BIO_LENGTH, getOwnerEmails } from "./shared.js";

const supabaseAnon = makeClient("anon");
const supabaseService = makeClient("service");

const ADMIN_FOLLOW_ACTIONS = { "follows-list": "student-follows", "follows-follow": "student-follow", "follows-unfollow": "student-unfollow", "follows-people": "student-follow-people" };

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

export async function handleStats(req, res) {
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
    if (await isRateLimitedAsync(`creator-stats:${clientIp}`, 30)) {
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
    if (action === "update-attempt") {
      const r = await updateAttemptScore(supabaseService, "admin", row.id, body.attempt);
      if (r.status) return res.status(r.status).json({ error: r.error });
      if (r.error) { console.error("[admin update-attempt]", r.error); return res.status(500).json({ error: "تعذر تحديث النتيجة" }); }
      return res.status(200).json({ updated: r.updated, deltaPoints: r.deltaPoints, totals: r.totals });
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

