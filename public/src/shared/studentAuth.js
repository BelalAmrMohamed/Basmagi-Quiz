// =============================================================================
// public/src/shared/studentAuth.js
// Optional student accounts. A student is a Supabase Auth user who is NOT an admin.
// Sign-in reuses the exact same dialog as admins (the log-in component, components/log-in/sign-in.js: OTP + Google /
// GitHub); the only difference is what happens when /api/auth answers 403: instead
// of "you are not an admin, access denied" the session becomes a STUDENT session.
//
// A student session has no JWT of ours. Every request carries the Supabase access
// token (supabase-js refreshes it), and the server (api/_student.js) validates it.
// =============================================================================

import { OWNER_KEY } from "./attemptQueue.js";
import { ensureSharedSupabaseClient } from "./supabaseClientRegistry.js";

export const STUDENT_API = "/api/user-profile";
const SESSION_TIMEOUT_MS = 3000;

export const studentOwnerKey = (userId) => `student:${userId}`;

export function getOwnerKey() {
  try {
    return localStorage.getItem(OWNER_KEY) || null;
  } catch (_) {
    return null;
  }
}

/** Synchronous first-paint hint: this browser last ran as a student. Always confirmed by getStudentSession(). */
export function hasStudentHint() {
  return String(getOwnerKey() || "").startsWith("student:");
}

export function hasStoredSupabaseSession() {
  try {
    return Object.keys(localStorage).some((k) => k.startsWith("sb-") && k.endsWith("-auth-token"));
  } catch (_) {
    return false;
  }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * The live Supabase session as { accessToken, user } or null (signed out / offline with no stored session).
 * getSession() returns the stored session even offline and refreshes it when it can.
 */
export async function getStudentSession({ client } = {}) {
  if (!hasStoredSupabaseSession() && !client) return null;
  try {
    const c = client || (await ensureSharedSupabaseClient());
    if (!c) return null;
    const { data } = await withTimeout(c.auth.getSession(), SESSION_TIMEOUT_MS);
    const s = data?.session;
    if (!s?.access_token || !s.user?.id) return null;
    return { accessToken: s.access_token, user: s.user };
  } catch (_) {
    return null;
  }
}

/**
 * One call to /api/user-profile?action=... Never throws.
 * @returns {Promise<{ok:boolean,status:number,data:any,networkError?:boolean}>}
 */
export async function studentRequest(action, { method = "GET", body, query = "", token, keepalive = false, fetchImpl } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await doFetch(`${STUDENT_API}?action=${encodeURIComponent(action)}${query}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
      cache: "no-store",
    });
  } catch (_) {
    return { ok: false, status: 0, data: null, networkError: true };
  }
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Called by the sign-in dialog and by adminBadgeSync when /api/auth said 403 for a
 * valid Supabase session. Turns that session into a student session.
 *
 * @returns {Promise<{ok:true, profile:object}|{ok:false, reason:"admin-active"|"network"|"server"|"forbidden"}>}
 */
export async function beginStudentSession(session) {
  const { profileStore } = await import("./profileStore.js");
  return profileStore.signInStudent(session);
}

/** Ends the student session on this browser (and clears the cache of the account). */
export async function endStudentSession() {
  const { profileStore } = await import("./profileStore.js");
  return profileStore.signOutStudent();
}
