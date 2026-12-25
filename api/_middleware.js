// =============================================================================
// api/_middleware.js
// Shared CORS + JWT verification utilities for all protected endpoints.
// =============================================================================

import jwt from "jsonwebtoken";
import { makeClient } from "./_supabase.js";
import { assertSessionActive } from "./_sessions.js";

// ── CORS ──────────────────────────────────────────────────────────────────────

/**
 * Builds the set of allowed origins from the environment.
 * ALLOWED_ORIGIN can be:
 *   - A single URL:   "https://basmagi-quiz.vercel.app"
 *   - Comma-separated: "https://basmagi-quiz.vercel.app,http://localhost:3000"
 *   - Wildcard:       "*"  (dev/testing only — never use in prod)
 */
function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGIN || "";
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/**
 * Applies CORS headers to the response.
 * Reflects the request Origin if it's in the allowed list;
 * falls back to the first allowed origin otherwise.
 *
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 */
export function applyCors(req, res) {
  const origins = getAllowedOrigins();
  const requestOrigin = req.headers["origin"] || "";
  const isProd =
    process.env.VERCEL_ENV === "production" ||
    process.env.NODE_ENV === "production";

  let allowedOrigin = null;
  if (origins.includes("*")) {
    allowedOrigin = "*";
  } else if (requestOrigin && origins.includes(requestOrigin)) {
    // Reflect the matched origin (required for credentialed requests)
    allowedOrigin = requestOrigin;
  } else if (!origins.length && !isProd) {
    // Local dev convenience when ALLOWED_ORIGIN is unset
    allowedOrigin = "*";
  }

  if (allowedOrigin) {
    res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  }
  if (allowedOrigin !== "*") {
    res.appendHeader
      ? res.appendHeader("Vary", "Origin")
      : res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400"); // cache preflight 24h
}

// ── JWT verification ──────────────────────────────────────────────────────────

/**
 * Decodes and verifies a Bearer JWT without asserting a role — shared by
 * requireAdmin() and requireUserProfile() below so the token-shape checks
 * (missing header, "null"/"undefined" literal, expiry) live in one place.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {object} decoded payload
 */
function decodeBearerToken(req) {
  const authHeader = req.headers["authorization"] || "";

  if (!authHeader.startsWith("Bearer ")) {
    throw new Error("UNAUTHORIZED");
  }

  const token = authHeader.slice(7).trim();
  if (!token || token === "null" || token === "undefined") {
    throw new Error("UNAUTHORIZED");
  }

  try {
    return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
  } catch (err) {
    if (err.name === "TokenExpiredError") throw new Error("TOKEN_EXPIRED");
    throw new Error("UNAUTHORIZED");
  }
}

/**
 * Verifies the `Authorization: Bearer <token>` header.
 * Throws a typed Error string that callers map to HTTP status codes.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {{ role: string, iat: number, exp: number }} decoded payload
 */
export function requireAdmin(req) {
  const payload = decodeBearerToken(req);
  if (payload.role !== "admin") throw new Error("FORBIDDEN");
  return payload;
}

/**
 * requireAdmin() plus the per-device revocation check (api/_sessions.js).
 * Use this wherever a request is made on behalf of an admin: a token whose jti
 * was revoked from the "الأجهزة المتصلة" list is rejected with SESSION_REVOKED.
 * The check is answered from a short in-memory cache and fails open when the
 * database is unreachable (see isSessionRevoked).
 *
 * @param {import('http').IncomingMessage} req
 * @param {object} [supabase] - service-role client; created lazily when omitted
 * @returns {Promise<object>} decoded payload
 */
export async function requireAdminLive(req, supabase = makeClient("service")) {
  const payload = requireAdmin(req);
  await assertSessionActive(supabase, payload);
  return payload;
}

/**
 * Verifies a device-profile JWT (role:"user", minted by
 * /api/user-profile?action=identify — see api/user-profile.js). This is the
 * ONLY server-verified identity anonymous students have on this platform,
 * and is what lesson-comment ownership (edit/delete/react/report) is
 * checked against — never a client-supplied author id.
 *
 * @param {import('http').IncomingMessage} req
 * @returns {{ role: "user", profileId: string, iat: number, exp: number }}
 */
export function requireUserProfile(req) {
  const payload = decodeBearerToken(req);
  if (payload.role !== "user" || !payload.profileId) throw new Error("UNAUTHORIZED");
  return payload;
}

// ── Standard error responses ──────────────────────────────────────────────────

/**
 * Maps auth-related error message strings to HTTP responses.
 * Call this in catch blocks of protected endpoints.
 *
 * @param {Error} err
 * @param {import('http').ServerResponse} res
 * @returns {boolean} true if the error was handled (auth-related), false otherwise
 */
export function handleAuthError(err, res) {
  if (err.message === "TOKEN_EXPIRED") {
    res
      .status(401)
      .json({ error: "انتهت صلاحية الجلسة. يرجى تسجيل الدخول مجددًا." });
    return true;
  }
  if (err.message === "SESSION_REVOKED") {
    res.status(401).json({
      error: "تم تسجيل الخروج من هذا الجهاز. يرجى تسجيل الدخول مجددًا.",
      code: "SESSION_REVOKED",
    });
    return true;
  }
  if (err.message === "FORBIDDEN") {
    res.status(403).json({ error: "غير مصرح" });
    return true;
  }
  if (err.message === "UNAUTHORIZED") {
    res.status(401).json({ error: "غير مصرح" });
    return true;
  }
  return false;
}