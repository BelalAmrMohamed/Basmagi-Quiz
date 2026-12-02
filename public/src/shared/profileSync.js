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

  const flag = `bq_identity_hydrated:${String(info.email).toLowerCase()}`;
  try {
    if (!force && sessionStorage.getItem(flag)) return false;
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
    sessionStorage.setItem(flag, "1");
  } catch (_) { }

  if (changed) {
    window.dispatchEvent(new CustomEvent("avatarUpdated"));
    window.dispatchEvent(new CustomEvent("thumbnailUpdated"));
  }
  cacheActiveAccountIdentity();
  return changed;
}
