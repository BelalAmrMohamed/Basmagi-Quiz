// =============================================================================
// api/_sessions.js
// Per-device admin sessions (table: admin_sessions, see
// supabase/migrations/20261128120000_admin_sessions.sql).
//
// How it fits together:
//   * api/auth.js calls openSession() when it mints an admin JWT and puts the
//     returned `jti` in the token. One row per (admin email, device_id), so a
//     sign-in on device B never touches device A's row or token.
//   * _middleware.js requireAdminLive() calls assertSessionActive() after the
//     JWT signature check; a revoked jti is rejected with SESSION_REVOKED.
//   * The "الأجهزة المتصلة" list uses listSessions / revokeSession /
//     revokeOtherSessions through POST /api/auth.
//
// Every function takes the Supabase client as its first argument (and `now`
// where time matters), so the logic is testable without a database.
// =============================================================================

import { randomUUID } from "node:crypto";
import { pushNotification } from "./_notifications.js";

// A "not revoked" answer is trusted for this long. A revoke done on another
// serverless instance is therefore noticed within this window (it costs at most one
// primary-key read per admin per instance per window). A "revoked" answer never
// expires: a revoked jti never becomes valid again.
export const REVOKED_CACHE_TTL_MS = 5 * 1000;
// last_seen_at is written at most this often per jti (per server instance).
export const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2000;

const statusCache = new Map(); // jti -> { revoked: boolean, at: number }
const touchedAt = new Map(); // jti -> ms of the last last_seen_at write

/** Test helper: forget everything held in memory. */
export function _resetSessionCaches() {
  statusCache.clear();
  touchedAt.clear();
}

function remember(map, key, value) {
  if (map.size >= CACHE_MAX_ENTRIES) map.delete(map.keys().next().value); // oldest first
  map.set(key, value);
}

// ── Device identity ──────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The `session_id` claim of a Supabase access token, or null. The token was already verified
 * by supabase.auth.getUser() before this is called, so the payload is only decoded here.
 */
export function sessionIdFromSupabaseToken(token) {
  try {
    const part = String(token || "").split(".")[1];
    const claims = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return UUID_RE.test(String(claims?.session_id || "")) ? String(claims.session_id).toLowerCase() : null;
  } catch (_) {
    return null;
  }
}

/** Ends the Supabase session behind a revoked device. Best effort: the jti revoke already blocks admin access. */
async function endSupabaseSessions(supabase, email, ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  await Promise.all(unique.map(async (id) => {
    try {
      const { error } = await supabase.rpc("revoke_supabase_session", { p_email: String(email || "").toLowerCase(), p_session_id: id });
      if (error) throw error;
    } catch (err) {
      console.error("[sessions] could not end the Supabase session (ignored):", err?.message || err);
    }
  }));
}

/** Accepts only the random ids the client generates; anything else is ignored. */
export function sanitizeDeviceId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(value) ? value : null;
}

/**
 * Short Arabic label such as "Chrome على Windows" from a User-Agent header.
 * Best effort only: it is shown to the owner to tell their devices apart.
 */
export function deviceLabelFromUserAgent(userAgent) {
  const ua = String(userAgent || "");
  if (!ua) return "جهاز غير معروف";
  let os = "";
  if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/CrOS/i.test(ua)) os = "ChromeOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser = "";
  if (/Edg(e|A|iOS)?\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/SamsungBrowser/i.test(ua)) browser = "Samsung Internet";
  else if (/Firefox|FxiOS/i.test(ua)) browser = "Firefox";
  else if (/Chrome|CriOS/i.test(ua)) browser = "Chrome";
  else if (/Safari/i.test(ua)) browser = "Safari";

  if (browser && os) return `${browser} على ${os}`;
  return browser || os || "جهاز غير معروف";
}

// ── "New device signed in" notification ──────────────────────────────────────

/**
 * True when this admin has never had a session row, i.e. this is their very first sign-in
 * (the welcome notification covers that one). null = unknown (lookup failed): the caller
 * skips the notification rather than guess.
 */
async function hasNoSessionsYet(supabase, adminId) {
  if (!adminId) return null;
  try {
    const { data, error } = await supabase.from("admin_sessions").select("jti").eq("admin_id", adminId).limit(1);
    if (error) throw error;
    return !(data && data.length);
  } catch (err) {
    console.error("[sessions] first-session lookup failed (no notification):", err?.message || err);
    return null;
  }
}

/**
 * Tells an admin that a new device signed in to their account. Best effort: NEVER throws and
 * never affects the sign-in. Developer-only owners (no admin_users row, so no inbox) get nothing.
 * `new_device` is an IMPORTANT type (pinned while unread) but not mutable: it is a security signal.
 */
