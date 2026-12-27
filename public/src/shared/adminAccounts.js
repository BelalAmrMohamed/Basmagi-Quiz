// =============================================================================
// public/src/shared/adminAccounts.js
// Registry of the admin accounts signed in on THIS browser, the per-account
// swap of local state, and the per-browser device id.
//
// THE APPROACH (and why):
//   supabase-js keeps ONE session per storage key. Instead of one client and one
//   storage key per account (every page, the sign-in dialog and the badge sync
//   share a single client through supabaseClientRegistry.js, so that would touch
//   dozens of call sites), we keep the single shared client and a registry:
//
//     localStorage "bq_admin_accounts_v1" = {
//       v: 1,
//       active: "a@x.com" | null,        // account the shared client is signed in as
//       stateOwner: "a@x.com" | null,    // whose per-user local state is live right now
//       accounts: { "a@x.com": { email, access_token, refresh_token, expires_at,
//                                jwt, isOwner, handle, addedAt } }
//     }
//
//   Switching = setSession() with the target's own stored tokens, re-validated
//   against Supabase and /api/auth (see accountSwitcher.js). Everything that
//   already reads the active account keeps working unchanged: the active
//   account's admin JWT is still mirrored in sessionStorage "__bq_adm", which the
//   inline anti-flash scripts in every page read before first paint.
//
//   Per-user local state (username, avatar, drafts...) keeps living in its normal
//   keys for the ACTIVE account. On a switch the outgoing account's values are
//   saved under "bq_acct_state:<email>" and the incoming account's are restored.
//   Theme / animation / High Performance / sidebar preferences are NOT in the
//   list: they are per browser.
//
// This module has no network code and imports nothing, so adminAuth.js can use it
// without an import cycle.
// =============================================================================

import { LIBRARY_KEY } from "./library-key.js";
export const REGISTRY_KEY = "bq_admin_accounts_v1";
export const STATE_PREFIX = "bq_acct_state:";
const PROFILE_PREFIX = "bq_acct_profile:"; // cached display name + picture per account
const DEVICE_KEY = "bq_device_id";
const ANON_SLOT = "__anon__"; // the signed-out visitor's own local state, parked while an account is live

// Per-user local state, swapped on an account switch. NOT included on purpose:
// quiz_theme_pref, quiz_animations_pref, quiz_high_performance_pref,
// sidebar_expanded and other per-browser preferences.
export const PER_USER_KEYS = [
  "username",
  "quiz_user_profile", // userProfile.js
  "quiz_user_avatar", // avatarEngine.js
  "quiz_user_thumbnail", // avatarEngine.js
  "user_avatar_image",
  "bq-nc-toasted", // notification-center.js: welcome toast already shown
  "user_quiz_drafts", // editor-drafts.js
  LIBRARY_KEY, // editor-drafts.js: local workspace
  "quiz_draft",
  "last_quiz_result",
  "quiz_mistakes_v1", // quiz-mistakes.js
  "ai_agent_memory_v1", // learner-memory.js
  "quiz_search_history",
];
// Largest values first to drop if the snapshot does not fit in localStorage.
const HEAVY_KEYS = ["quiz_user_thumbnail", "quiz_user_avatar", "user_avatar_image"];

// ── Device id ────────────────────────────────────────────────────────────────

let memoryDeviceId = null;

