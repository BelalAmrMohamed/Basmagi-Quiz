// =============================================================================
// api/_notifications.js
// Admin notification center: server-side helpers + the endpoints behind the bell.
// Routed through api/admin.js handleItemActions (no new Vercel function).
//
//   notifications-list        -> { items, unread, hasMore }   body: { limit?, before? }
//   notifications-count       -> { unread }                   (cheap; polled every ~60s)
//   notifications-read        -> { ok }                       body: { ids: [uuid] }
//   notifications-read-all    -> { ok }
//   notifications-delete      -> { ok }                       body: { ids: [uuid] }
//   notifications-broadcast   -> { sent }  owner-only         body: { title, body?, href? }
//   notifications-prefs-get   -> { muted, quiet }             muted = never stored; quiet = stored, no badge
//   notifications-prefs-set   -> { muted, quiet, unread }     body: { muted: [type], quiet: [type] }
//   notifications-broadcast-preview -> { total, receiving, silent }  owner-only
//   notifications-scope-preview   -> { total, receiving, silent }  any admin; body: { scopes: [..] }
//   notifications-scope-broadcast -> { sent }  any admin; body: { title, body?, href?, scopes: [..] }
//       Reaches only the OTHER admins who share at least one of `scopes`; a non-owner may only
//       pick scopes they hold themselves. Both run as ONE SQL call (migration
//       20261129110000_scoped_announcements.sql) that also enforces the per-admin rate limit
//       (429 + retryAfter) and writes the history row.
//   announcements-history -> { items, hasMore }  any admin: own sends; developer: everyone's
//       body: { limit?, before? }
//   notifications-list also takes { filter: "important" }
//
// Rows are only created through push_admin_notification() / broadcast_admin_notification()
// (supabase/migrations/20261127120000_admin_notifications.sql), which also do the
// grouping / de-duplication atomically.
// =============================================================================

import { recordAudit } from "./_audit.js";
import { notifyFollowers } from "./_follows.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_DEFAULT = 20;
const PAGE_MAX = 50;

export const NOTIFICATION_ACTIONS = new Set([
  "notifications-list",
  "notifications-count",
  "notifications-read",
  "notifications-read-all",
  "notifications-delete",
  "notifications-broadcast",
  "notifications-prefs-get",
  "notifications-prefs-set",
  "notifications-broadcast-preview",
  "notifications-scope-preview",
  "notifications-scope-broadcast",
  "announcements-history",
]);

/** The "important" tab, and what gets pinned to the top of the list while unread. */
export const IMPORTANT_TYPES = ["welcome", "announcement", "report_new", "storage_warning", "admin_request", "new_device"];

/**
 * Types an admin may mute (admin_users.notification_muted). `welcome` and `storage_warning`
 * are deliberately absent: they can never be muted. `new_device` (a sign-in from a new device) is
 * absent for the same reason: it is a security signal. Keep in sync with the list in
 * public/src/components/notification-center/notification-center.js.
 */
export const MUTABLE_TYPES = ["announcement", "report_new", "report_closed", "milestone", "level_up", "badge", "upload", "follow_upload"];

/** Internal links only: "/reports" is fine, "//evil.com" and "https://..." are not. */
export function safeHref(href) {
  if (typeof href !== "string") return null;
  const h = href.trim();
  return h.length <= 500 && /^\/([^/\\]|$)/.test(h) ? h : null;
}

/**
 * Stores one notification for one admin. NEVER throws: a failed notification must
 * not fail the upload / report / sign-in that triggered it.
 */
export async function pushNotification(supabase, recipientAdminId, n) {
  if (!recipientAdminId || !n || !n.type || !n.title) return null;
  try {
    const { data, error } = await supabase.rpc("push_admin_notification", {
      p_recipient: recipientAdminId,
      p_type: n.type,
      p_title: String(n.title).slice(0, 200),
      p_body: n.body ? String(n.body).slice(0, 1000) : null,
      p_href: safeHref(n.href),
      p_meta: n.meta && typeof n.meta === "object" ? n.meta : {},
      p_group_key: n.groupKey || null,
      p_dedupe_key: n.dedupeKey || null,
    });
    if (error) throw error;
    return data || null;
  } catch (e) {
    console.error("[notifications] push failed:", e?.message || e);
    return null;
  }
}

/**
 * "Your item is live". Uploads of the same kind merge into ONE unread row (group_key),
 * so a 40-file folder upload shows "40 quizzes uploaded", not 40 rows.
 * @param {"quiz"|"lesson"|"notebook"|"youtube"} kind
 */