export async function notifyNewDevice(supabase, { adminId, jti, label }) {
  if (!adminId || !jti) return null;
  try {
    return await pushNotification(supabase, adminId, {
      type: "new_device",
      title: "تسجيل دخول من جهاز جديد",
      body: label || "جهاز غير معروف",
      href: "/settings#devices",
      meta: { device: label || null },
      dedupeKey: `new_device:${jti}`,
    });
  } catch (err) {
    console.error("[sessions] new-device notification failed (ignored):", err?.message || err);
    return null;
  }
}

// ── Opening a session (called by api/auth.js) ────────────────────────────────

/**
 * Finds or creates the session row for this admin on this device and returns
 * the jti to put in the JWT.
 *
 *   { status: "ok", jti }        the token may be issued
 *   { status: "revoked" }        this device was signed out remotely and the
 *                                request is a silent renewal: refuse it
 *   { status: "unavailable", jti }  the database failed. FAIL OPEN: a fresh jti
 *                                is issued that no row records, so it can never
 *                                be revoked, but nobody is locked out.
 *
 * `fresh` is true only for an explicit sign-in (OTP / OAuth). That is the one
 * case allowed to reopen a revoked device.
 */
export async function openSession(supabase, { email, adminId = null, deviceId, userAgent, supabaseSessionId = null, fresh = false, now = Date.now() }) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const label = deviceLabelFromUserAgent(userAgent);
  const nowIso = new Date(now).toISOString();
  try {
    let jti = randomUUID();
    const device = sanitizeDeviceId(deviceId) || `legacy-${jti}`;

    const find = () =>
      supabase
        .from("admin_sessions")
        .select("jti, revoked_at, supabase_session_id")
        .eq("admin_email", cleanEmail)
        .eq("device_id", device)
        .maybeSingle();

    let { data: row, error } = await find();
    if (error) throw error;

    if (!row) {
      // Looked up BEFORE the insert so "first ever session" is judged on the old state.
      const firstEver = adminId ? await hasNoSessionsYet(supabase, adminId) : null;
      const ins = await supabase.from("admin_sessions").insert({
        jti,
        admin_email: cleanEmail,
        admin_id: adminId,
        device_id: device,
        device_label: label,
        supabase_session_id: supabaseSessionId,
        created_at: nowIso,
        last_seen_at: nowIso,
      });
      if (!ins.error) {
        remember(statusCache, jti, { revoked: false, at: now });
        if (adminId && firstEver === false) await notifyNewDevice(supabase, { adminId, jti, label });
        return { status: "ok", jti };
      }
      // Two tabs of one browser signing in together: the other insert won.
      if (ins.error.code !== "23505") throw ins.error;
      ({ data: row, error } = await find());
      if (error) throw error;
      if (!row) throw new Error("session row vanished after a conflict");
    }

    if (row.revoked_at) {
      if (!fresh) return { status: "revoked" };
      // Explicit sign-in on a device that was signed out remotely: reopen it
      // with a NEW jti so the old token stays dead.
      const upd = await supabase
        .from("admin_sessions")
        .update({ jti, admin_id: adminId, device_label: label, supabase_session_id: supabaseSessionId, created_at: nowIso, last_seen_at: nowIso, revoked_at: null })
        .eq("admin_email", cleanEmail)
        .eq("device_id", device);
      if (upd.error) throw upd.error;
      remember(statusCache, row.jti, { revoked: true, at: now });
      remember(statusCache, jti, { revoked: false, at: now });
      if (adminId) await notifyNewDevice(supabase, { adminId, jti, label });
      return { status: "ok", jti };
    }

    // Normal renewal / second tab of the same browser: keep the same jti.
    jti = row.jti;
    remember(statusCache, jti, { revoked: false, at: now });
    await touchSession(supabase, jti, now, { force: true, label });
    // A new sign-in on this device has a new Supabase session; keep the stored id current.
    if (supabaseSessionId && supabaseSessionId !== row.supabase_session_id) {
      const upd = await supabase.from("admin_sessions").update({ supabase_session_id: supabaseSessionId }).eq("jti", jti);
      if (upd.error) console.error("[sessions] could not store the Supabase session id (ignored):", upd.error.message);
    }
    return { status: "ok", jti };
  } catch (err) {
    console.error("[sessions] openSession failed, failing open:", err?.message || err);
    return { status: "unavailable", jti: randomUUID() };
  }
}

// ── Removing an admin (called by api/admin.js `remove_admin`) ────────────────

/**
 * Ends every session of the admin, then deletes the admin_users row.
 *
 * Order matters. The removed admin's JWT keeps `role: "admin"` until it expires, so its
 * sessions are revoked FIRST. Deleting the row afterwards must not erase them: a jti with no
 * row counts as ACTIVE (fail-open), which is why admin_sessions.admin_id is ON DELETE SET NULL
 * (migration 20261128140000). If the revoke fails nothing is deleted, so the removal can be
 * retried; a second revoke after the delete catches a sign-in that slipped in between.
 *
 * @returns {Promise<{ok: true} | {ok: false, stage: "revoke"|"delete", error: any}>}
 */