/** Random id kept in localStorage; all tabs of one browser share it (one row in the devices list). */
export function getDeviceId() {
  try {
    const stored = localStorage.getItem(DEVICE_KEY);
    if (stored && /^[A-Za-z0-9_-]{8,100}$/.test(stored)) return stored;
  } catch (_) { }
  if (memoryDeviceId) return memoryDeviceId;
  const bytes = new Uint8Array(16);
  try {
    crypto.getRandomValues(bytes);
  } catch (_) {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  memoryDeviceId = id;
  try {
    localStorage.setItem(DEVICE_KEY, id);
  } catch (_) { }
  return id;
}

// ── Registry ─────────────────────────────────────────────────────────────────

function emptyRegistry() {
  return { v: 1, active: null, stateOwner: null, accounts: {} };
}

export function readRegistry() {
  try {
    const parsed = JSON.parse(localStorage.getItem(REGISTRY_KEY) || "null");
    if (parsed && parsed.v === 1 && parsed.accounts && typeof parsed.accounts === "object") {
      return { ...emptyRegistry(), ...parsed };
    }
  } catch (_) { }
  return emptyRegistry();
}

function writeRegistry(reg) {
  localStorage.setItem(REGISTRY_KEY, JSON.stringify(reg));
}

const norm = (email) => String(email || "").trim().toLowerCase();

export function getActiveEmail() {
  return readRegistry().active;
}

/** All accounts on this browser, the active one first. */
export function listAccounts() {
  const reg = readRegistry();
  const rows = Object.values(reg.accounts).map((a) => {
    const profile = readProfile(a.email);
    return {
      email: a.email,
      handle: a.handle || null,
      isOwner: !!a.isOwner,
      active: a.email === reg.active,
      displayName: profile?.displayName || readSnapshot(a.email)?.username || null,
      avatarUrl: profile?.avatarUrl || null,
      profileAt: profile?.at || 0,
    };
  });
  return rows.sort((a, b) => Number(b.active) - Number(a.active) || a.email.localeCompare(b.email));
}

function readProfile(email) {
  try {
    return JSON.parse(localStorage.getItem(PROFILE_PREFIX + norm(email)) || "null");
  } catch (_) {
    return null;
  }
}

// Only https images, base64 data images and same-origin picker presets ("/assets/...", the
// shape avatarEngine stores for Featured Pictures) are ever used as <img src>. Keep in sync
// with switcherAvatarUrl() in api/auth.js.
// https URLs (Storage) and bundled /assets paths only: the registry never holds a base64 picture.
const SAFE_IMAGE = /^(https:\/\/|\/assets\/[A-Za-z0-9_\-./]+$)/i;

/** Caches the name and picture shown in the switcher (not a security boundary: display only). */
export function setAccountProfile(email, { displayName = null, avatarUrl = null } = {}) {
  const safe = typeof avatarUrl === "string" && avatarUrl.length <= 2000 && SAFE_IMAGE.test(avatarUrl) && !avatarUrl.includes("..") ? avatarUrl : null;
  try {
    localStorage.setItem(PROFILE_PREFIX + norm(email), JSON.stringify({ displayName, avatarUrl: safe, at: Date.now() }));
  } catch (_) { }
}

export function getAccount(email) {
  return readRegistry().accounts[norm(email)] || null;
}

function decodeClaims(jwtToken) {
  try {
    const part = jwtToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part));
  } catch (_) {
    return null;
  }
}

/**
 * Stores (or refreshes) an account's Supabase tokens, and its admin JWT when
 * given. A session for an email that is not in the registry is ignored unless a
 * verified admin JWT comes with it: only accounts that passed /api/auth get in.
 */
export function upsertAccount(session, jwtToken) {
  const email = norm(session?.user?.email);
  if (!email || !session.access_token || !session.refresh_token) return false;
  const reg = readRegistry();
  const known = reg.accounts[email];
  if (!known && !jwtToken) return false;
  const claims = jwtToken ? decodeClaims(jwtToken) : null;
  if (jwtToken && (claims?.role !== "admin" || norm(claims.email) !== email)) return false;
  reg.accounts[email] = {
    ...(known || { addedAt: Date.now() }),
    email,
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at || null,
    ...(claims ? { jwt: jwtToken, isOwner: !!claims.isOwner, handle: claims.handle || null } : {}),
  };
  try {
    writeRegistry(reg);
    return true;
  } catch (_) {
    return false;
  }
}