export async function notifyUpload(supabase, adminId, kind, { title, href, courseKey } = {}) {
  // Students who follow this admin (or the course) hear about it too; never blocks the upload.
  await notifyFollowers(supabase, adminId, { kind, title, href, courseKey });
  return pushNotification(supabase, adminId, {
    type: "upload",
    title: title || kind,
    href,
    meta: { kind, itemTitle: title || "" },
    groupKey: `upload:${kind}`,
  });
}

/** One notification for every admin (announcements, storage warnings). Never throws. */
export async function broadcastNotification(supabase, n) {
  if (!n || !n.type || !n.title) return 0;
  try {
    const { data, error } = await supabase.rpc("broadcast_admin_notification", {
      p_type: n.type,
      p_title: String(n.title).slice(0, 200),
      p_body: n.body ? String(n.body).slice(0, 1000) : null,
      p_href: safeHref(n.href),
      p_meta: n.meta && typeof n.meta === "object" ? n.meta : {},
      p_dedupe_key: n.dedupeKey || null,
    });
    if (error) throw error;
    return Number(data) || 0;
  } catch (e) {
    console.error("[notifications] broadcast failed:", e?.message || e);
    return 0;
  }
}


export const ALL_SCOPES = ["Primary", "Middle", "High", "University", "Featured"];

/** Mirrors send_scoped_announcement() in the migration; used only for the Arabic error text. */
export const ANNOUNCEMENT_LIMITS = {
  admin: { perHour: 5, cooldownSeconds: 60 },
  owner: { perHour: 30, cooldownSeconds: 10 },
};

function waitText(seconds) {
  const s = Math.max(1, Math.ceil(Number(seconds) || 1));
  return s < 60 ? `${s} ثانية` : `${Math.ceil(s / 60)} دقيقة`;
}

/**
 * Maps a {ok:false, reason} answer of the announcement SQL functions to an HTTP status and an
 * Arabic message. Returns { status, error, retryAfter? }.
 */
export function announcementFailure(result, isOwner) {
  const limits = isOwner ? ANNOUNCEMENT_LIMITS.owner : ANNOUNCEMENT_LIMITS.admin;
  switch (result?.reason) {
    case "no_scopes":
      return { status: 400, error: "اختر مرحلة واحدة على الأقل." };
    case "forbidden_scope":
      return { status: 403, error: "لا يمكنك الإرسال إلى مرحلة خارج صلاحياتك." };
    case "bad_title":
      return { status: 400, error: "العنوان مطلوب (حتى 200 حرف)." };
    case "cooldown":
      return {
        status: 429,
        retryAfter: result.retry_after,
        error: `انتظر ${waitText(result.retry_after)} قبل إرسال إعلان آخر.`,
      };
    case "hourly_limit":
      return {
        status: 429,
        retryAfter: result.retry_after,
        error: `وصلت إلى الحد الأقصى (${limits.perHour} إعلانات في الساعة). يمكنك الإرسال مجددًا بعد ${waitText(result.retry_after)}.`,
      };
    default:
      return { status: 400, error: "تعذّر إرسال الإعلان." };
  }
}

// ── Endpoints ────────────────────────────────────────────────────────────────

const COLUMNS = "id, type, title, body, href, meta, count, read_at, created_at, updated_at";

function cleanIds(ids) {
  return Array.isArray(ids) ? [...new Set(ids.filter((i) => typeof i === "string" && UUID_RE.test(i)))].slice(0, 100) : [];
}

async function getPrefs(supabase, adminId) {
  const { data, error } = await supabase
    .from("admin_users")
    .select("notification_muted, notification_quiet")
    .eq("id", adminId)
    .maybeSingle();
  if (error) throw error;
  const ok = (a) => (Array.isArray(a) ? a : []).filter((t) => MUTABLE_TYPES.includes(t));
  const muted = ok(data?.notification_muted);
  return { muted, quiet: ok(data?.notification_quiet).filter((t) => !muted.includes(t)) };
}

/** Hides the given types (rows created before a mute, or quiet types in the badge count). */
const hideTypes = (query, types) => (types.length ? query.not("type", "in", `(${types.join(",")})`) : query);

/** Badge count: muted and quiet ("digest") types never count. */
async function unreadCount(supabase, adminId, prefs) {
  const { count, error } = await hideTypes(
    supabase
      .from("admin_notifications")
      .select("id", { count: "exact", head: true })
      .eq("recipient_admin_id", adminId)
      .is("read_at", null),
    [...prefs.muted, ...prefs.quiet],
  );
  if (error) throw error;
  return count || 0;
}

