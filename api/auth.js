// =============================================================================
// api/auth.js
// Admin sign-in endpoint — Supabase Token (email/OAuth) only.
//
// POST /api/auth
// Body:         { supabaseToken: string, deviceId?: string, fresh?: boolean }
// Success 200:  { token: string }    (the JWT carries a per-device `jti`)
// Failure 401:  { error: string }    (code "SESSION_REVOKED": this device was
//                                     signed out from the devices list)
// Failure 403:  { error: string }  (authenticated but not an admin)
//
// Device sessions (Authorization: Bearer <admin JWT>), same route to keep the
// serverless function count down:
//   { action: "sessions" }                          -> { sessions: [...] }
//   { action: "revoke", jti }                       -> { ok: true }
//   { action: "revokeOthers", supabaseToken? }      -> { ok: true, revoked: n }
//   { action: "accounts", emails: [...] }           -> { profiles: { email: { displayName, avatarUrl } } }
//
// NOTE: The legacy "adminId" / access-code path was removed in v6.1.
//       Only Admin-Email-Only OAuth authentication is supported.
// =============================================================================

import jwt from "jsonwebtoken";
import { applyCors, requireAdminLive, handleAuthError } from "./_middleware.js";
import { isRateLimitedAsync } from "./_rateLimit.js";
import { openSession, sanitizeDeviceId, sessionIdFromSupabaseToken, listSessions, revokeSession, revokeOtherSessions } from "./_sessions.js";
import { recordAudit } from "./_audit.js";
import { makeClient, envGuard } from "./_supabase.js";
import { getDeveloperEmails } from "./_roles.js";
import { slugifyHandle, claimHandle } from "./_handle.js";
import { pushNotification } from "./_notifications.js";

/**
 * Generates a URL-safe default handle from an admin's email local-part
 * (e.g. "belalamrofficial@gmail.com" -> "belalamrofficial"), resolves any
 * collision by appending a numeric suffix (via claimHandle, shared with
 * api/admin.js's own handle-editing path — see api/_handle.js), persists
 * it on the admin_users row, and returns the handle that ended up stored.
 *
 * Two different accounts whose email local-part happens to match (e.g.
 * "belalamrofficial@gmail.com" and "belalamrofficial@proton.me") are the
 * exact case this exists to handle: both derive the same baseSlug, so the
 * second one to sign in gets "belalamrofficial2" instead of silently
 * failing the unique constraint or (worse) never getting a handle at all.
 *
 * Best-effort: if anything here fails (race with another request, unique
 * constraint still conflicting, etc.) we log and return null rather than
 * failing the whole sign-in — a missing handle just means the "shareable
 * link" UI stays hidden, which is not worth blocking login over.
 *
 * @param {object} supabase - initialized Supabase client (service role)
 * @param {string} adminId - admin_users.id to update
 * @param {string} email - lowercased email to derive the slug from
 * @returns {Promise<string|null>}
 */
async function ensureHandle(supabase, adminId, email) {
  const localPart = email.split("@")[0] || "admin";
  const baseSlug = slugifyHandle(localPart) || "admin";

  const { handle, error } = await claimHandle(supabase, adminId, baseSlug);
  if (error) {
    console.error("[auth] Could not find a free default handle for", email, error);
    return null;
  }
  return handle;
}

// Picture URLs the switcher can show. The profile stores three shapes: an https URL, a base64
// data image (uploaded / generated), and a same-origin path to a picker preset such as
// "/assets/profile-featured/pictures/3.jpg". Anything else (or anything over the cap, which
// would bloat the response) becomes null and the switcher shows the initial letter.
export const SWITCHER_AVATAR_MAX = 150000;
const SWITCHER_AVATAR_RE = /^(https:\/\/|data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,)/i;
const SWITCHER_PRESET_RE = /^\/assets\/[A-Za-z0-9_\-./]+$/;

export function switcherAvatarUrl(url) {
  if (typeof url !== "string") return null;
  const u = url.trim();
  if (!u || u.length > SWITCHER_AVATAR_MAX) return null;
  if (SWITCHER_PRESET_RE.test(u) && !u.includes("..") && !u.includes("//")) return u;
  return SWITCHER_AVATAR_RE.test(u) ? u : null;
}

