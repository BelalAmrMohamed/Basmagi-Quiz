// =============================================================================
// public/src/features/profile/studentLeaderboard.js
// The real leaderboard card (replaces the old mock #localLeaderboard list).
// Top 10 signed-in students (private and hidden profiles are excluded by the server),
// my own rank, and a "sign in to join" call to action for everyone else.
// =============================================================================

import { escapeHtml } from "../home/escape-html.js";

/** Only https images and same-origin asset paths are ever used as <img src>. */
export function safeImageUrl(url) {
  return typeof url === "string" && /^(https:\/\/|\/assets\/[A-Za-z0-9_\-./]+$)/.test(url) && !url.includes("..") ? url : "";
}

/** Leaderboard rows only: a few developers still have a small legacy base64 avatar (until scripts/migrate-profile-media.mjs runs). */
function lbImageUrl(url) {
  return safeImageUrl(url) || (typeof url === "string" && url.length <= 60000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url) ? url : "");
}

/** GET /api/user-profile?action=leaderboard. Returns { entries, me } or null. `meHandle`: an admin's own handle (their token is not a Supabase one). */
export async function fetchLeaderboard({ token, meHandle = null, fetchImpl = globalThis.fetch } = {}) {
  try {
    const qs = meHandle && !token ? `&me=${encodeURIComponent(meHandle)}` : "";
    const res = await fetchImpl(`/api/user-profile?action=leaderboard${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: token ? "no-store" : "default",
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.entries) ? data : null;
  } catch (_) {
    return null;
  }
}

/**
 * @param {{entries: object[], me: ({rank:number,totalPoints:number}|null)}} data
 * @param {{ myHandle?: string|null, myPoints?: number, signedIn: boolean }} ctx
 *   myPoints is the profile store's total: my row shows the SAME number as the points tile.
 */
export function leaderboardHtml(data, { myHandle = null, myPoints = null, signedIn }) {
  const mine = String(myHandle || "").toLowerCase();
  const rows = (data?.entries || []).map((e) => {
    const isMe = mine && String(e.handle).toLowerCase() === mine;
    const points = isMe && Number.isFinite(myPoints) ? myPoints : e.totalPoints;
    const name = escapeHtml(e.displayName || e.handle);
    const img = lbImageUrl(e.avatarUrl);
    const avatar = img
      ? `<img class="lb-avatar" src="${escapeHtml(img)}" alt="" loading="lazy" width="32" height="32">`
      : `<span class="lb-avatar lb-avatar-initial" aria-hidden="true">${escapeHtml(String(e.displayName || e.handle).charAt(0).toUpperCase())}</span>`;
    return `
    <a class="lb-row lb-row-avatar${isMe ? " highlight" : ""}" role="listitem" href="/@${encodeURIComponent(e.handle)}" aria-label="الترتيب ${e.rank}: ${name}، ${Number(points).toLocaleString()} نقطة">
      <span class="lb-rank" aria-hidden="true">${e.rank}</span>
      <span class="lb-avatar-hover">${avatar}</span>
      <span class="lb-name">${name}${e.isAdmin ? ' <span class="lb-dev-tag">مطوّر</span>' : ""}${isMe ? " (أنت)" : ""}</span>
      <strong class="lb-metric">${Number(points).toLocaleString()} نقطة</strong>
    </a>`;
  });

  let footer = "";
  if (!signedIn) {
    footer = `<div class="lb-cta"><p>سجّل الدخول لتنضم إلى المتصدرين وتحفظ تقدمك على كل أجهزتك.</p><button type="button" class="nav-btn primary" data-action="lb-sign-in">سجّل الدخول للانضمام</button></div>`;
  } else if (data?.me && !(data.entries || []).some((e) => String(e.handle).toLowerCase() === mine)) {
    const pts = Number.isFinite(myPoints) ? myPoints : data.me.totalPoints;
    footer = `<div class="lb-me" role="listitem"><span class="lb-rank" aria-hidden="true">${data.me.rank}</span><span class="lb-name">ترتيبك (أنت)</span><strong class="lb-metric">${Number(pts).toLocaleString()} نقطة</strong></div>`;
  } else if (signedIn && !data?.me && !(data.entries || []).some((e) => String(e.handle).toLowerCase() === mine)) {
    footer = `<p class="lb-note">ملفك خاص، لذلك لا يظهر في المتصدرين.</p>`;
  }

  const empty = rows.length ? "" : `<p class="lb-note">لا يوجد متصدرون بعد. كن الأول!</p>`;
  return rows.join("") + empty + footer;
}

export async function renderStudentLeaderboard(el, { token, myHandle, myPoints, signedIn, isAdmin = false, fetchImpl, onSignIn }) {
  if (!el) return null;
  const data = (await fetchLeaderboard({ token, meHandle: isAdmin ? myHandle : null, fetchImpl })) || { entries: [], me: null };
  el.innerHTML = leaderboardHtml(data, { myHandle, myPoints, signedIn });
  const btn = el.querySelector?.('[data-action="lb-sign-in"]');
  if (btn && onSignIn) btn.addEventListener("click", onSignIn);
  return data;
}
