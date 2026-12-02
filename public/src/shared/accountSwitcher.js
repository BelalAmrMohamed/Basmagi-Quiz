// =============================================================================
// public/src/shared/accountSwitcher.js
// Switching between the admin accounts signed in on this browser.
// The storage model is explained in adminAccounts.js.
//
// A switch commits NOTHING until every check has passed, and puts the previous
// account's session back if any check fails:
//   1. setSession() with the target's own stored tokens (refreshes them if the
//      access token expired; an invalid refresh token drops the account)
//   2. the session must belong to the email we meant to switch to
//   3. auth.getUser(): the Supabase auth server confirms the user still exists
//   4. POST /api/auth: the server re-verifies Admin/Developer status and the
//      per-device session, and mints a fresh admin JWT
//   5. the minted JWT must carry the same email and the admin role
//   6. per-account local state is swapped, the token is committed, stale caches
//      are dropped. The caller then reloads (see finishSwitch) so every module
//      starts from the new account: notification polling, role guards, data.
// =============================================================================

import { ensureSharedSupabaseClient } from "./supabaseClientRegistry.js";
import { requestAdminJwt, commitAdminToken, fullSignOut, getAdminRoleInfo, getToken } from "./adminAuth.js";
import {
  getAccount,
  listAccounts,
  getActiveEmail,
  upsertAccount,
  removeAccount,
  activateAccount,
  invalidateAccountCaches,
  setAccountProfile,
  releaseLiveState,
} from "./adminAccounts.js";

export const SWITCH_MESSAGES = {
  unknown: "هذا الحساب غير موجود في هذا المتصفح.",
  expired: "انتهت جلسة هذا الحساب. سجّل الدخول به مجددًا.",
  mismatch: "تعذّر التحقق من هوية الحساب. سجّل الدخول به مجددًا.",
  forbidden: "هذا الحساب لم يعد لديه صلاحيات المشرف.",
  revoked: "تم تسجيل خروج هذا الحساب من هذا الجهاز. سجّل الدخول به مجددًا.",
  network: "تعذّر الاتصال بالخادم. حاول مرة أخرى.",
  storage: "تعذّر حفظ بيانات الحساب الحالي، لذلك لم يتم التبديل.",
};

const norm = (email) => String(email || "").trim().toLowerCase();
const fail = (reason) => ({ ok: false, reason, message: SWITCH_MESSAGES[reason] });

function claimsOf(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part));
  } catch (_) {
    return null;
  }
}

// A transient failure keeps the stored account; a rejected token drops it.
function isTransient(error) {
  return !!error && (error.name === "AuthRetryableFetchError" || error.status === 0 || error.status >= 500);
}

/**
 * Switches the active account. Resolves { ok: true, isOwner } or
 * { ok: false, reason, message }. Does not reload; call finishSwitch() after.
 */
export async function switchAccount(email) {
  const key = norm(email);
  const target = getAccount(key);
  if (!target) return fail("unknown");
  if (norm(getAdminRoleInfo()?.email) === key && getActiveEmail() === key) {
    return { ok: true, same: true, isOwner: !!getAdminRoleInfo()?.isOwner };
  }

  const client = await ensureSharedSupabaseClient();
  if (!client) return fail("network");

  // Save the outgoing account's newest tokens first: supabase-js rotates refresh
  // tokens, and this is the last moment they are in memory.
  const previous = (await client.auth.getSession()).data?.session || null;
  if (previous) upsertAccount(previous);
  const restorePrevious = async () => {
    if (!previous) return;
    try {
      await client.auth.setSession({ access_token: previous.access_token, refresh_token: previous.refresh_token });
    } catch (_) { }
  };

  // 1 + 2. the target's live Supabase session
  let session;
  try {
    const { data, error } = await client.auth.setSession({
      access_token: target.access_token,
      refresh_token: target.refresh_token,
    });
    if (error || !data?.session) {
      await restorePrevious();
      if (isTransient(error)) return fail("network");
      removeAccount(key);
      return fail("expired");
    }
    session = data.session;
  } catch (_) {
    await restorePrevious();
    return fail("network");
  }
  if (norm(session.user?.email) !== key) {
    removeAccount(key);
    await restorePrevious();
    return fail("mismatch");
  }

  // 3. the auth server still knows this user
  try {
    const { data, error } = await client.auth.getUser(session.access_token);
    if (error || norm(data?.user?.email) !== key) {
      await restorePrevious();
      if (isTransient(error)) return fail("network");
      removeAccount(key);
      return fail("expired");
    }
  } catch (_) {
    await restorePrevious();
    return fail("network");
  }

  // 4. the API re-verifies the admin role and this device's session
  const { status, token } = await requestAdminJwt(session.access_token, { fresh: false });
  if (status !== "ok") {
    await restorePrevious();
    if (status === "forbidden" || status === "revoked") {
      removeAccount(key);
      return fail(status);
    }
    return fail("network");
  }

  // 5. the token we got must be this account's admin token
  const claims = claimsOf(token);
  if (claims?.role !== "admin" || norm(claims.email) !== key) {
    await restorePrevious();
    return fail("mismatch");
  }

  // 6. commit: state first (it throws before changing anything if it cannot save)
  let swapped = false;
  try {
    upsertAccount(session, token);
    ({ swapped } = activateAccount(key));
  } catch (err) {
    console.warn("Account switch aborted:", err);
    await restorePrevious();
    return fail("storage");
  }
  commitAdminToken(token);
  if (swapped) await invalidateAccountCaches();
  return { ok: true, isOwner: !!claims.isOwner };
}