export async function removeAdminAndSessions(supabase, email, now = Date.now()) {
  const target = String(email || "").trim().toLowerCase();
  try {
    await revokeOtherSessions(supabase, target, null, now);
  } catch (error) {
    return { ok: false, stage: "revoke", error };
  }
  const { error } = await supabase.from("admin_users").delete().eq("email", target);
  if (error) return { ok: false, stage: "delete", error };
  try {
    await revokeOtherSessions(supabase, target, null, now);
  } catch (err) {
    console.error("[sessions] second revoke after admin removal failed (ignored):", err?.message || err);
  }
  return { ok: true };
}

// ── Checking a session (called on every admin request) ───────────────────────

/**
 * True when the jti was revoked. Cheap: answered from memory when possible.
 * Fails OPEN on a database error, the same way withFreshScopes() in
 * api/_trash.js keeps the token's scopes when its lookup fails: a Supabase
 * outage must not sign every admin out. The cost is that a revoke may not take
 * effect while the database is unreachable. Tokens from before this feature
 * have no jti and are treated as active until they are renewed.
 */
export async function isSessionRevoked(supabase, jti, now = Date.now()) {
  if (!jti) return false;
  const cached = statusCache.get(jti);
  if (cached && (cached.revoked || now - cached.at < REVOKED_CACHE_TTL_MS)) return cached.revoked;
  try {
    const { data, error } = await supabase
      .from("admin_sessions")
      .select("revoked_at")
      .eq("jti", jti)
      .maybeSingle();
    if (error) throw error;
    // No row: a token issued while the database was down (or before the
    // migration ran). Nothing to revoke, so it is active.
    const revoked = !!data?.revoked_at;
    remember(statusCache, jti, { revoked, at: now });
    return revoked;
  } catch (err) {
    console.error("[sessions] revocation lookup failed, failing open:", err?.message || err);
    return false;
  }
}

/** Updates last_seen_at, at most once per TOUCH_INTERVAL_MS per jti. */
export async function touchSession(supabase, jti, now = Date.now(), { force = false, label } = {}) {
  if (!jti) return;
  const last = touchedAt.get(jti);
  if (!force && last && now - last < TOUCH_INTERVAL_MS) return;
  remember(touchedAt, jti, now);
  try {
    const patch = { last_seen_at: new Date(now).toISOString() };
    if (label) patch.device_label = label;
    const { error } = await supabase.from("admin_sessions").update(patch).eq("jti", jti).is("revoked_at", null);
    if (error) throw error;
  } catch (err) {
    console.error("[sessions] last_seen update failed (ignored):", err?.message || err);
  }
}

/** Throws Error("SESSION_REVOKED") for a revoked token; otherwise records activity. */
export async function assertSessionActive(supabase, payload, now = Date.now()) {
  const jti = payload?.jti;
  if (!jti) return;
  if (await isSessionRevoked(supabase, jti, now)) throw new Error("SESSION_REVOKED");
  await touchSession(supabase, jti, now);
}

// ── Listing and revoking (the "الأجهزة المتصلة" list) ─────────────────────────

/** The caller's own open sessions, newest activity first. `current` marks this device. */
export async function listSessions(supabase, email, currentJti) {
  const { data, error } = await supabase
    .from("admin_sessions")
    .select("jti, device_label, created_at, last_seen_at")
    .eq("admin_email", String(email || "").toLowerCase())
    .is("revoked_at", null)
    .order("last_seen_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data || []).map((row) => ({
    id: row.jti,
    label: row.device_label,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    current: row.jti === currentJti,
  }));
}

/** Revokes one of the caller's sessions. Returns false when it is not theirs or already revoked. */
export async function revokeSession(supabase, email, jti, now = Date.now()) {
  if (!jti || typeof jti !== "string") return false;
  const { data, error } = await supabase
    .from("admin_sessions")
    .update({ revoked_at: new Date(now).toISOString() })
    .eq("admin_email", String(email || "").toLowerCase())
    .eq("jti", jti)
    .is("revoked_at", null)
    .select("jti, supabase_session_id");
  if (error) throw error;
  if (!data?.length) return false;
  remember(statusCache, jti, { revoked: true, at: now });
  await endSupabaseSessions(supabase, email, data.map((r) => r.supabase_session_id));
  return true;
}

/** Revokes every open session of the caller except `currentJti`. Returns how many. */
export async function revokeOtherSessions(supabase, email, currentJti, now = Date.now()) {
  let query = supabase
    .from("admin_sessions")
    .update({ revoked_at: new Date(now).toISOString() })
    .eq("admin_email", String(email || "").toLowerCase())
    .is("revoked_at", null);
  if (currentJti) query = query.neq("jti", currentJti);
  const { data, error } = await query.select("jti, supabase_session_id");
  if (error) throw error;
  for (const row of data || []) remember(statusCache, row.jti, { revoked: true, at: now });
  await endSupabaseSessions(supabase, email, (data || []).map((r) => r.supabase_session_id));
  return (data || []).length;
}
