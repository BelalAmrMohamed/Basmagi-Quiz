// =============================================================================
// public/src/shared/profileSync.js
// Mirrors the signed-in admin's identity into the account-switcher cache, so the switcher never
// disagrees with the sidebar. That is all that is left of this module: pulling the server copy
// into local slots and the old "server progress" fetch now live in profileStore.js (one store,
// server is the source of truth when signed in).
// =============================================================================

import { getAdminRoleInfo } from "./adminAuth.js";
import { setAccountProfile } from "./adminAccounts.js";
import { profileStore } from "./profileStore.js";

export function cacheActiveAccountIdentity() {
  try {
    const info = getAdminRoleInfo();
    if (!info?.email) return;
    const p = profileStore.getProfile();
    // A picture is cached only as a URL: never a base64 copy in the account registry.
    const url = typeof p.avatarUrl === "string" && !/^(data|blob):/i.test(p.avatarUrl) ? p.avatarUrl : null;
    setAccountProfile(info.email, { displayName: p.displayName || null, avatarUrl: url });
  } catch (_) { }
}