const PROFILE_TTL_MS = 10 * 60 * 1000;

/**
 * Loads the stored accounts' display names and profile pictures from Supabase (via
 * /api/auth, one request for all of them) when the cached copy is older than 10 minutes.
 * @returns {Promise<boolean>} true when something was updated and the UI should redraw
 */
export async function refreshAccountProfiles() {
  const token = getToken();
  if (!token) return false;
  const stale = listAccounts()
    .filter((a) => Date.now() - a.profileAt > PROFILE_TTL_MS)
    .map((a) => a.email);
  if (!stale.length) return false;
  try {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "accounts", emails: stale }),
    });
    if (!res.ok) return false;
    const { profiles = {} } = await res.json();
    for (const email of stale) setAccountProfile(email, profiles[email] || {});
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * After a switch, re-run the page's role guard: developers belong on /control,
 * other admins on /admin. Everything else reloads so each module (notification
 * polling, drafts, page data) starts from the new account.
 */
export function finishSwitch(isOwner) {
  const path = window.location.pathname.replace(/\/+$/, "").replace(/\.html$/, "");
  if (path.endsWith("/control") && !isOwner) window.location.replace("/admin");
  else if (path.endsWith("/admin") && isOwner) window.location.replace("/control");
  else window.location.reload();
}

/**
 * Signs the active account out of this browser only (the other devices and the
 * other accounts here are untouched). If another account is stored, switches to
 * the first one that still verifies.
 * @returns {Promise<{switched: boolean, isOwner?: boolean}>}
 */
export async function signOutActiveAccount() {
  const client = await ensureSharedSupabaseClient();
  const leaving = getActiveEmail();
  await fullSignOut(client);
  for (const account of listAccounts()) {
    const result = await switchAccount(account.email);
    if (result.ok) return { switched: true, isOwner: result.isOwner };
  }
  // Nobody left to switch to: park the leaving account's name/avatar/points so the
  // signed-out visitor does not keep (or add to) them. Signing in again restores them.
  try {
    if (leaving) releaseLiveState(leaving);
  } catch (err) {
    console.warn("Could not park the signed-out account's local state:", err);
  }
  return { switched: false };
}

/** Call before opening the sign-in dialog to add an account: saves the current account's newest tokens. */
export async function prepareToAddAccount() {
  const client = await ensureSharedSupabaseClient();
  const session = (await client?.auth.getSession())?.data?.session;
  if (session) upsertAccount(session);
}

/**
 * Puts the active account's Supabase session back, e.g. after the account that
 * was being added turned out not to be an admin. No-op when nobody is active.
 */
export async function restoreActiveAccountSession() {
  const account = getAccount(getActiveEmail());
  if (!account) return false;
  const client = await ensureSharedSupabaseClient();
  if (!client) return false;
  try {
    const { error } = await client.auth.setSession({
      access_token: account.access_token,
      refresh_token: account.refresh_token,
    });
    return !error;
  } catch (_) {
    return false;
  }
}