export async function handleNotificationAction(req, res, action, payload, adminId, supabase) {
  const body = req.body || {};

  try {
    if (action === "notifications-broadcast-preview") {
      if (!payload?.isOwner) return res.status(403).json({ error: "هذه الصلاحية للمالك فقط." });
      const { data, error } = await supabase.from("admin_users").select("notification_muted, notification_quiet");
      if (error) throw error;
      const rows = data || [];
      const has = (r, col) => Array.isArray(r[col]) && r[col].includes("announcement");
      const receiving = rows.filter((r) => !has(r, "notification_muted"));
      return res.status(200).json({
        total: rows.length,
        receiving: receiving.length,
        silent: receiving.filter((r) => has(r, "notification_quiet")).length,
      });
    }

    if (action === "notifications-broadcast") {
      if (!payload?.isOwner) return res.status(403).json({ error: "هذه الصلاحية للمالك فقط." });
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const text = typeof body.body === "string" ? body.body.trim() : "";
      const rawHref = typeof body.href === "string" ? body.href.trim() : "";
      if (!title || title.length > 200) return res.status(400).json({ error: "العنوان مطلوب (حتى 200 حرف)." });
      if (text.length > 1000) return res.status(400).json({ error: "النص طويل جدًا (حتى 1000 حرف)." });
      if (rawHref && !safeHref(rawHref)) return res.status(400).json({ error: "الرابط يجب أن يكون مسارًا داخليًا يبدأ بـ /" });
      const sent = await broadcastNotification(supabase, {
        type: "announcement",
        title,
        body: text,
        href: rawHref || null,
        // Fresh key per announcement: two different announcements must both arrive.
        dedupeKey: `announcement:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      });
      await recordAudit(supabase, {
        actorEmail: payload?.email,
        actorAdminId: adminId,
        action: "announcement_send",
        target: title.slice(0, 200),
        meta: { scoped: false, recipients: sent },
      });
      return res.status(200).json({ sent });
    }

    if (action === "notifications-scope-preview" || action === "notifications-scope-broadcast") {
      const isOwner = !!payload?.isOwner;
      if (action === "notifications-scope-preview") {
        const { data, error } = await supabase.rpc("preview_scoped_announcement", {
          p_sender: adminId || null,
          p_is_owner: isOwner,
          p_scopes: Array.isArray(body.scopes) ? body.scopes : [],
        });
        if (error) throw error;
        if (!data?.ok) {
          const f = announcementFailure(data, isOwner);
          return res.status(f.status).json({ error: f.error });
        }
        return res.status(200).json({ total: data.total, receiving: data.receiving, silent: data.silent });
      }
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const text = typeof body.body === "string" ? body.body.trim() : "";
      const rawHref = typeof body.href === "string" ? body.href.trim() : "";
      if (!title || title.length > 200) return res.status(400).json({ error: "العنوان مطلوب (حتى 200 حرف)." });
      if (text.length > 1000) return res.status(400).json({ error: "النص طويل جدًا (حتى 1000 حرف)." });
      if (rawHref && !safeHref(rawHref)) return res.status(400).json({ error: "الرابط يجب أن يكون مسارًا داخليًا يبدأ بـ /" });
      const { data, error } = await supabase.rpc("send_scoped_announcement", {
        p_sender: adminId || null,
        p_sender_email: String(payload?.email || ""),
        p_is_owner: isOwner,
        p_scopes: Array.isArray(body.scopes) ? body.scopes : [],
        p_title: title,
        p_body: text || null,
        p_href: rawHref || null,
      });
      if (error) throw error;
      if (!data?.ok) {
        const f = announcementFailure(data, isOwner);
        if (f.retryAfter) res.setHeader?.("Retry-After", String(Math.ceil(f.retryAfter)));
        return res.status(f.status).json({ error: f.error, ...(f.retryAfter ? { retryAfter: f.retryAfter } : {}) });
      }
      await recordAudit(supabase, {
        actorEmail: payload?.email,
        actorAdminId: adminId,
        action: "announcement_send",
        target: title.slice(0, 200),
        meta: { scopes: data.scopes, recipients: data.sent, announcementId: data.id, scoped: true },
      });
      return res.status(200).json({ sent: data.sent });
    }

    if (action === "announcements-history") {
      const limit = Math.min(Math.max(parseInt(body.limit, 10) || 10, 1), PAGE_MAX);
      let q = supabase
        .from("admin_announcements")
        .select("id, sender_email, scopes, title, recipients, created_at")
        .order("created_at", { ascending: false })
        .limit(limit + 1);
      if (!payload?.isOwner) q = q.eq("sender_email", String(payload?.email || "").toLowerCase());
      if (typeof body.before === "string" && !Number.isNaN(Date.parse(body.before))) q = q.lt("created_at", body.before);
      const { data, error } = await q;
      if (error) throw error;
      const rows = data || [];
      const hasMore = rows.length > limit;
      return res.status(200).json({
        items: (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
          id: r.id,
          sender: r.sender_email,
          scopes: r.scopes || [],
          title: r.title,
          recipients: r.recipients,
          createdAt: r.created_at,
        })),
        hasMore,
      });
    }

    // An owner without an admin_users row has no inbox; the bell must not error.
    if (!adminId) {
      if (action === "notifications-list") return res.status(200).json({ items: [], unread: 0, hasMore: false });
      if (action === "notifications-count") return res.status(200).json({ unread: 0 });
      if (action.startsWith("notifications-prefs")) return res.status(200).json({ muted: [], quiet: [], unread: 0 });
      return res.status(200).json({ ok: true });
    }

    if (action === "notifications-prefs-get") {
      return res.status(200).json(await getPrefs(supabase, adminId));
    }

    if (action === "notifications-prefs-set") {
      if (!Array.isArray(body.muted)) return res.status(400).json({ error: "قائمة الأنواع غير صالحة." });
      const pick = (a) => [...new Set((Array.isArray(a) ? a : []).filter((t) => MUTABLE_TYPES.includes(t)))];
      const muted = pick(body.muted);
      const quiet = pick(body.quiet).filter((t) => !muted.includes(t)); // muted wins
      const { error } = await supabase
        .from("admin_users")
        .update({ notification_muted: muted, notification_quiet: quiet })
        .eq("id", adminId);
      if (error) throw error;
      return res.status(200).json({ muted, quiet, unread: await unreadCount(supabase, adminId, { muted, quiet }) });
    }

    const prefs = await getPrefs(supabase, adminId);

    if (action === "notifications-count") {
      return res.status(200).json({ unread: await unreadCount(supabase, adminId, prefs) });
    }

    if (action === "notifications-list") {
      const limit = Math.min(Math.max(parseInt(body.limit, 10) || PAGE_DEFAULT, 1), PAGE_MAX);
      let q = hideTypes(
        supabase.from("admin_notifications").select(COLUMNS).eq("recipient_admin_id", adminId),
        prefs.muted,
      )
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit + 1);
      if (typeof body.before === "string" && !Number.isNaN(Date.parse(body.before))) {
        q = q.lt("updated_at", body.before);
      }
      if (body.filter === "important") q = q.in("type", IMPORTANT_TYPES);
      const { data, error } = await q;
      if (error) throw error;
      const rows = data || [];
      const hasMore = rows.length > limit;
      return res.status(200).json({
        items: hasMore ? rows.slice(0, limit) : rows,
        unread: await unreadCount(supabase, adminId, prefs),
        quiet: prefs.quiet,
        hasMore,
      });
    }

    if (action === "notifications-read") {
      const ids = cleanIds(body.ids);
      if (!ids.length) return res.status(400).json({ error: "لا توجد إشعارات محددة." });
      const { error } = await supabase
        .from("admin_notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("recipient_admin_id", adminId)
        .in("id", ids)
        .is("read_at", null);
      if (error) throw error;
      return res.status(200).json({ ok: true });
    }

    if (action === "notifications-read-all") {
      const { error } = await supabase
        .from("admin_notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("recipient_admin_id", adminId)
        .is("read_at", null);
      if (error) throw error;
      return res.status(200).json({ ok: true });
    }

    if (action === "notifications-delete") {
      const ids = cleanIds(body.ids);
      if (!ids.length) return res.status(400).json({ error: "لا توجد إشعارات محددة." });
      const { error } = await supabase
        .from("admin_notifications")
        .delete()
        .eq("recipient_admin_id", adminId)
        .in("id", ids);
      if (error) throw error;
      return res.status(200).json({ ok: true });
    }
  } catch (e) {
    console.error(`[admin:${action}] failed:`, e?.message || e);
    return res.status(500).json({ error: "تعذّر تحميل الإشعارات." });
  }

  return res.status(400).json({ error: "Invalid action" });
}