/** Drops an account's tokens (sign-out, no longer an admin, revoked). Its saved local state stays. */
export function removeAccount(email) {
  const key = norm(email);
  const reg = readRegistry();
  if (!reg.accounts[key]) return;
  // NOTE: this only drops tokens. It is called from error/renewal paths too, so it must
  // never touch the local state (name, avatar, points). Use releaseLiveState() for an
  // explicit user sign-out.
  delete reg.accounts[key];
  if (reg.active === key) reg.active = null;
  try {
    localStorage.removeItem(PROFILE_PREFIX + key);
  } catch (_) { }
  try {
    writeRegistry(reg);
  } catch (_) { }
}

export function clearActive() {
  const reg = readRegistry();
  reg.active = null;
  try {
    writeRegistry(reg);
  } catch (_) { }
}

// ── Per-account local state ──────────────────────────────────────────────────

function readSnapshot(email) {
  try {
    return JSON.parse(localStorage.getItem(STATE_PREFIX + norm(email)) || "null");
  } catch (_) {
    return null;
  }
}

function captureLiveState() {
  const state = {};
  for (const key of PER_USER_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) state[key] = value;
  }
  return state;
}

function saveSnapshot(email, state) {
  const slot = STATE_PREFIX + norm(email);
  try {
    localStorage.setItem(slot, JSON.stringify(state));
    return;
  } catch (_) { }
  // Out of room: the images are the largest values and are regenerated from the
  // username (or re-downloaded from the profile, once avatars are stored server-side), so
  // drop those and try once more before giving up.
  const slim = { ...state };
  const dropped = HEAVY_KEYS.filter((key) => key in slim);
  for (const key of HEAVY_KEYS) delete slim[key];
  localStorage.setItem(slot, JSON.stringify(slim)); // throws again if it still does not fit
  // Not silent any more: leave a trace in the console.
  if (dropped.length) console.warn(`[accounts] localStorage is full: left out ${dropped.join(", ")} for ${norm(email)}`);
}

function restoreInto(state) {
  for (const key of PER_USER_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch (_) { }
  }
  for (const [key, value] of Object.entries(state || {})) {
    if (PER_USER_KEYS.includes(key) && typeof value === "string") {
      try {
        localStorage.setItem(key, value);
      } catch (_) { }
    }
  }
}

/**
 * Sign-out: saves `email`'s live values under its own slot, then gives the live keys
 * back to the anonymous visitor (whatever they had before the first sign-in, or empty).
 * Throws BEFORE clearing anything when the values cannot be saved.
 */
export function releaseLiveState(email) {
  const key = norm(email);
  const reg = readRegistry();
  if (reg.stateOwner !== key) return;
  saveSnapshot(key, captureLiveState());
  restoreInto(readSnapshot(ANON_SLOT) || {});
  try {
    localStorage.removeItem(STATE_PREFIX + ANON_SLOT);
  } catch (_) { }
  reg.stateOwner = null;
  reg.everOwned = true;
  writeRegistry(reg);
}

/**
 * Makes `email` the owner of the live per-user keys: saves the previous owner's
 * values, clears the keys, restores this account's saved values (none for an
 * account that was never active here). Throws BEFORE clearing anything when the
 * outgoing values cannot be saved, so a failed switch loses nothing.
 */
export function swapLocalState(fromEmail, toEmail) {
  if (!fromEmail || norm(fromEmail) === norm(toEmail)) return;
  saveSnapshot(fromEmail, captureLiveState());
  const incoming = readSnapshot(toEmail) || {};
  for (const key of PER_USER_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch (_) { }
  }
  for (const [key, value] of Object.entries(incoming)) {
    if (PER_USER_KEYS.includes(key) && typeof value === "string") {
      try {
        localStorage.setItem(key, value);
      } catch (_) { }
    }
  }
}

/**
 * Marks `email` as the active account and hands it the per-user local state.
 * The first account ever signed in on a browser adopts what is already there
 * (what the visitor had before signing in); after that the state follows the
 * account. `stateOwner` outlives a sign-out on purpose: the live keys still hold
 * that account's values, so the NEXT account to sign in must not inherit them.
 * @returns {{changed: boolean, swapped: boolean}} `swapped` is true when another
 *   account's local state was saved away (callers then drop stale caches)
 */