// A "fresh" sign-in may reopen a device that was signed out remotely. The client
// only asserts it, so we also require the Supabase session itself to have been
// authenticated within this window (the `amr` claim keeps the ORIGINAL login
// time across token refreshes). A stolen, older session cannot reopen itself.
const FRESH_LOGIN_WINDOW_S = 5 * 60;

export function authenticatedRecently(supabaseToken, nowMs = Date.now()) {
  const claims = jwt.decode(supabaseToken);
  const amr = Array.isArray(claims?.amr) ? claims.amr : [];
  const times = amr.map((a) => Number(a?.timestamp)).filter(Number.isFinite);
  if (!times.length) return false;
  return nowMs / 1000 - Math.max(...times) <= FRESH_LOGIN_WINDOW_S;
}

/** Device-session actions: list, sign out one device, sign out all the others. */
export async function handleSessionAction(req, res, action, injectedSupabase = null) {
  if (!injectedSupabase && envGuard(res)) return;
  const supabase = injectedSupabase || makeClient("service");
  let payload;
  try {
    payload = await requireAdminLive(req, supabase);
  } catch (err) {
    if (handleAuthError(err, res)) return;
    return res.status(401).json({ error: "غير مصرح" });
  }

  try {
    if (action === "sessions") {
      return res.status(200).json({ sessions: await listSessions(supabase, payload.email, payload.jti) });
    }
    if (action === "accounts") {
      // Display name + profile picture of the accounts stored in this browser's switcher.
      // Public data (the same fields profile pages show), one small query per email, capped.
      const emails = [...new Set((Array.isArray(req.body?.emails) ? req.body.emails : [])
        .map((e) => String(e).trim().toLowerCase())
        .filter((e) => e.includes("@") && e.length <= 320))].slice(0, 20);
      const profiles = {};
      await Promise.all(emails.map(async (email) => {
        const { data } = await supabase
          .from("admin_users")
          .select("display_name, avatar_url")
          .ilike("email", email.replace(/[%_\\]/g, "\\$&"))
          .maybeSingle();
        if (!data) return;
        // Unsupported or oversized pictures come back as null: the client shows an initial instead.
        profiles[email] = {
          displayName: data.display_name || null,
          avatarUrl: switcherAvatarUrl(data.avatar_url),
        };
      }));
      return res.status(200).json({ profiles });
    }
    if (action === "revoke") {
      const ok = await revokeSession(supabase, payload.email, req.body?.jti);
      return ok ? res.status(200).json({ ok: true }) : res.status(404).json({ error: "الجلسة غير موجودة" });
    }
    if (action === "revokeOthers") {
      const revoked = await revokeOtherSessions(supabase, payload.email, payload.jti);
      if (revoked > 0) {
        await recordAudit(supabase, {
          actorEmail: payload.email,
          actorAdminId: payload.id || null,
          action: "sessions_revoke_others",
          target: "الأجهزة الأخرى",
          meta: { revoked },
        });
      }
      // Also end the Supabase sessions of the other devices (scope "others" keeps the
      // session of the token we are given), so a revoked device cannot sign back in
      // silently. Best effort: the jti revocation above already blocks their admin tokens.
      const own = req.body?.supabaseToken;
      if (typeof own === "string" && own) {
        try {
          const { data } = await supabase.auth.getUser(own);
          if (data?.user?.email?.toLowerCase() === payload.email) {
            await supabase.auth.admin.signOut(own, "others");
          }
        } catch (err) {
          console.error("[auth] could not end the other Supabase sessions:", err?.message || err);
        }
      }
      return res.status(200).json({ ok: true, revoked });
    }
    return res.status(400).json({ error: "إجراء غير معروف" });
  } catch (err) {
    console.error("[auth] session action failed:", action, err?.message || err);
    return res.status(500).json({ error: "تعذّر تنفيذ العملية" });
  }
}

