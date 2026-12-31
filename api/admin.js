// =============================================================================
// api/admin.js
// Merged endpoint: admin-control (developer-only admin management) +
// admin-stats (public/admin stats, leaderboard, uploads history, sync) +
// item management (trash, move, rename, lessons, notebooks, YouTube).
//
// Domain handlers live under api/_admin/ so this file stays a thin router.
// Old paths /api/admin-control and /api/admin-stats are preserved via
// rewrites in vercel.json, so no frontend call sites needed to change.
//
// NOTE: The "change_code" / access-code actions were removed in v6.1.
// =============================================================================
import { applyCors, requireAdminLive, handleAuthError } from "./_middleware.js";
import { makeClient, envGuard } from "./_supabase.js";
import { resolveAdminId, withFreshScopes } from "./_trash.js";
import { handleAuditList } from "./_audit.js";
import { handleAnalyticsTrack, handleAnalyticsLive } from "./_analytics.js";
import { STORAGE_ACTIONS, handleStorageAction, handleCronPurge } from "./_storageGuard.js";
import { RESULT_VIDEO_ACTIONS, handleResultVideoAction } from "./_resultVideos.js";
import { NOTIFICATION_ACTIONS, handleNotificationAction } from "./_notifications.js";
import { SITE_SETTINGS_ACTIONS, handleSiteSettingsAction } from "./_siteSettings.js";
import { handleControlGet, handleControlPost, handleControl, handleAdminRequest } from "./_admin/control.js";
import {
  handleScopeStats,
  handleTrashList,
  handleTrashRestore,
  handleTrashEmpty,
  handleTrashSettings,
  handleDeleteTree,
} from "./_admin/trash.js";
import {
  handleMoveItem,
  handleMoveItems,
  handleRenameItem,
  handleUpdateContainerSort,
  handleUpdateItemMetadata,
  handleUpdateQuiz,
  handleGetQuiz,
} from "./_admin/items.js";
import {
  handlePublishYoutube,
  handleListYoutubePublished,
  handleUnpublishYoutube,
  handleRefreshYoutubeMetadata,
} from "./_admin/youtube.js";
import {
  handleCreateLesson,
  handleUpdateLesson,
  handleSetLessonVideo,
  handleDeleteLesson,
  handleListLessons,
  handleGetLesson,
} from "./_admin/lessons.js";
import {
  handleCreateNotebook,
  handleUpdateNotebook,
  handleDeleteNotebook,
  handleListNotebooks,
  handleGetNotebook,
} from "./_admin/notebooks.js";
import { handleStats } from "./_admin/stats.js";

const supabaseAnon = makeClient("anon");
const supabaseService = makeClient("service");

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
  "update-container-sort",
  "update-item-metadata",
  "update-quiz",
  "get-quiz",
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
  ...SITE_SETTINGS_ACTIONS,
]);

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
  if (action === "update-container-sort") return handleUpdateContainerSort(req, res, payload, adminId, supabase);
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
  if (SITE_SETTINGS_ACTIONS.has(action)) return handleSiteSettingsAction(req, res, action, adminId, supabase, payload);
  if (NOTIFICATION_ACTIONS.has(action)) return handleNotificationAction(req, res, action, payload, adminId, supabase);

  return res.status(400).json({ error: "Invalid action" });
}

// Exported so tests can drive the handlers with an injected Supabase client (the default export builds its own).
export {
  handleControlGet,
  handleControlPost,
  handleTrashList,
  handleTrashRestore,
  handleTrashEmpty,
  handleScopeStats,
  handleMoveItem,
  handleMoveItems,
  handleRenameItem,
  handleUpdateContainerSort,
  handleUpdateItemMetadata,
  handleRefreshYoutubeMetadata,
};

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