export function activateAccount(email) {
  dropStudentLiveState();
  const key = norm(email);
  const reg = readRegistry();
  const changed = reg.active !== key;
  let swapped = !!(reg.stateOwner && reg.stateOwner !== key);
  if (swapped) {
    swapLocalState(reg.stateOwner, key);
  } else if (!reg.stateOwner) {
    // Nobody owns the live keys (signed out, or never signed in here).
    const own = readSnapshot(key);
    if (own || reg.everOwned) {
      // Returning account gets its own values back; a different new account starts clean.
      // The visitor's current values are parked, not lost.
      saveSnapshot(ANON_SLOT, captureLiveState());
      restoreInto(own || {});
      swapped = true;
    }
    // else: the first account ever on this browser adopts what is already there.
  }
  // Self-heal: this account already owns the live keys but they are empty while its saved
  // snapshot still has data (state wiped by an earlier bug or a failed switch). Restore it.
  if (reg.stateOwner === key && !swapped) {
    const hasLive = !!(localStorage.getItem("username") || localStorage.getItem("quiz_user_profile"));
    const snap = readSnapshot(key);
    if (!hasLive && snap && (snap.username || snap.quiz_user_profile)) restoreInto(snap);
  }
  reg.everOwned = true;
  reg.stateOwner = key;
  reg.active = key;
  writeRegistry(reg);
  adoptCachedIdentity(key);
  return { changed, swapped };
}

// A signed-in student's cached profile (server data, see profileStore.js) is not the next admin's
// to adopt as "what was already on this browser". Unsent attempts stay in the attempt queue,
// tagged with their owner, and go out when that student signs in again.
function dropStudentLiveState() {
  try {
    const owner = localStorage.getItem("bq_profile_owner");
    if (!owner || !owner.startsWith("student:")) return;
    for (const key of PER_USER_KEYS) localStorage.removeItem(key);
    localStorage.removeItem("bq_profile_cache_v1");
    localStorage.removeItem("bq_follows_v1");
    localStorage.removeItem("bq_profile_owner");
  } catch (_) { }
}

/** Drops caches that belong to the previous account (offline quiz cache in IndexedDB). */
export async function invalidateAccountCaches() {
  try {
    const { clearQuizIDB } = await import("./quiz-idb.js");
    await Promise.race([clearQuizIDB(), new Promise((resolve) => setTimeout(resolve, 2000))]);
  } catch (err) {
    console.warn("Could not clear the cached quiz data:", err);
  }
}

/** Name + picture cached for the active account (what the switcher shows), or null. */
export function getActiveIdentity() {
  const email = readRegistry().active;
  if (!email) return null;
  const p = readProfile(email);
  return p ? { displayName: p.displayName || null, avatarUrl: p.avatarUrl || null } : null;
}

// Fills EMPTY local name/avatar slots from the cached profile of `email` (what the switcher
// already shows), so a freshly activated account never shows the default "مستخدم" while the
// real profile is still loading from the server.
function adoptCachedIdentity(email) {
  const p = readProfile(email);
  if (!p) return;
  try {
    if (!localStorage.getItem("username") && p.displayName) localStorage.setItem("username", p.displayName);
    if (!localStorage.getItem("quiz_user_avatar") && p.avatarUrl && !String(p.avatarUrl).startsWith("data:")) localStorage.setItem("quiz_user_avatar", p.avatarUrl);
  } catch (_) { }
}

/** Calls back when ANOTHER tab changes the active account. */
export function watchActiveAccount(onChange) {
  window.addEventListener("storage", (event) => {
    if (event.key !== REGISTRY_KEY) return;
    let before = null;
    try {
      before = JSON.parse(event.oldValue || "null")?.active || null;
    } catch (_) { }
    const reg = readRegistry();
    if (before !== reg.active) onChange({ active: reg.active, jwt: reg.accounts[reg.active || ""]?.jwt || null });
  });
}