export default async function handler(req, res) {
  applyCors(req, res);

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST")
    return res.status(405).json({ error: "Method not allowed" });

  const ip =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "unknown";
  if (await isRateLimitedAsync(`auth:${ip}`, 30)) {
    return res.status(429).json({
      error: "محاولات كثيرة جدًا. يرجى الانتظار دقيقة والمحاولة مجددًا.",
    });
  }

  const { supabaseToken, deviceId, fresh, action } = req.body || {};

  if (action) return handleSessionAction(req, res, action);

  if (!supabaseToken) {
    return res.status(400).json({
      error:
        "يرجى تسجيل الدخول باستخدام البريد الإلكتروني أو Google/GitHub.",
    });
  }

  if (envGuard(res)) return;
  const supabase = makeClient("service");

  // Verify the Supabase access token and get the authenticated user.
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(supabaseToken);

  if (error || !user || !user.email) {
    return res.status(401).json({ error: "فشل التحقق من الحساب" });
  }

  const userEmail = user.email.toLowerCase();

  // Check if the user is an owner (env-configured emails).
  const ownerEmails = getDeveloperEmails();

  let isAuthorized = ownerEmails.includes(userEmail);

  // If not owner, check if the user is an admin in the database.
  let adminHandle = null;
  const { data: adminData } = await supabase
    .from("admin_users")
    .select("id, email, handle, allowed_scopes")
    .eq("email", userEmail)
    .maybeSingle();

  if (adminData) {
    if (!isAuthorized) isAuthorized = true;
    adminHandle = adminData.handle;

    // Back-fill a default handle for admins/devs who don't have one yet.
    // Historically nothing ever wrote a handle on account creation, so
    // existing rows can have handle = NULL — this left the profile page's
    // "shareable link" section permanently empty for them. Generate one
    // from the email's local part on first login after this fix ships,
    // and persist it so it only needs to happen once per account.
    if (!adminHandle) {
      adminHandle = await ensureHandle(supabase, adminData.id, userEmail);
    }

    // Welcome message: dedupe_key makes it once per ACCOUNT (any device). It stays in the
    // center for good because it links to the upload guide.
    await pushNotification(supabase, adminData.id, {
      type: "welcome",
      title: "مرحباً بك مشرفاً",
      body: "تعرّف على طريقة رفع المحتوى ونشره على المنصة.",
      href: "/how-to-upload-content",
      dedupeKey: "welcome",
    });
  }

  if (!isAuthorized) {
    return res
      .status(403)
      .json({ error: "هذا الحساب ليس لديه صلاحيات المشرف" });
  }

  // One session row per admin per device. The jti in the token is what the devices
  // list revokes; signing in on another device never touches this one's row.
  const session = await openSession(supabase, {
    email: userEmail,
    adminId: adminData?.id || null,
    deviceId: sanitizeDeviceId(deviceId),
    userAgent: req.headers["user-agent"],
    supabaseSessionId: sessionIdFromSupabaseToken(supabaseToken),
    fresh: fresh === true && authenticatedRecently(supabaseToken),
  });
  if (session.status === "revoked") {
    return res.status(401).json({
      error: "تم تسجيل الخروج من هذا الجهاز. سجّل الدخول مجددًا.",
      code: "SESSION_REVOKED",
    });
  }

  // Issue the admin JWT. It still expires, but the client renews it silently from
  // the Supabase session (see adminAuth.js), so admins are not signed out. The
  // lifetime also bounds how long a leaked token stays usable.
  const token = jwt.sign(
    {
      role: "admin",
      email: userEmail,
      handle: adminHandle,
      isOwner: ownerEmails.includes(userEmail),
      allowed_scopes: adminData?.allowed_scopes || ["Primary", "Middle", "High", "University", "Featured"],
      // admin_users.id (uuid) — matches folders.created_by/courses.created_by
      // (see supabase/migrations/20260901195646_courses_and_folders.sql).
      // Threaded through so canManageItem() (admin-item-actions.js) can do
      // a Tier-2 creator-match for folders/courses client-side the same way
      // it already does for quizzes via handle/email — those tables carry a
      // DB uuid in created_by that quizzes' author_handle/author_email
      // fields don't have, so without this the JWT had nothing to compare
      // it against. null for developer-only admins with no admin_users row
      // (they already pass via isOwner, Tier 1, so this is unused for them).
      id: adminData?.id || null,
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d", algorithm: "HS256", jwtid: session.jti }
  );

  return res.status(200).json({ token });
}