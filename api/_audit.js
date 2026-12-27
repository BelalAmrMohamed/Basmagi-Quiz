// =============================================================================
// api/_audit.js
// Audit log of admin / developer actions (table: admin_audit_log, see
// supabase/migrations/20261129100000_admin_audit_log.sql).
//
//   recordAudit(supabase, { actorEmail, actorAdminId, action, target, meta })
//       Best effort: NEVER throws and never waits longer than AUDIT_TIMEOUT_MS, so a slow or
//       failing audit table cannot block or fail the action that is being recorded.
//   handleAuditList(req, res, payload, supabase)      developer-only, action "audit-log-list"
//       body: { limit?, before?, actor?, kind? }  (kind = an action slug) -> { items, hasMore, actors? }
//
// Retention: rows older than AUDIT_RETENTION_DAYS are deleted by purge_admin_audit_log(),
// called from the daily cron (api/_storageGuard.js handleCronPurge). Reads are capped at
// AUDIT_PAGE_MAX rows per request.
// =============================================================================

export const AUDIT_RETENTION_DAYS = 365;
export const AUDIT_TIMEOUT_MS = 2000;
export const AUDIT_PAGE_DEFAULT = 30;
export const AUDIT_PAGE_MAX = 50;
const META_MAX_CHARS = 4000;
const ACTION_RE = /^[a-z][a-z_]{1,59}$/;

/** Every action the platform records. Keep in sync with AUDIT_LABELS in public/src/features/control/audit-log.js. */
export const AUDIT_ACTIONS = [
  "trash_restore",
  "trash_purge",
  "admin_add",
  "admin_remove",
  "admin_scopes_change",
  "announcement_send",
  "storage_cleanup",
  "sessions_revoke_others",
  "item_move_bulk",
  "youtube_rename",
  "youtube_refresh",
  "result_video_add",
  "result_video_update",
  "result_video_delete",
  "lesson_video_set",
  "lesson_video_remove",
  "site_settings_change",
];

function safeMeta(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  try {
    const json = JSON.stringify(meta);
    if (json.length > META_MAX_CHARS) return { truncated: true };
    return JSON.parse(json);
  } catch {
    return {};
  }
}

/**
 * Writes one audit row. Resolves true when stored, false otherwise; never rejects.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {{actorEmail: string, actorAdminId?: string|null, action: string, target?: string|null, meta?: object}} entry
 */
export async function recordAudit(supabase, entry = {}, { timeoutMs = AUDIT_TIMEOUT_MS } = {}) {
  let timer;
  try {
    const email = String(entry.actorEmail || "").trim().toLowerCase();
    if (email.length < 3 || !ACTION_RE.test(String(entry.action || ""))) {
      console.error("[audit] rejected entry (bad actor or action):", entry.action);
      return false;
    }
    const row = {
      actor_email: email.slice(0, 320),
      actor_admin_id: entry.actorAdminId || null,
      action: entry.action,
      target: entry.target == null ? null : String(entry.target).slice(0, 500),
      meta: safeMeta(entry.meta),
    };
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ error: new Error("audit write timed out") }), timeoutMs);
    });
    const result = await Promise.race([Promise.resolve(supabase.from("admin_audit_log").insert(row)), timeout]);
    if (result?.error) throw result.error;
    return true;
  } catch (e) {
    console.error("[audit] write failed (ignored):", e?.message || e);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** developer-only: pages through the log, newest first. */
export async function handleAuditList(req, res, payload, supabase) {
  if (!payload?.isOwner) return res.status(403).json({ error: "هذه الصلاحية للمطوّر فقط." });
  const body = req.body || {};
  const limit = Math.min(Math.max(parseInt(body.limit, 10) || AUDIT_PAGE_DEFAULT, 1), AUDIT_PAGE_MAX);
  try {
    let q = supabase
      .from("admin_audit_log")
      .select("id, actor_email, actor_admin_id, action, target, meta, created_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);
    const actor = typeof body.actor === "string" ? body.actor.trim().toLowerCase() : "";
    if (actor) q = q.eq("actor_email", actor);
    // The filter is called `kind`: `action` is already the request's routing field.
    if (typeof body.kind === "string" && body.kind) {
      if (!ACTION_RE.test(body.kind)) return res.status(400).json({ error: "نوع الإجراء غير صالح." });
      q = q.eq("action", body.kind);
    }
    const hasBefore = typeof body.before === "string" && !Number.isNaN(Date.parse(body.before));
    if (hasBefore) q = q.lt("created_at", body.before);
    const { data, error } = await q;
    if (error) throw error;
    const rows = data || [];
    const hasMore = rows.length > limit;
    const out = {
      items: (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
        id: r.id,
        actor: r.actor_email,
        action: r.action,
        target: r.target,
        meta: r.meta || {},
        createdAt: r.created_at,
      })),
      hasMore,
    };
    if (!hasBefore) {
      // Distinct actors for the filter, from the most recent rows only (cheap, bounded).
      const { data: recent } = await supabase
        .from("admin_audit_log")
        .select("actor_email")
        .order("created_at", { ascending: false })
        .limit(500);
      out.actors = [...new Set((recent || []).map((r) => r.actor_email))].sort();
    }
    return res.status(200).json(out);
  } catch (e) {
    console.error("[admin:audit-log-list] failed:", e?.message || e);
    return res.status(500).json({ error: "تعذّر تحميل سجل النشاط." });
  }
}
