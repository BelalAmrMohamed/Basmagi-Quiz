// =============================================================================
// public/src/shared/profileSync.js
// Keeps an admin/developer's identity (name, avatar, thumbnail) consistent
// between localStorage (what the sidebar and /profile render) and the
// admin_users row (what /@handle, the gallery and the account switcher render).
//
//   - hydrateIdentityFromServer(): pulls the server copy into EMPTY local slots
//     (new browser, cleared storage). It never overwrites a value set here.
//   - cacheActiveAccountIdentity(): mirrors the live local identity into the
//     account-switcher cache so the switcher never disagrees with the sidebar.
// =============================================================================

import { getAdminRoleInfo, getToken } from "./adminAuth.js";
import { setAccountProfile } from "./adminAccounts.js";

const SLOTS = [
  ["username", "displayName"],
  ["quiz_user_avatar", "avatarUrl"],
  ["quiz_user_thumbnail", "thumbnailUrl"],
];

export function cacheActiveAccountIdentity() {
  try {
    const info = getAdminRoleInfo();
    if (!info?.email) return;
    setAccountProfile(info.email, {
      displayName: localStorage.getItem("username") || null,
      avatarUrl: localStorage.getItem("quiz_user_avatar") || null,
    });
  } catch (_) { }
}

/**
 * @param {{ force?: boolean }} [options] force: ignore the once-per-tab-session guard
 * @returns {Promise<boolean>} true when a local value was filled in (callers redraw)
 */
export async function hydrateIdentityFromServer({ force = false } = {}) {
  const info = getAdminRoleInfo();
  const token = getToken();
  if (!info?.email || !token) return false;

  // Nothing to fill: every slot already has a local value.
  const missing = SLOTS.some(([key]) => !localStorage.getItem(key));
  if (!missing && !force) return false;
  // Do not hammer the API on every page when the server has nothing either: 20 s per account.
  const flag = `bq_identity_hydrated:${String(info.email).toLowerCase()}`;
  try {
    const last = Number(sessionStorage.getItem(flag) || 0);
    if (!force && Date.now() - last < 20000) return false;
    sessionStorage.setItem(flag, String(Date.now()));
  } catch (_) { }

  let data;
  try {
    const res = await fetch("/api/admin-stats", { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return false;
    data = await res.json();
  } catch (_) {
    return false;
  }

  let changed = false;
  try {
    for (const [key, field] of SLOTS) {
      if (!localStorage.getItem(key) && data?.[field]) {
        localStorage.setItem(key, data[field]);
        changed = true;
      }
    }
  } catch (_) { }

  if (changed) {
    window.dispatchEvent(new CustomEvent("avatarUpdated"));
    window.dispatchEvent(new CustomEvent("thumbnailUpdated"));
  }
  cacheActiveAccountIdentity();
  return changed;
}

/**
 * Server-side totals of the signed-in admin (used when this device has no local history),
 * or null. Cached for the tab so every render shows the same numbers.
 */
export async function fetchServerProgress() {
  const token = getToken();
  if (!token) return null;
  try {
    const res = await fetch("/api/admin-stats", { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const d = await res.json();
    return {
      totalPoints: Number(d.totalPoints) || 0,
      totalQuizzes: Number(d.totalQuizzes) || 0,
      totalBadges: Number(d.totalBadges) || 0,
      currentLevel: Number(d.currentLevel) || 1,
    };
  } catch (_) {
    return null;
  }
}
