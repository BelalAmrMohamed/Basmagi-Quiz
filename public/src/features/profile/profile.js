// public/src/features/profile/profile.js - Enhanced with All Features

import { gameEngine, BADGES } from "../../shared/gameEngine.js";
import { avatarEngine } from "../../shared/avatarEngine.js";
import { getManifest } from "../../shared/quizManifest.js";
import { InfiniteList } from "./infiniteScroll.js";
import { initAvatarPicker } from "../../shared/avatarPicker.js";
import {
  renderActivityHeatmap,
  renderCategoryMastery,
  renderNextBadges,
  renderUploadedContent,
  activityLabelFor,
} from "./profileWidgets.js";

import {
  showNotification,
  _confirm,
  _prompt,
} from "../../components/notifications/notifications.js";
import { getAdminRoleInfo, getToken } from "../../shared/adminAuth.js";
import { cacheActiveAccountIdentity } from "../../shared/profileSync.js";
import { validateUsername } from "../../shared/user-name-validation.js";
import { MAX_BIO_LENGTH } from "../../shared/userProfile.js";
import { renderLevelGauge } from "../../shared/levelGauge.js";
import { profileStore, peekStudentHandle } from "../../shared/profileStore.js";
import { hasStudentHint, getStudentSession, studentRequest } from "../../shared/studentAuth.js";
import { mountSignInPrompt } from "../../shared/signInPrompt.js";
import { openSignInDialog } from "../../components/log-in/sign-in.js";
import { escapeHtml } from "../home/escape-html.js";
import { mountCreatorStats } from "./creatorStats.js";
import { renderStudentLeaderboard, safeImageUrl } from "./studentLeaderboard.js";
import { mergeHeatmap, heatmapFromHistory, progressSummary, isValidGoal, MIN_WEEKLY_GOAL, MAX_WEEKLY_GOAL } from "../../shared/streak.js";
import { parseProgressFile, downloadJson, exportFileName } from "../../shared/progressExport.js";
import { streakGoalHtml } from "./streakGoalCard.js";
import { follows, FOLLOWS_EVENT, canShowFollowers } from "../../shared/follows.js";
import {
  adminAvatarUrl,
} from "./leaderboardIdentity.js";

let examList = [];
let examById = new Map();
let badgeById = new Map(BADGES.map((b) => [b.id, b]));
let historyList = null;
let bookmarksList = null;
let fetchedAdminHandle = null;

// Bumped on every refreshUI() call; async renderers that resolve after a
// newer refresh has started check this to avoid clobbering fresher DOM
// state with a stale response (fixes the race between overlapping
// renderLeaderboard/fetchAndRenderAdminStats calls).
let refreshToken = 0;

function setExamList(list) {
  examList = list || [];
  examById = new Map(examList.map((e) => [e.id, e]));
}

export function refreshUI(options = {}) {
  const { skipNetworkFetches = false } = options;
  const myToken = ++refreshToken;
  const user = gameEngine.getUserData();

  // Everything about "who am I" comes from the profile store (local, student or admin).
  const prof = profileStore.getProfile();
  const hasCustomName = !!prof.displayName;
  const currentName = prof.displayName || "مستخدم";

  renderStats(user);
  renderAvatar(user, currentName);
  renderThumbnail(user);
  renderHistory(user);
  renderBookmarks(user);
  renderBadges(user);
  if (!skipNetworkFetches) {
    renderLeaderboard(user, currentName, myToken);
    // Top Admins gallery: a public showcase, no auth needed (see renderAdminGallery).
    renderAdminGallery(myToken);
    const me = profileStore.getProfile();
    renderFollowStats(me.signedIn ? me.handle : null, true);
    renderAchievements(me.signedIn ? me.handle : null);
  }
  renderActivityHeatmap(heatmapSource(user));
  renderCategoryMastery(user, examList);
  renderNextBadges(user);

  const nameDisplay = document.getElementById("userNameDisplay");
  if (nameDisplay) {
    nameDisplay.textContent = currentName;
    document.title = currentName;
  }

  const headerTitle = document.getElementById("userNameHeader");
  if (headerTitle) {
    const greeting = hasCustomName ? currentName : "لوحة تحكم المستخدم";
    headerTitle.textContent = greeting;
    headerTitle.setAttribute("data-text", greeting);

    headerTitle.classList.add("editable-username");
    headerTitle.title = "انقر لتغيير اسمك";
    headerTitle.onclick = async () => {
      const newName = await _prompt("أدخل اسمك الجديد:", currentName);
      if (newName === null) return;
      const trimmed = newName.trim();
      if (trimmed) {
        const validation = validateUsername(trimmed);
        if (!validation.valid) {
          showNotification(validation.message, "", "error");
          return;
        }
      }
      // Optimistic: the UI changes now; signed in, the store syncs it and reports the status.
      profileStore.update({ displayName: trimmed });
      cacheActiveAccountIdentity();
      refreshUI({ skipNetworkFetches: true });
      window.dispatchEvent(new Event("storage"));
    };
  }

  const roleInfo = getAdminRoleInfo();
  const isStudent = profileStore.isStudent();
  const currentHandle = prof.handle || roleInfo?.handle || fetchedAdminHandle;
  const adminHandleWrap = document.getElementById("adminHandleDisplayWrap");
  if (adminHandleWrap && currentHandle) {
    document.getElementById("adminHandleDisplay").textContent = "@" + currentHandle;
    adminHandleWrap.style.display = "inline-flex";

    const copyBtn = document.getElementById("inlineCopyLinkBtn");
    if (copyBtn) {
      copyBtn.onclick = () => {
        const url = window.location.origin + "/@" + currentHandle;
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(url).then(() => {
            copyBtn.classList.add("is-copied");
            showNotification("تم نسخ رابط الحساب بنجاح");
            setTimeout(() => {
              copyBtn.classList.remove("is-copied");
            }, 2000);
          });
        } else {
          _prompt("انسخ الرابط التالي:", url);
        }
      };
    }

    // Handle editing: admins/developers and signed-in students (own dashboard only).
    const editBtn = document.getElementById("editHandleBtn");
    if (editBtn && (roleInfo || isStudent)) {
      editBtn.style.display = "inline-flex";
      editBtn.onclick = () => editHandle(currentHandle);
    }
  }

  setupBioEditor();
  setupPrivacyToggle(isStudent, prof.isPrivate);
  renderStreakGoalCard();
  setupBackupCard();

  if (roleInfo) {
    applyRoleBadges(roleInfo.role, roleInfo.isOwner);
    setActivityLabel(roleInfo);
    if (!skipNetworkFetches) {
      renderUploadedContent();
      fetchAndRenderAdminStats(undefined, myToken, false).then((result) => {
        if (result) setupSocialLinks(true, profileStore.getProfile().socialLinks || result.socialLinks || {});
      });
    } else {
      setupSocialLinks(true, profileStore.getProfile().socialLinks || currentSocialLinks);
    }
  } else {
    setActivityLabel(null);
    // Students own their social links too; signed-out users have no public profile to put them on.
    if (isStudent) setupSocialLinks(true, prof.socialLinks || {});
  }
  renderSyncStatus(prof);
}

/** Activity data for the heatmap: the SAME day map the streak and weekly goal use (UTC day keys). */
function heatmapSource(user) {
  const map = profileStore.getHeatmap();
  const merged = map ? mergeHeatmap(map, (user.history || []).filter((h) => h.pending)) : heatmapFromHistory(user.history);
  const history = [];
  Object.keys(merged).forEach((date) => {
    // Local noon of that day stays on the same calendar day in every time zone, whereas a bare
    // "YYYY-MM-DD" (UTC midnight) would slip a day back west of UTC.
    for (let i = 0; i < (Number(merged[date]) || 0); i += 1) history.push({ date: `${date}T12:00:00` });
  });
  return { ...user, history };
}

// Sets the activity-card heading text based on role: "نشاط المشرف" for
// admins, "نشاط المطور" for developers/devs, plain "نشاطك" for everyone else
// (regular users, or before role info has resolved).
function setActivityLabel(roleInfo) {
  // Text lives in a dedicated inner span (not the h3 itself) so this can
  // update the label without wiping out the heading's .section-icon SVG.
  const titleEl = document.getElementById("activityHeatmapTitleText");
  if (titleEl) titleEl.textContent = activityLabelFor(roleInfo);
}

function applyRoleBadges(role, isOwner) {
  const roleBadge = document.getElementById("roleBadge");
  if (!roleBadge) return;

  roleBadge.style.display = "inline-flex";
  roleBadge.setAttribute("role", "button");
  roleBadge.setAttribute("tabindex", "0");
  roleBadge.onclick = () => openRoleInfoModal(isOwner);
  roleBadge.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openRoleInfoModal(isOwner);
    }
  };

  if (isOwner) {
    roleBadge.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`;
    roleBadge.className = "role-badge developer-badge";
    roleBadge.title = "مطور";
    roleBadge.setAttribute("aria-label", "مطور — اضغط لمعرفة المزيد");
  } else if (role === "admin") {
    roleBadge.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
    roleBadge.className = "role-badge admin-badge";
    roleBadge.title = "مشرف";
    roleBadge.setAttribute("aria-label", "مشرف — اضغط لمعرفة المزيد");
  }
}

// Top Admins gallery ("أفضل المشرفين") — horizontal, scrollable strip of
// every top admin (not just the current viewer). Public: shown at the
// bottom of .profile-main on a visited /@handle profile, and on /profile
// for every viewer regardless of role — signed-out, regular signed-in, or
// admin/dev alike — since it's a showcase of the platform's admins, not a
// personal dashboard widget. (Previously the /profile call site sat inside
// the roleInfo-gated block in refreshUI(), so it only ever rendered for a
// signed-in admin/dev viewing their own dashboard; every other visitor
// saw #adminGallerySection stay in its default `display:none`. Moved to
// run alongside the leaderboard instead.) Data source is the same endpoint
// the old admin leaderboard card used (/api/admin-stats?leaderboard=true —
// see admin.js's isLeaderboard branch) — handle, avatar, role, isOwner, and
// uploaded-quiz count per admin — just rendered as gallery cards instead of
// leaderboard rows. Needs no auth: it's a public GET and the function hides
// its own section if the response is empty or the fetch fails.
let adminGalleryArrowsWired = false;
async function renderAdminGallery(myToken = refreshToken) {
  const section = document.getElementById("adminGallerySection");
  const galleryEl = document.getElementById("adminGallery");
  if (!section || !galleryEl) return;

  let admins = [];
  try {
    const res = await fetch("/api/admin-stats?leaderboard=true");
    // A newer refreshUI() call started while this fetch was in flight —
    // discard this response so it can't overwrite fresher DOM state.
    if (myToken !== refreshToken) return;
    if (res.ok) admins = await res.json();
  } catch (e) {
    // no-op: section stays hidden below, same as the old leaderboard's
    // silent-fail-to-empty-state behavior.
  }

  if (!Array.isArray(admins) || admins.length === 0) {
    section.style.display = "none";
    galleryEl.innerHTML = "";
    return;
  }

  // The profile being looked at (visited /@handle, or my own page) is marked in the strip.
  const m = /^\/@([^/?#]+)/.exec(window.location.pathname);
  let currentGalleryHandle = "";
  try { currentGalleryHandle = m ? decodeURIComponent(m[1]).toLowerCase() : ""; } catch (_) { /* keep empty */ }
  if (!currentGalleryHandle) {
    const own = profileStore.getProfile();
    if (own.signedIn && own.handle) currentGalleryHandle = String(own.handle).toLowerCase();
  }

  galleryEl.innerHTML = admins
    .map((entry) => {
      const displayName = escapeHtml(entry.displayName || entry.handle);
      const avatar = escapeHtml(adminAvatarUrl(entry));
      const quizzes = (entry.totalQuizzes || 0).toLocaleString();
      const lessons = (entry.totalLessons || 0).toLocaleString();
      const notebooks = Number(entry.totalNotebooks) || 0;
      const handle = escapeHtml((entry.handle || "").replace(/^@/, ""));
      const profileHref = handle ? `/@${encodeURIComponent((entry.handle || "").replace(/^@/, ""))}` : null;

      let badgeHtml = "";
      if (entry.isOwner) {
        badgeHtml = `<span class="admin-gallery-badge role-badge developer-badge" title="مطور" aria-label="مطور"><svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg></span>`;
      } else if (entry.role === "admin") {
        badgeHtml = `<span class="admin-gallery-badge role-badge admin-badge" title="مشرف" aria-label="مشرف"><svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg></span>`;
      }

      const hasBadge = !!(entry.isOwner || entry.role === "admin");
      const avatarClass = hasBadge ? "admin-gallery-avatar has-badge" : "admin-gallery-avatar";

      const cardInner = `
        <span class="admin-gallery-avatar-wrap">
          <img class="${avatarClass}" src="${avatar}" alt="الصورة الشخصية لـ ${displayName}" loading="lazy" width="96" height="96">
          ${badgeHtml}
        </span>
        <span class="admin-gallery-handle" dir="ltr">@${handle}</span>
        <span class="admin-gallery-meta">${quizzes} امتحان • ${lessons} درس${notebooks ? ` • ${notebooks.toLocaleString()} دفتر` : ""}</span>
      `;

      const isCurrent = !!handle && handle.toLowerCase() === currentGalleryHandle;
      const cls = isCurrent ? "admin-gallery-item is-active" : "admin-gallery-item";
      return profileHref
        ? `<a class="${cls}" role="listitem" href="${profileHref}" ${isCurrent ? 'aria-current="page"' : ""} aria-label="عرض الملف الشخصي لـ ${displayName}">${cardInner}</a>`
        : `<div class="${cls}" role="listitem">${cardInner}</div>`;
    })
    .join("");

  section.style.display = "";

  if (!adminGalleryArrowsWired) {
    adminGalleryArrowsWired = true;
    const prevBtn = document.getElementById("adminGalleryPrev");
    const nextBtn = document.getElementById("adminGalleryNext");
    // One card's worth of scroll per click (avatar + gaps); recalculated
    // per click rather than cached, since the gallery's contents (and
    // therefore item width) can change between refreshes.
    const scrollByCard = (dir) => {
      const item = galleryEl.querySelector(".admin-gallery-item");
      const amount = item ? item.getBoundingClientRect().width + 16 : 200;
      galleryEl.scrollBy({ left: dir * amount, behavior: "smooth" });
    };
    // RTL-aware: "prev"/"next" here mean visually left/right arrow
    // buttons, not fixed scroll directions, so the actual scrollBy sign
    // is derived from the page's own direction rather than hardcoded.
    const isRtl = document.documentElement.dir === "rtl";
    if (prevBtn) {
      prevBtn.onclick = () => scrollByCard(isRtl ? 1 : -1);
    }
    if (nextBtn) {
      nextBtn.onclick = () => scrollByCard(isRtl ? -1 : 1);
    }
    // Bug 4: the arrows are only useful when the strip actually overflows
    // its container — with few admins (or a wide viewport) everything
    // fits and the arrows would just sit there doing nothing. Re-checked
    // on resize since the overflow state depends on viewport width, not
    // just item count.
    window.addEventListener("resize", updateAdminGalleryArrowVisibility);
    galleryEl.addEventListener("scroll", updateAdminGalleryArrowVisibility, { passive: true });
  }
  const activeCard = galleryEl.querySelector(".admin-gallery-item.is-active");
  if (activeCard) {
    try { galleryEl.scrollTo({ left: activeCard.offsetLeft - (galleryEl.clientWidth - activeCard.offsetWidth) / 2 - galleryEl.offsetLeft, behavior: "auto" }); } catch (_) { /* ignore */ }
  }

  updateAdminGalleryArrowVisibility();
}

// Shows/hides .admin-gallery-arrow buttons based on whether #adminGallery
// currently overflows horizontally. Safe to call any time after the
// gallery has been rendered (including from the resize listener below,
// where the gallery may since have been emptied/hidden).
//
// Uses removeProperty() rather than setting display:"" so the existing
// @media (max-width: 480px) { display: none } rule in profile.css can
// still win on small screens — an inline style="" left behind by a wider
// viewport would otherwise out-specificity that media query once set.
function updateAdminGalleryArrowVisibility() {
  const galleryEl = document.getElementById("adminGallery");
  const prevBtn = document.getElementById("adminGalleryPrev");
  const nextBtn = document.getElementById("adminGalleryNext");
  if (!galleryEl || !prevBtn || !nextBtn) return;

  const isOverflowing = galleryEl.scrollWidth > galleryEl.clientWidth + 1;
  [prevBtn, nextBtn].forEach((btn) => {
    if (isOverflowing) {
      btn.style.removeProperty("display");
    } else {
      btn.style.display = "none";
    }
  });
  // Dim the arrow at the end of the strip it can no longer scroll towards (works for RTL scrollLeft too).
  const pos = Math.abs(galleryEl.scrollLeft);
  prevBtn.disabled = pos < 2;
  nextBtn.disabled = pos + galleryEl.clientWidth >= galleryEl.scrollWidth - 2;
}

// Role info modal — replaces the old generic showNotification() toast on
// #roleBadge click with a small dismissible overlay (same .contact-overlay
// shell as #userInfoOverlay / #contactDevOverlay) that explains, in plain
// Arabic, what "مطور" (developer/owner) vs "مشرف" (admin) actually means.
// Works identically on the owner's own dashboard and on public /@handle
// profiles, since it only needs the isOwner flag already resolved by
// applyRoleBadges()'s caller in both contexts.
function openRoleInfoModal(isOwner) {
  const overlay = document.getElementById("roleInfoOverlay");
  if (!overlay) return;

  const titleEl = document.getElementById("roleInfoTitle");
  const descEl = document.getElementById("roleInfoDesc");
  const iconEl = document.getElementById("roleInfoIcon");

  if (isOwner) {
    iconEl.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`;
    iconEl.className = "role-info-icon developer-badge";
    titleEl.textContent = "مطور";
    descEl.textContent =
      "هذا الحساب هو حساب أحد مطوري المنصة، ولديه صلاحية كاملة على النظام، بما في ذلك إدارة المستخدمين والامتحانات والإعدادات.";
  } else {
    iconEl.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;
    iconEl.className = "role-info-icon admin-badge";
    titleEl.textContent = "مشرف";
    descEl.textContent =
      "هذا الحساب مشرف على المنصة، ولديه صلاحيات إدارية مثل مراجعة البلاغات ورفع الامتحانات، دون الوصول لكامل إعدادات النظام.";
  }

  overlay.style.display = "flex";
}

function closeRoleInfoModal() {
  const overlay = document.getElementById("roleInfoOverlay");
  if (overlay) overlay.style.display = "none";
}
window.closeRoleInfoModal = closeRoleInfoModal;

// isVisitorContext controls whether totalPoints/totalQuizzes/totalBadges/
// currentLevel get written to the DOM from this response.
//   - Own dashboard: NO. Those four are localStorage-only, always — the
//     local copy (gameEngine) is the source of truth for what the owner
//     sees. The DB row is synced FROM local (see profileStore.js),
//     never the other way, so this response should never write over them.
//   - Visitor view: YES. An anonymous visitor can't read someone else's
//     localStorage, so this DB-mirrored response is the only source of
//     that data available at all.
async function fetchAndRenderAdminStats(
  handle = null,
  myToken = refreshToken,
  isVisitorContext = false,
) {
  document.getElementById("adminStatsGrid").style.display = "grid";
  try {
    const token = getToken();
    const headers = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    // No handle = the signed-in admin's own dashboard (resolved from the JWT).
    let url = "/api/admin-stats";
    url += handle ? `?handle=${encodeURIComponent(handle)}` : "?me=true";

    const res = await fetch(url, { headers });
    const data = await res.json();

    // A newer refreshUI() call started while this fetch was in flight —
    // discard this response so it can't overwrite fresher DOM state.
    if (myToken !== refreshToken) return;

    if (res.ok) {
      if (data.handle) fetchedAdminHandle = data.handle;
      // Own-dashboard bio (isVisitorContext=false): setupBioEditor() runs
      // synchronously earlier in refreshUI(), before this fetch resolves,
      // so it can't know the bio yet on first paint. Stash it for next
      // time (same pattern fetchedAdminHandle uses above) AND patch the
      // already-rendered display directly here, so the owner doesn't see
      // the "أضف وصفاً..." empty state flash before a real bio loads.
      // Own dashboard: identity (name, bio, pictures, totals) is the profile store's job, not this call's.

      document.getElementById("adminUploadedQuizzes").textContent =
        data.uploadedQuizzes || 0;
      const lessonsEl = document.getElementById("adminUploadedLessons");
      if (lessonsEl) lessonsEl.textContent = data.uploadedLessons || 0;
      const notebooksEl = document.getElementById("adminUploadedNotebooks");
      if (notebooksEl) notebooksEl.textContent = data.uploadedNotebooks || 0;
      document.getElementById("adminReportsCount").textContent =
        data.reportsCount || 0;
      document.getElementById("adminResolvedReportsCount").textContent =
        data.resolvedReports || 0;

      // Public creator stats for everyone; most-reported questions only on the owner's own dashboard.
      mountCreatorStats(document.getElementById("creatorStatsSection"), {
        handle: data.handle || handle,
        own: !isVisitorContext,
        token: !isVisitorContext ? token : null,
      });

      if (isVisitorContext) {
        // Public stats grid — only meaningful here, see comment above.
        if (
          document.getElementById("totalPoints") &&
          typeof data.totalPoints !== "undefined"
        ) {
          document.getElementById("totalPoints").textContent = Number(data.totalPoints).toLocaleString(); // same format as the owner tile
        }
        if (
          document.getElementById("totalQuizzes") &&
          typeof data.totalQuizzes !== "undefined"
        ) {
          document.getElementById("totalQuizzes").textContent = Number(data.totalQuizzes).toLocaleString();
        }
        if (
          document.getElementById("totalBadges") &&
          typeof data.totalBadges !== "undefined"
        ) {
          document.getElementById("totalBadges").textContent = Number(data.totalBadges).toLocaleString();
        }
        if (
          document.getElementById("currentLevel") &&
          typeof data.currentLevel !== "undefined"
        ) {
          document.getElementById("currentLevel").textContent = Number(data.currentLevel).toLocaleString();
        }
      }

      // Return a richer object so callers (visitor view) can act on
      // avatar/thumbnail/totals directly after the fetch resolves.
      return {
        role: data.role,
        isOwner: !!data.isOwner,
        avatarUrl: data.avatarUrl || null,
        thumbnailUrl: data.thumbnailUrl || null,
        displayName: data.displayName || null,
        bio: data.bio || null,
        uploadedQuizzes: data.uploadedQuizzes || 0,
        uploadedNotebooks: data.uploadedNotebooks || 0,
        socialLinks: data.socialLinks || {},
        totalPoints:
          typeof data.totalPoints !== "undefined" ? data.totalPoints : 0,
        totalQuizzes:
          typeof data.totalQuizzes !== "undefined" ? data.totalQuizzes : 0,
        totalBadges:
          typeof data.totalBadges !== "undefined" ? data.totalBadges : 0,
        currentLevel:
          typeof data.currentLevel !== "undefined" ? data.currentLevel : 1,
        activityHeatmap: data.activityHeatmap || {},
        weeklyGoal: data.weeklyGoal,
      };
    }
  } catch (e) { }
  return null;
}

// Prompts for a new handle (admins and students), validates it client-side (same rules as
// api/_handle.js) and sends it through the profile store. The server still enforces
// uniqueness and the 30-day cooldown; a rejection comes back as the sync status message.
async function editHandle(currentHandle) {
  const input = await _prompt("أدخل معرّفك الجديد (بدون @):", currentHandle || "");
  if (input === null) return;

  const trimmed = input.trim().replace(/^@+/, "");
  if (!trimmed || trimmed === currentHandle) return;

  const cleanHandle = trimmed.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30);
  if (cleanHandle.length < 3) {
    showNotification("المعرّف قصير جداً (الحد الأدنى 3 أحرف)", "", "error");
    return;
  }

  const result = await profileStore.update({ handle: cleanHandle });
  if (result && result.ok === false && !result.conflict) {
    showNotification(profileStore.getProfile().sync.message || "تعذّر حفظ المعرّف", "", "error");
    return;
  }
  showNotification("تم تحديث المعرّف بنجاح", "", "success");
  // The owner's page lives at /@handle: follow the new handle.
  if (profileStore.getProfile().signedIn && /^\/@/.test(window.location.pathname)) {
    window.location.replace("/@" + cleanHandle);
    return;
  }
  refreshUI({ skipNetworkFetches: true });
}

// Renders the current bio (or empty state) into the read-only display and
// wires the edit button to a save/cancel textarea, mirroring the
// editable-username inline pattern above but as a dedicated small form
// since a single-line _prompt() isn't a great fit for multi-line bio text.
//
// Two persistence paths, chosen by `isAdmin`:
//   - Admin/dev accounts: server-backed (admin_users.bio via
//     /api/admin-stats), also shown on the public /@handle visitor view.
//   - Regular users: no server account exists for them at all (see
//     api/user-profile.js — device_id there only tracks quiz progress,
//     never identity fields), so this is purely a localStorage round trip
//     through userProfile.getBio()/setBio(), own-dashboard only.
function setupBioEditor() {
  const wrapEl = document.getElementById("profileBioWrap");
  const editBtn = document.getElementById("editBioBtn");
  const formEl = document.getElementById("profileBioForm");
  const textareaEl = document.getElementById("profileBioTextarea");
  const saveBtn = document.getElementById("saveBioBtn");
  const cancelBtn = document.getElementById("cancelBioBtn");
  const counterEl = document.getElementById("profileBioCounter");
  if (!wrapEl || !editBtn || !formEl || !textareaEl) return;

  // The store is the single source: local bio (signed out) or the server's bio (signed in).
  const getCurrentBio = () => profileStore.getProfile().bio || "";

  renderBioDisplay(getCurrentBio());
  wrapEl.style.display = "flex";

  editBtn.onclick = () => {
    textareaEl.value = getCurrentBio();
    updateCounter();
    wrapEl.style.display = "none";
    formEl.style.display = "flex";
    textareaEl.focus();
  };

  cancelBtn.onclick = () => {
    formEl.style.display = "none";
    wrapEl.style.display = "flex";
  };

  function updateCounter() {
    if (!counterEl) return;
    counterEl.textContent = `${textareaEl.value.length}/${MAX_BIO_LENGTH}`;
  }
  textareaEl.oninput = updateCounter;

  saveBtn.onclick = async () => {
    const newBio = textareaEl.value.trim();
    if (newBio.length > MAX_BIO_LENGTH) {
      showNotification(`الوصف طويل جداً (الحد الأقصى ${MAX_BIO_LENGTH} حرف)`, "", "error");
      return;
    }
    // Optimistic: shown at once; signed in, the sync chip reports saved / syncing / failed.
    profileStore.update({ bio: newBio });
    renderBioDisplay(newBio);
    formEl.style.display = "none";
    wrapEl.style.display = "flex";
  };
}

// "+ متابعة" on a public admin/developer profile. Students follow (and get bell notifications for new
// uploads); signed-out visitors are sent to sign in; admins can follow too (their bell is the admin inbox).
function setupFollowButton(handle, isStudentProfile) {
  const btn = document.getElementById("followBtn");
  if (!btn || isStudentProfile) return;
  // Not on my own page (nobody follows themselves).
  const mine = String(getAdminRoleInfo()?.handle || "").toLowerCase();
  if (mine && mine === String(handle || "").toLowerCase()) return;
  const paint = () => {
    const on = follows.isFollowing("admin", handle);
    btn.textContent = on ? "✓ تتابع هذا الحساب" : "+ متابعة";
    btn.setAttribute("aria-pressed", String(on));
  };
  btn.style.display = "inline-flex";
  paint();
  window.addEventListener(FOLLOWS_EVENT, paint);
  window.addEventListener(FOLLOWS_EVENT, () => setTimeout(() => renderFollowStats(handle, false), 400));
  if (follows.canFollow()) follows.load().then(paint).catch(() => { });
  btn.onclick = async () => {
    if (!follows.canFollow()) {
      showNotification("سجّل الدخول لتتابع هذا الحساب وتصلك إشعارات برفعاته الجديدة", "", "info");
      openSignInDialog();
      return;
    }
    const wasOn = follows.isFollowing("admin", handle);
    btn.disabled = true;
    const r = wasOn ? await follows.unfollow("admin", handle) : await follows.follow("admin", handle);
    btn.disabled = false;
    paint();
    if (r.ok) showNotification(wasOn ? "تم إلغاء المتابعة" : "تمت المتابعة، ستصلك إشعارات بالجديد", "", "success");
    else if (r.needsSignIn) openSignInDialog();
    else showNotification(r.error || "تعذّر تنفيذ العملية", "", "error");
  };
}

// Owner dashboard: streak + weekly goal from the store (server heatmap when signed in, local history otherwise).
function renderStreakGoalCard() {
  const el = document.getElementById("streakGoalCard");
  if (!el) return;
  el.hidden = false;
  el.innerHTML = streakGoalHtml(profileStore.getProgress(), { editable: true });
  const btn = document.getElementById("editWeeklyGoalBtn");
  if (btn) {
    btn.onclick = async () => {
      const current = profileStore.getProfile().weeklyGoal;
      const input = await _prompt(`كم امتحاناً تريد حله كل أسبوع؟ (${MIN_WEEKLY_GOAL} - ${MAX_WEEKLY_GOAL})`, String(current));
      if (input === null) return;
      const goal = Number(String(input).trim());
      if (!isValidGoal(goal)) {
        showNotification(`اكتب رقماً صحيحاً بين ${MIN_WEEKLY_GOAL} و ${MAX_WEEKLY_GOAL}`, "", "error");
        return;
      }
      await profileStore.update({ weeklyGoal: goal });
      renderStreakGoalCard();
    };
  }
}

// Public /@handle: the same card, read only, from the heatmap the server returned for that profile.
// ── Achievements timeline (public: levels reached + badges earned, newest first) ──
const ACH_PAGE = 8;
async function renderAchievements(handle) {
  const section = document.getElementById("achievementsSection");
  const list = document.getElementById("achievementsList");
  const more = document.getElementById("achievementsMore");
  if (!section || !list) return;
  const h = String(handle || "").replace(/^@/, "");
  const items = h ? await follows.achievements(h) : [];
  if (!items.length) { section.style.display = "none"; list.innerHTML = ""; if (more) more.hidden = true; return; }
  const fmt = (iso) => { try { return new Date(iso).toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" }); } catch (_) { return ""; } };
  const row = (it) => {
    const b = it.kind === "badge" ? badgeById.get(it.ref) : null;
    if (it.kind === "badge" && !b) return "";
    const icon = it.kind === "level" ? "⭐" : b.icon;
    const text = it.kind === "level" ? `وصل إلى المستوى ${escapeHtml(it.ref)}` : `حصل على شارة «${escapeHtml(b.title)}»`;
    const hint = it.kind === "badge" && b.desc ? ` title="${escapeHtml(b.desc)}"` : "";
    const when = it.at ? `<time datetime="${escapeHtml(it.at)}">${escapeHtml(fmt(it.at))}</time>` : `<span class="ach-undated">قبل بدء تسجيل الإنجازات</span>`;
    return `<li class="ach-item"${hint}><span class="ach-icon" aria-hidden="true">${icon}</span><span class="ach-text">${text}</span>${when}</li>`;
  };
  const rows = items.map(row).filter(Boolean);
  if (!rows.length) { section.style.display = "none"; return; }
  let shown = Math.min(ACH_PAGE, rows.length);
  const paint = () => {
    list.innerHTML = rows.slice(0, shown).join("");
    if (more) { more.hidden = shown >= rows.length; more.textContent = `عرض المزيد (${rows.length - shown})`; }
  };
  if (more) more.onclick = () => { shown = Math.min(shown + ACH_PAGE, rows.length); paint(); };
  paint();
  section.style.display = "";
}

// ── Followers / following: the NUMBERS are public, the LISTS are only for the account itself ──
async function renderFollowStats(handle, isOwner) {
  const box = document.getElementById("followStats");
  if (!box) return;
  const h = String(handle || "").replace(/^@/, "");
  if (!h) { box.hidden = true; return; }
  const counts = await follows.counts(h);
  if (!counts) { box.hidden = true; return; }
  const set = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = Number(n || 0).toLocaleString("en-US"); };
  set("followersCount", counts.followers);
  set("followingCount", counts.following);
  box.hidden = false;
  box.classList.toggle("is-owner", !!isOwner);
  // Students cannot be followed: hide the followers number (it would always read 0).
  const showFollowers = canShowFollowers(counts);
  box.dataset.followers = showFollowers ? "1" : "0";
  const followersBtn = box.querySelector('[data-follow-tab="followers"]');
  if (followersBtn) followersBtn.hidden = !showFollowers;
  box.querySelectorAll(".follow-stat").forEach((btn) => {
    btn.disabled = !isOwner;
    btn.title = isOwner ? "اضغط لعرض القائمة (تظهر لك وحدك)" : "قائمة الأسماء خاصة بصاحب الحساب";
    btn.onclick = isOwner ? () => openFollowPeople(btn.dataset.followTab) : null;
  });
}

function openFollowPeople(initialTab) {
  let dlg = document.getElementById("followPeopleDialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "followPeopleDialog";
    dlg.className = "follow-people-dialog";
    dlg.setAttribute("dir", "rtl");
    dlg.innerHTML = `<div class="fp-card"><div class="fp-head"><div class="fp-tabs" role="tablist"><button type="button" role="tab" data-tab="followers">المتابِعون</button><button type="button" role="tab" data-tab="following">يتابع</button></div><button type="button" class="fp-close" aria-label="إغلاق">×</button></div><ul class="fp-list" aria-live="polite"></ul></div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
    dlg.querySelector(".fp-close").onclick = () => dlg.close();
  }
  const list = dlg.querySelector(".fp-list");
  const load = async (tab) => {
    dlg.querySelectorAll(".fp-tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    list.innerHTML = `<li class="fp-empty">جارٍ التحميل…</li>`;
    const r = await follows.people(tab);
    if (!r.ok) { list.innerHTML = `<li class="fp-empty">${escapeHtml(r.error || "تعذّر التحميل")}</li>`; return; }
    const people = r.people || [];
    if (!people.length) { list.innerHTML = `<li class="fp-empty">${tab === "followers" ? "لا يوجد متابِعون بعد" : "لا تتابع أحداً بعد"}</li>`; return; }
    list.innerHTML = people.map((p) => {
      const img = safeImageUrl(p.avatarUrl);
      const av = img ? `<img src="${escapeHtml(img)}" alt="" width="40" height="40" loading="lazy">` : `<span class="fp-initial">${escapeHtml(String(p.displayName || "?").trim().charAt(0).toUpperCase())}</span>`;
      const body = `${av}<span class="fp-name">${escapeHtml(p.displayName || "")}</span>${p.handle ? `<span class="fp-handle" dir="ltr">@${escapeHtml(p.handle)}</span>` : ""}`;
      return p.handle ? `<li><a class="fp-row" href="/@${encodeURIComponent(p.handle)}">${body}</a></li>` : `<li><span class="fp-row">${body}</span></li>`;
    }).join("");
  };
  dlg.querySelectorAll(".fp-tabs button").forEach((b) => { b.onclick = () => load(b.dataset.tab); });
  const followersAllowed = document.getElementById("followStats")?.dataset.followers !== "0";
  const followersTab = dlg.querySelector('.fp-tabs [data-tab="followers"]');
  if (followersTab) followersTab.hidden = !followersAllowed;
  if (!dlg.open) dlg.showModal();
  load(initialTab === "followers" && followersAllowed ? "followers" : "following");
}

function renderVisitorStreak(role) {
  const el = document.getElementById("streakGoalCard");
  if (!el) return;
  if (!role || !role.activityHeatmap) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.innerHTML = streakGoalHtml(progressSummary(role.activityHeatmap, role.weeklyGoal), { editable: false });
}

// Export / import of progress (works signed out and signed in).
function setupBackupCard() {
  const exportBtn = document.getElementById("exportProgressBtn");
  const importBtn = document.getElementById("importProgressBtn");
  const input = document.getElementById("importProgressInput");
  const status = document.getElementById("backupStatus");
  if (!exportBtn || !importBtn || !input) return;
  const say = (msg, bad = false) => {
    if (!status) return;
    status.textContent = msg;
    status.dataset.state = bad ? "error" : "ok";
  };

  exportBtn.onclick = async () => {
    exportBtn.disabled = true;
    try {
      const data = await profileStore.exportProgress();
      downloadJson(data, exportFileName());
      say(`تم تنزيل ${data.attempts.length} نتيجة و${data.bookmarks.length} من المفضلة`);
    } catch (_) {
      say("تعذّر تجهيز الملف، حاول مرة أخرى", true);
    } finally {
      exportBtn.disabled = false;
    }
  };

  importBtn.onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files && input.files[0];
    input.value = "";
    if (!file) return;
    if (file.size > 1.6 * 1024 * 1024) { say("الملف كبير جداً (الحد الأقصى 1.5 ميجابايت)", true); return; }
    const parsed = parseProgressFile(await file.text());
    if (!parsed.ok) { say(parsed.error, true); return; }
    const { stats } = parsed;
    const msg = `سيتم استيراد ${stats.kept} نتيجة (تخطي ${stats.skipped}). النتائج المكررة تُتجاهل، ويطبّق الخادم حدوده على النقاط. متابعة؟`;
    if (!(await _confirm(msg))) return;
    importBtn.disabled = true;
    try {
      const r = await profileStore.importProgress(parsed.data);
      say(`تم: ${r.attempts} نتيجة جديدة، ${r.duplicates} مكررة، ${r.bookmarks} من المفضلة`);
      refreshUI({ skipNetworkFetches: true });
    } catch (_) {
      say("تعذّر الاستيراد، حاول مرة أخرى", true);
    } finally {
      importBtn.disabled = false;
    }
  };
}

// Privacy switch (signed-in students only): a private profile is hidden from /@handle and the leaderboard.
function setupPrivacyToggle(visible, isPrivate) {
  const wrap = document.getElementById("privateToggleWrap");
  const input = document.getElementById("privateToggle");
  if (!wrap || !input) return;
  wrap.style.display = visible ? "" : "none";
  input.checked = !!isPrivate;
  input.onchange = () => profileStore.update({ isPrivate: input.checked });
}

// Saved / syncing / failed chip + the "edited on another device" choice.
function renderSyncStatus(prof) {
  const chip = document.getElementById("profileSyncStatus");
  const text = document.getElementById("profileSyncText");
  const retry = document.getElementById("profileSyncRetry");
  const overlay = document.getElementById("profileConflictOverlay");
  if (!chip || !text) return;
  const { status, message, retryable, pendingAttempts, needsSignIn, storageFull } = prof.sync || { status: "saved" };
  const show = (prof.signedIn && (status !== "saved" || pendingAttempts > 0)) || storageFull;
  chip.hidden = !show;
  chip.dataset.state = storageFull && status === "saved" ? "failed" : status;
  const signInBtn = document.getElementById("profileSyncSignIn");
  if (signInBtn) {
    signInBtn.hidden = !needsSignIn;
    signInBtn.onclick = () => openSignInDialog();
  }
  if (storageFull && status === "saved" && !(pendingAttempts > 0)) text.textContent = "مساحة التخزين على هذا الجهاز ممتلئة، قد لا تُحفظ بعض البيانات محلياً";
  else if (status === "syncing") text.textContent = "جارٍ الحفظ...";
  else if (status === "failed") text.textContent = message || "لم يتم الحفظ";
  else if (status === "conflict") text.textContent = message || "تم تعديل الملف من جهاز آخر";
  else if (pendingAttempts > 0) text.textContent = `${pendingAttempts} نتيجة بانتظار الحفظ على الخادم`;
  else text.textContent = "";
  if (retry) retry.hidden = !(status === "failed" && retryable);
  if (overlay) overlay.style.display = status === "conflict" && prof.conflict ? "flex" : "none";
}

function wireSyncControls() {
  const retry = document.getElementById("profileSyncRetry");
  if (retry) retry.onclick = () => { profileStore.retry(); profileStore.flush({ force: true }); };
  const mine = document.getElementById("conflictKeepMine");
  const theirs = document.getElementById("conflictUseTheirs");
  if (mine) mine.onclick = () => profileStore.resolveConflict("mine");
  if (theirs) theirs.onclick = () => { profileStore.resolveConflict("theirs"); refreshUI({ skipNetworkFetches: true }); };
}

function renderBioDisplay(bio) {
  const displayEl = document.getElementById("profileBioDisplay");
  if (!displayEl) return;
  if (bio) {
    displayEl.textContent = bio;
    displayEl.classList.remove("profile-bio-empty");
  } else {
    displayEl.textContent = "أضف وصفاً عن نفسك...";
    displayEl.classList.add("profile-bio-empty");
  }
}

// ============================================================
// SOCIAL LINKS — render brand icons, owner connect modal
// ============================================================

const SOCIAL_ICONS = {
  linkedin: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.32 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.79M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z"/></svg>`,
  github: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.73.5.98 5.24.98 11.52c0 5.02 3.26 9.28 7.78 10.78.57.1.78-.25.78-.55 0-.27-.01-1.16-.02-2.11-3.17.69-3.84-1.34-3.84-1.34-.52-1.32-1.27-1.67-1.27-1.67-1.04-.71.08-.7.08-.7 1.15.08 1.75 1.18 1.75 1.18 1.02 1.75 2.67 1.24 3.32.95.1-.74.4-1.24.72-1.53-2.53-.29-5.19-1.27-5.19-5.63 0-1.24.44-2.26 1.17-3.06-.12-.29-.51-1.45.11-3.02 0 0 .96-.31 3.14 1.17a10.9 10.9 0 0 1 5.72 0c2.18-1.48 3.14-1.17 3.14-1.17.62 1.57.23 2.73.11 3.02.73.8 1.17 1.82 1.17 3.06 0 4.37-2.67 5.34-5.21 5.62.41.35.77 1.05.77 2.12 0 1.53-.01 2.76-.01 3.14 0 .3.2.66.79.55A11.03 11.03 0 0 0 23.02 11.5C23.02 5.24 18.27.5 12 .5z"/></svg>`,
  telegram: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.820 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.782-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>`,
  whatsapp: `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>`,
};

const SOCIAL_LABELS = {
  linkedin: "LinkedIn",
  github: "GitHub",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
};

// Normalize a raw user input into a full URL for a given platform.
// Returns empty string if the input is blank.
function normalizeSocialUrl(platform, raw) {
  const val = (raw || "").trim();
  if (!val) return "";
  if (platform === "linkedin") {
    // Accept: full URL or username
    const m = val.match(/linkedin\.com\/in\/([^/?#\s]+)/i);
    if (m) return `https://linkedin.com/in/${m[1]}`;
    // Plain username
    return `https://linkedin.com/in/${val.replace(/^\/+/, "")}`;
  }
  if (platform === "github") {
    const m = val.match(/github\.com\/([^/?#\s]+)/i);
    if (m) return `https://github.com/${m[1]}`;
    return `https://github.com/${val.replace(/^\/+/, "")}`;
  }
  if (platform === "telegram") {
    const m = val.match(/t\.me\/([^/?#\s]+)/i);
    if (m) return `https://t.me/${m[1]}`;
    // Strip @ prefix
    return `https://t.me/${val.replace(/^@+/, "")}`;
  }
  if (platform === "whatsapp") {
    const m = val.match(/wa\.me\/([0-9]+)/i);
    if (m) return `https://wa.me/${m[1]}`;
    // Strip non-digits for plain phone
    const digits = val.replace(/\D/g, "");
    if (digits) return `https://wa.me/${digits}`;
    return "";
  }
  return val;
}

// Extract display text from a full URL (for pre-filling the input fields).
function socialUrlToInput(platform, url) {
  if (!url) return "";
  if (platform === "linkedin") {
    const m = url.match(/linkedin\.com\/in\/([^/?#\s]+)/i);
    return m ? m[1] : url;
  }
  if (platform === "github") {
    const m = url.match(/github\.com\/([^/?#\s]+)/i);
    return m ? m[1] : url;
  }
  if (platform === "telegram") {
    const m = url.match(/t\.me\/([^/?#\s]+)/i);
    return m ? `@${m[1]}` : url;
  }
  if (platform === "whatsapp") {
    const m = url.match(/wa\.me\/([0-9]+)/i);
    return m ? m[1] : url;
  }
  return url;
}

// Render social link icon anchors into #profileSocialLinks.
function renderSocialLinkIcons(links) {
  const container = document.getElementById("profileSocialLinks");
  if (!container) return;
  container.innerHTML = "";
  const platforms = ["linkedin", "github", "telegram", "whatsapp"];
  platforms.forEach((p) => {
    const url = links[p];
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.className = `social-link-icon is-${p}`;
    a.setAttribute("aria-label", SOCIAL_LABELS[p]);
    a.setAttribute("title", SOCIAL_LABELS[p]);
    a.setAttribute("role", "listitem");
    a.innerHTML = SOCIAL_ICONS[p];
    container.appendChild(a);
  });
}

// Show/hide the social wrap + connect button based on context.
// isAdmin = true  → owner dashboard (can connect)
// isAdmin = false → visitor (read-only)
let currentSocialLinks = {};
function setupSocialLinks(isAdmin, links) {
  currentSocialLinks = links || {};
  const wrap = document.getElementById("profileSocialWrap");
  const connectBtn = document.getElementById("connectSocialBtn");
  if (!wrap) return;

  renderSocialLinkIcons(currentSocialLinks);

  const hasLinks = Object.values(currentSocialLinks).some(Boolean);
  // Show the wrap if owner (always, so they can add links) or if visitor with links
  if (isAdmin || hasLinks) {
    wrap.style.display = "flex";
  } else {
    wrap.style.display = "none";
  }
  if (connectBtn) {
    connectBtn.style.display = isAdmin ? "" : "none";
    // Update button text to reflect whether links are already set
    const btnText = document.getElementById("connectSocialBtnText");
    if (btnText) {
      btnText.textContent = hasLinks ? "تعديل وسائل التواصل" : "ربط وسائل التواصل";
    }
    connectBtn.onclick = openSocialLinksModal;
  }
}

function openSocialLinksModal() {
  const overlay = document.getElementById("socialLinksOverlay");
  if (!overlay) return;
  // Pre-fill inputs with current values (decoded to display format)
  ["linkedin", "github", "telegram", "whatsapp"].forEach((p) => {
    const input = document.getElementById(`socialInput${p.charAt(0).toUpperCase() + p.slice(1)}`);
    if (input) input.value = socialUrlToInput(p, currentSocialLinks[p] || "");
  });
  const statusEl = document.getElementById("socialSaveStatus");
  if (statusEl) statusEl.textContent = "";
  overlay.style.display = "";
  // Focus first input
  const first = document.getElementById("socialInputLinkedin");
  if (first) setTimeout(() => first.focus(), 50);
}

function closeSocialLinksModal() {
  const overlay = document.getElementById("socialLinksOverlay");
  if (overlay) overlay.style.display = "none";
}

async function saveSocialLinks() {
  const saveBtn = document.getElementById("saveSocialLinksBtn");
  const statusEl = document.getElementById("socialSaveStatus");
  if (saveBtn) saveBtn.disabled = true;
  if (statusEl) statusEl.textContent = "جارٍ الحفظ...";

  const platforms = ["linkedin", "github", "telegram", "whatsapp"];
  const newLinks = {};
  platforms.forEach((p) => {
    const input = document.getElementById(`socialInput${p.charAt(0).toUpperCase() + p.slice(1)}`);
    newLinks[p] = normalizeSocialUrl(p, input ? input.value : "");
  });

  try {
    const result = await profileStore.update({ socialLinks: newLinks });
    if (result && result.ok === false && !result.conflict) throw new Error(profileStore.getProfile().sync.message || "save failed");
    currentSocialLinks = newLinks;
    renderSocialLinkIcons(currentSocialLinks);
    const hasLinks = Object.values(currentSocialLinks).some(Boolean);
    const wrap = document.getElementById("profileSocialWrap");
    if (wrap) wrap.style.display = "flex";
    const btnText = document.getElementById("connectSocialBtnText");
    if (btnText) btnText.textContent = hasLinks ? "تعديل وسائل التواصل" : "ربط وسائل التواصل";
    if (statusEl) statusEl.textContent = "✓ تم الحفظ";
    setTimeout(closeSocialLinksModal, 800);
  } catch (e) {
    console.error("Failed to save social links", e);
    if (statusEl) statusEl.textContent = "حدث خطأ، حاول مرة أخرى";
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function wireSocialLinksModal() {
  const closeBtn = document.getElementById("closeSocialLinksBtn");
  const cancelBtn = document.getElementById("cancelSocialLinksBtn");
  const saveBtn = document.getElementById("saveSocialLinksBtn");
  const overlay = document.getElementById("socialLinksOverlay");
  if (closeBtn) closeBtn.onclick = closeSocialLinksModal;
  if (cancelBtn) cancelBtn.onclick = closeSocialLinksModal;
  if (saveBtn) saveBtn.onclick = saveSocialLinks;
  // Close on backdrop click
  if (overlay) {
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeSocialLinksModal();
    });
  }
  // Close on Escape
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay && overlay.style.display !== "none") {
      closeSocialLinksModal();
    }
  });
}

async function setupVisitorView(handle) {
  // Setup UI for visitor view
  document.querySelectorAll(".content-section").forEach((el) => {
    // renderUploadedContent() below manages this section's own display
    // (shows it once uploads resolve, hides it on fetch failure) — if
    // the blanket hide here ran after that resolves, it would clobber it.
    if (el.id === "uploadedQuizzesSection") return;
    el.style.display = "none";
  });
  const masteryCard = document.querySelector(".category-mastery-card");
  if (masteryCard) masteryCard.style.display = "none";

  // .profile-rail on a visited /@handle profile carries nothing a visitor
  // can see: badges, next-badges, and stats are all developer-only, and the
  // local leaderboard hides itself for visitors too (renderLeaderboard's
  // isVisitor check). Rather than leave the rail's 340px column visible
  // but empty, hide the whole rail and collapse the grid to one column.
  const profileRail = document.querySelector(".profile-rail");
  if (profileRail) profileRail.style.display = "none";
  const profileLayout = document.querySelector(".profile-layout");
  if (profileLayout) profileLayout.classList.add("no-rail");

  const heatmapCard = document.querySelector(".heatmap-widget-card");
  if (heatmapCard) heatmapCard.style.display = "";

  document.getElementById("avatarEditBtn").style.display = "none";
  document.getElementById("thumbnailEditBtn").style.display = "none";
  document.getElementById("weeklyRecap").style.display = "none";
  // Bio/handle editing is developer-only — visitor view only ever shows the
  // read-only bio text (populated below once fetchAndRenderAdminStats
  // resolves) and never renders the edit affordances at all.
  const editBioBtn = document.getElementById("editBioBtn");
  if (editBioBtn) editBioBtn.style.display = "none";
  const editHandleBtn = document.getElementById("editHandleBtn");
  if (editHandleBtn) editHandleBtn.style.display = "none";

  const displayNameMeta = document.querySelector(
    'meta[name="admin:display-name"]',
  );
  const publicName =
    displayNameMeta && displayNameMeta.content
      ? displayNameMeta.content
      : handle;
  const headerTitle = document.getElementById("userNameHeader");
  if (headerTitle) {
    headerTitle.textContent = publicName;
    headerTitle.setAttribute("data-text", publicName);
    headerTitle.classList.remove("editable-username");
    headerTitle.removeAttribute("title");
    headerTitle.onclick = null;
  }

  // Avatar: render immediately from the server-injected meta tag (no extra
  // round-trip) if present, so visitor view isn't stuck with the blank
  // public/src="" it starts with. fetchAndRenderAdminStats also returns avatarUrl
  // below as a fallback in case the meta tag is ever missing/stale.
  const avatarMeta = document.querySelector('meta[name="admin:avatar"]');
  renderVisitorAvatar(avatarMeta ? avatarMeta.content : null, handle);

  // Thumbnail (profile banner): same render-immediately-from-meta-tag
  // reasoning as the avatar above. render-profile.js always emits this tag
  // (falling back server-side to the default Featured Thumbnail, 2.jpg,
  // when the admin hasn't set one), so there's no "missing meta -> no
  // thumbnail" state to handle here — just a defensive fallback to the
  // same default in case this HTML was served/cached before the tag existed.
  const thumbnailMeta = document.querySelector('meta[name="admin:thumbnail"]');
  const identityThumbnailEl = document.getElementById("identityThumbnail");
  if (identityThumbnailEl) {
    const thumbnailValue =
      thumbnailMeta && thumbnailMeta.content
        ? thumbnailMeta.content
        : "/assets/profile-featured/thumbnails/2.jpg";
    identityThumbnailEl.style.backgroundImage =
      backgroundImageFor(thumbnailValue);
    identityThumbnailEl.classList.add("has-thumbnail");
  }

  // Fetch the visited user's stats, and — since the endpoint is the only
  // source of truth on this page for who the visited user actually is —
  // read role/isOwner from its response instead of assuming "admin" for
  // every visitor (that previously mislabeled regular users as admins).
  // Uploaded content (quizzes + lessons) — public on /@handle for whichever
  // admin/dev this profile belongs to. Started BEFORE the stats await so the
  // two requests run in parallel and the section shows its shimmer rows from
  // the first frame instead of popping in after the stats resolve. Not
  // awaited: it manages its own section visibility/loading state. Runs
  // unconditionally (no skipNetworkFetches gate, unlike the owner-dashboard
  // call in refreshUI()) since visitor view has no local-only refresh path.
  // render-profile marks student profiles with <meta name="profile:kind">. Students have no
  // uploaded content or admin counters: they read the public student endpoint instead.
  const kindMeta = document.querySelector('meta[name="profile:kind"]');
  const isStudentProfile = !!kindMeta && kindMeta.content.startsWith("student");
  if (kindMeta && kindMeta.content === "student-unavailable") {
    showProfileNotFound();
    return;
  }
  if (!isStudentProfile) renderUploadedContent(handle);

  const visitedRole = isStudentProfile
    ? await fetchStudentPublic(handle)
    : await fetchAndRenderAdminStats(handle, refreshToken, true);
  if (isStudentProfile && (!visitedRole || visitedRole.notFound)) {
    // Hidden, private, deleted or unknown: the same 404 for all of them (no hint which one it is).
    if (visitedRole && visitedRole.notFound) showProfileNotFound();
    return;
  }
  const statsGrid = document.getElementById("adminStatsGrid");
  if (isStudentProfile && statsGrid) statsGrid.style.display = "none";
  renderVisitorStreak(visitedRole);
  setupFollowButton(handle, isStudentProfile);
  renderFollowStats(handle, false);
  renderAchievements(handle);

  // Activity heatmap title: same role-flavored label as the owner's own
  // dashboard (setActivityLabel/activityLabelFor), just fed the visited
  // user's role/isOwner instead of the local getAdminRoleInfo() result.
  setActivityLabel(visitedRole);

  // Override the meta-rendered avatar/thumbnail with the freshly-fetched
  // admin row when available. The meta tags are only an optimization for
  // first-paint; they can be stale if the owner recently updated their
  // avatar/thumbnail, so prefer the live API response when it arrives.
  if (visitedRole && visitedRole.avatarUrl) {
    renderVisitorAvatar(visitedRole.avatarUrl, handle);
  }

  if (identityThumbnailEl) {
    if (visitedRole && visitedRole.thumbnailUrl) {
      identityThumbnailEl.style.backgroundImage = backgroundImageFor(
        visitedRole.thumbnailUrl,
      );
      identityThumbnailEl.classList.add("has-thumbnail");
      identityThumbnailEl.classList.remove("is-default-thumbnail");
    } else if (!thumbnailMeta) {
      // No thumbnail set server-side either — show a distinct generated
      // gradient banner (different visual treatment than the circular
      // avatar) so defaults are clearly distinct. thumbnailGradientForName
      // (not gradientForName) — see renderThumbnail()'s comment for why:
      // the visitor-view default avatar (renderVisitorAvatar, below) is
      // also generated from this same handle, and gradientForName would
      // hand back the same palette entry its background gradient uses.
      try {
        const grad = avatarEngine.thumbnailGradientForName(handle || "?");
        identityThumbnailEl.style.backgroundImage = `linear-gradient(135deg, ${grad[0]}, ${grad[1]})`;
        identityThumbnailEl.classList.add("is-default-thumbnail");
        identityThumbnailEl.classList.remove("has-thumbnail");
      } catch (e) {
        // fall back to the shipped featured thumbnail image
        identityThumbnailEl.style.backgroundImage = `url('/assets/profile-featured/thumbnails/2.jpg')`;
        identityThumbnailEl.classList.add("has-thumbnail");
      }
    }
  }

  // Initialize the level gauge for visitor context too, using the
  // server-mirrored totalPoints so the radial gauge appears on public
  // profiles as well.
  if (visitedRole) {
    const pts =
      typeof visitedRole.totalPoints !== "undefined"
        ? visitedRole.totalPoints
        : 0;
    try {
      const levelInfo = gameEngine.calculateLevel(pts);
      renderLevelGauge(levelInfo);
    } catch (e) {
      console.error("Failed to init visitor level gauge", e);
    }
  }

  if (visitedRole && visitedRole.displayName) {
    const headerTitle = document.getElementById("userNameHeader");
    if (headerTitle) {
      headerTitle.textContent = visitedRole.displayName;
      headerTitle.setAttribute("data-text", visitedRole.displayName);
    }
  }

  // Visitor bio — read-only, and the whole wrap stays hidden (its default
  // state, set in profile.html) when the visited admin never wrote one,
  // rather than showing the owner-dashboard "أضف وصفاً عن نفسك..." empty
  // state prompt to someone who can't act on it.
  const bioWrap = document.getElementById("profileBioWrap");
  const bioDisplay = document.getElementById("profileBioDisplay");
  if (bioWrap && bioDisplay && visitedRole && visitedRole.bio) {
    bioDisplay.textContent = visitedRole.bio;
    bioDisplay.classList.remove("profile-bio-empty");
    bioWrap.style.display = "flex";
  }

  if (visitedRole && (visitedRole.role || visitedRole.isOwner)) {
    applyRoleBadges(visitedRole.role, !!visitedRole.isOwner);
  }

  // Social links — visitor view: read from API response (most up to date)
  // and render as read-only icons (no connect button).
  if (visitedRole) {
    setupSocialLinks(false, visitedRole.socialLinks || {});
  }
  // Top Admins gallery — same call as the owner-dashboard path in
  // refreshUI(); visitor view has no local-only refresh gate, so this
  // just runs unconditionally here.
  renderAdminGallery(refreshToken);
  if (!avatarMeta && visitedRole && visitedRole.avatarUrl) {
    renderVisitorAvatar(visitedRole.avatarUrl, handle);
  }
  if (
    !thumbnailMeta &&
    visitedRole &&
    visitedRole.thumbnailUrl &&
    identityThumbnailEl
  ) {
    identityThumbnailEl.style.backgroundImage = backgroundImageFor(
      visitedRole.thumbnailUrl,
    );
    identityThumbnailEl.classList.add("has-thumbnail");
  }

  // If the server returned an activityHeatmap for this visited profile,
  // render the heatmap by converting the date->count map into a
  // user.history-like array the existing renderer understands.
  const historyArr = [];
  if (visitedRole && visitedRole.activityHeatmap) {
    const map = visitedRole.activityHeatmap;
    Object.keys(map).forEach((date) => {
      const count = Number(map[date]) || 0;
      for (let i = 0; i < count; i++) {
        historyArr.push({ date });
      }
    });
  }
  try {
    renderActivityHeatmap({ history: historyArr });
  } catch (e) {
    console.error("Failed to render visitor heatmap", e);
  }

  // Display Admin Handle for Visitor View
  const adminHandleWrap = document.getElementById("adminHandleDisplayWrap");
  if (adminHandleWrap && handle) {
    document.getElementById("adminHandleDisplay").textContent = "@" + handle;
    adminHandleWrap.style.display = "inline-flex";

    const copyBtn = document.getElementById("inlineCopyLinkBtn");
    if (copyBtn) {
      copyBtn.onclick = () => {
        const url = window.location.origin + "/@" + handle;
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(url).then(() => {
            copyBtn.classList.add("is-copied");
            showNotification("تم نسخ الرابط بنجاح");
            setTimeout(() => {
              copyBtn.classList.remove("is-copied");
            }, 2000);
          });
        } else {
          _prompt("انسخ الرابط التالي:", url);
        }
      };
    }
  }
}

/**
 * Public student profile (GET student-public). Returns the same shape the admin visitor view uses,
 * { notFound: true } for hidden / private / unknown profiles, or null on a network error.
 * `bust` (the owner previewing their own public page) skips every cache, including the CDN copy
 * (s-maxage=60), by changing the URL.
 */
async function fetchStudentPublic(handle, { bust } = {}) {
  const query = `&handle=${encodeURIComponent(handle)}${bust ? `&v=${encodeURIComponent(bust)}` : ""}`;
  const res = await studentRequest("student-public", { query });
  if (res.status === 404) return { notFound: true };
  if (!res.ok || !res.data?.profile) return null;
  const p = res.data.profile;
  const set = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.textContent = typeof v === "number" ? v.toLocaleString() : v;
  };
  set("totalPoints", p.totalPoints);
  set("totalQuizzes", p.totalQuizzes);
  set("totalBadges", p.totalBadges);
  set("currentLevel", p.currentLevel);
  return {
    role: null,
    isOwner: false,
    avatarUrl: safeImageUrl(p.avatarUrl) || null,
    thumbnailUrl: safeImageUrl(p.bannerUrl) || null,
    displayName: p.displayName,
    bio: p.bio || null,
    socialLinks: p.socialLinks || {},
    totalPoints: p.totalPoints,
    totalQuizzes: p.totalQuizzes,
    totalBadges: p.totalBadges,
    currentLevel: p.currentLevel,
    activityHeatmap: p.activityHeatmap || {},
    weeklyGoal: p.weeklyGoal,
  };
}

function showProfileNotFound() {
  document.title = "الملف غير موجود";
  const layout = document.querySelector(".profile-layout");
  if (layout) layout.style.display = "none";
  const grid = document.getElementById("adminStatsGrid");
  if (grid) grid.style.display = "none";
  const identity = document.querySelector(".identity-text");
  if (identity) identity.style.display = "none";
  if (!document.getElementById("profileNotFound")) {
    const box = document.createElement("div");
    box.id = "profileNotFound";
    box.className = "empty-state";
    box.innerHTML = '<h2>404</h2><h3>هذا الملف غير موجود أو غير متاح</h3><p><a href="/">العودة للرئيسية</a></p>';
    (document.querySelector(".container") || document.body).appendChild(box);
  }
  hideProfileSkeleton();
  clearDataLoading();
}

function renderVisitorAvatar(avatarUrl, handle) {
  const img = document.getElementById("avatarImage");
  if (!img) return;

  if (avatarUrl) {
    img.src = avatarUrl;
  } else {
    // Same generated-initial fallback avatarEngine.generateDefaultAvatarSVG
    // produces for the owner's own view, kept local here since visitor view
    // has no gameEngine user object to derive a name from — just the handle.
    const svg = avatarEngine.generateDefaultAvatarSVG(handle);
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
  }
  img.alt = `الصورة الشخصية لـ ${handle}`;
}

// Delete history entry (local list, queue and server, through the store)
async function deleteHistory(index) {
  if (!(await _confirm("هل أنت متأكد من حذف هذا الامتحان؟ "))) return;
  const entry = (gameEngine.getUserData().history || [])[index];
  if (!entry) return;
  await profileStore.deleteAttempt(entry);
  refreshUI({ skipNetworkFetches: true });
}

// Remove bookmark
async function removeBookmark(key) {
  if (!(await _confirm("إزالة من المفضلة؟"))) return;
  const keys = Object.keys(gameEngine.getUserData().bookmarks || {}).filter((k) => k !== key);
  if (profileStore.isSignedIn()) {
    profileStore.update({ bookmarks: keys });
  } else {
    const user = gameEngine.getUserData();
    if (user.bookmarks && user.bookmarks[key]) {
      delete user.bookmarks[key];
      gameEngine.saveUserData(user);
    }
  }
  refreshUI({ skipNetworkFetches: true });
}

// Single delegated listener for dynamically-rendered list-item buttons
// (delete-history / remove-bookmark). Set up once here rather than via
// inline onclick="..." attributes rebuilt into every row's HTML string —
// avoids re-registering per render and avoids interpolating values
// (like bookmark keys) directly into onclick attribute strings.
document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;

  if (target.dataset.action === "delete-history") {
    deleteHistory(Number(target.dataset.index));
  } else if (target.dataset.action === "remove-bookmark") {
    removeBookmark(target.dataset.key);
  }
});

// Delegate badge flip toggles for phones and click/touch interaction
document.addEventListener("click", (event) => {
  const badge = event.target.closest(".dash-badge");
  if (badge) {
    const isRevealed = badge.classList.contains("is-revealed");
    document.querySelectorAll(".dash-badge.is-revealed").forEach((b) => {
      if (b !== badge) b.classList.remove("is-revealed");
    });
    badge.classList.toggle("is-revealed", !isRevealed);
    return;
  }
  // Clicked outside badges: reset all flipped badges
  document.querySelectorAll(".dash-badge.is-revealed").forEach((b) => {
    b.classList.remove("is-revealed");
  });
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    const badge = event.target.closest(".dash-badge");
    if (badge) {
      event.preventDefault();
      badge.classList.toggle("is-revealed");
    }
  }
});

// ============================================================
// SKELETON / FIRST-PAINT HANDSHAKE
// ------------------------------------------------------------
// profile.html marks .container with .is-profile-loading in inline critical
// CSS (so it applies before profile.css has downloaded) and paints
// #profileSkeleton. Everything above the fold on this page — points, level,
// badge count, history, heatmap — comes from localStorage via gameEngine and
// needs no network at all, so the skeleton only has to survive until the
// first synchronous render, not until the API calls finish.
// ============================================================
let skeletonDismissed = false;

function hideProfileSkeleton() {
  if (skeletonDismissed) return;
  skeletonDismissed = true;

  const container = document.querySelector(".container");
  if (container) container.classList.remove("is-profile-loading");

  // Clear the aria-live region rather than leaving "loading…" parked in it,
  // which would otherwise be re-announced by some screen readers on any
  // later DOM mutation inside it.
  const status = document.getElementById("profileLoadingStatus");
  if (status) status.textContent = "";

  // Drop the skeleton nodes from the DOM once the cross-fade has finished
  // rather than leaving ~40 shimmer elements running compositor animations
  // behind a display:none for the life of the page.
  const skeleton = document.getElementById("profileSkeleton");
  if (skeleton) {
    setTimeout(() => skeleton.remove(), 260);
  }

  window.__profileSkeletonHidden = true;
}

// Visitor view (/@handle) only: .is-data-loading is set by profile.html's
// bootstrap script and shimmers the stat numbers + heatmap until the API data
// lands (see profile.css). Separate from the skeleton above on purpose — the
// hero is ready immediately, the data is not.
function clearDataLoading() {
  const container = document.querySelector(".container");
  if (container) container.classList.remove("is-data-loading");
}
setTimeout(clearDataLoading, 8000);

// Failsafe. If a render throws before reaching the normal dismissal below,
// the user would otherwise be stuck staring at a shimmer forever — far worse
// than the blank page this replaced. Deliberately generous: it should never
// be what actually fires.
setTimeout(hideProfileSkeleton, 8000);

// ============================================================
// TOUCH / KEYBOARD AFFORDANCE FOR THE EMPTY-STATE ICON DRAW
// ------------------------------------------------------------
// The stroke-draw was hover-only, so on touch devices it never ran. On
// pointer-coarse devices, run it briefly when an empty state scrolls into
// view instead (see .empty-state.is-drawing in profile.css). Skipped
// entirely under prefers-reduced-motion.
// ============================================================
function initEmptyStateIconDraw() {
  if (typeof window.matchMedia !== "function") return;
  if (document.documentElement.getAttribute("data-motion") === "reduced") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (!window.matchMedia("(hover: none)").matches) return;
  if (typeof IntersectionObserver !== "function") return;

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-drawing");
        // One pass, then stop — an infinite alternate loop on a phone is
        // needless battery drain for a decorative flourish.
        setTimeout(() => entry.target.classList.remove("is-drawing"), 2400);
        observer.unobserve(entry.target);
      });
    },
    { threshold: 0.4 },
  );

  const scan = () => {
    document
      .querySelectorAll(".empty-state:not([data-draw-bound])")
      .forEach((el) => {
        el.setAttribute("data-draw-bound", "1");
        observer.observe(el);
      });
  };

  scan();
  // Empty states are injected asynchronously by the widget renderers, so
  // re-scan as they arrive rather than only at load.
  const mo = new MutationObserver(scan);
  mo.observe(document.body, { childList: true, subtree: true });
}

// ============================================================
// MANIFEST HYDRATION (non-blocking)
// ------------------------------------------------------------
// getManifest() hits three Supabase tables behind a 15s timeout. It used to
// be awaited before ANY rendering, which is what made this page sit blank
// for up to ten seconds. Nothing above the fold depends on it: examList is
// only read to resolve exam titles/categories in category-mastery, flagged
// questions, and history rows. So: paint from localStorage first, fetch the
// manifest in parallel, and re-render only the two widgets that consume it
// when (or if) it lands.
// ============================================================
function hydrateManifest({ isVisitorView = false } = {}) {
  return getManifest()
    .then((manifest) => {
      setExamList(manifest.examList || []);
      window.__examListCache = examList;

      // Visitor view (/@handle) hides every developer-only section — history,
      // bookmarks, flagged questions, category mastery — because they're
      // sourced from the VIEWER's own localStorage, not the visited user's.
      // Re-rendering them here would quietly repopulate those hidden
      // sections with the viewer's private data, so cache the list and stop.
      if (isVisitorView) return manifest;

      // Re-render only the manifest-dependent widgets. Everything else is
      // already on screen and correct; re-running the full refreshUI() here
      // would re-trigger the network fetches and reset scroll positions in
      // the infinite lists.
      const user = gameEngine.getUserData();
      renderCategoryMastery(user, examList);
      renderHistory(user);
      return manifest;
    })
    .catch((err) => {
      // Non-fatal by design. Without titles the affected rows fall back to
      // their IDs, which is a far better outcome than a blank page.
      console.error("Failed to load quiz manifest:", err);
      return null;
    });
}

// Defers non-critical work to the first idle slot so it can't compete with
// the first paint. Falls back to a short timeout on Safari, which still
// doesn't ship requestIdleCallback.
function whenIdle(fn, timeout = 1200) {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(fn, { timeout });
  } else {
    setTimeout(fn, 1);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  // Wire social links modal buttons (overlay backdrop is handled by the
  // generic .contact-overlay loop below, so only the close/cancel/save
  // buttons are wired here, plus the Escape key).
  wireSocialLinksModal();

  // The conflict dialog is a choice, not a dismissible overlay.
  document.querySelectorAll(".contact-overlay").forEach((overlay) => {
    if (overlay.id === "profileConflictOverlay") return;
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) overlay.style.display = "none";
    });
  });

  // Guard: Only run profile initialisation if we're on the profile page
  if (!document.getElementById("totalPoints")) {
    hideProfileSkeleton();
    return;
  }

  const adminHandleMeta = document.querySelector('meta[name="admin:handle"]');
  const visitedHandle = adminHandleMeta ? adminHandleMeta.content : null;

  // A signed-in student's dashboard lives at /@handle: /profile redirects there. The cache gives the
  // handle without any network; profileStore.init() below corrects it if it is stale.
  // Admins/developers are redirected the same way (their handle is in the JWT).
  const adminHandle = getToken() ? String(getAdminRoleInfo()?.handle || "") || null : null;
  const cachedHandle = adminHandle || (hasStudentHint() ? peekStudentHandle() : null);
  if (!visitedHandle && cachedHandle) {
    window.location.replace("/@" + cachedHandle);
    return;
  }
  // /@handle of the signed-in student themselves is the OWNER view (their own data from the store,
  // never the CDN-cached public copy), everybody else gets the visitor view.
  const ownsThisPage = !!(visitedHandle && cachedHandle && cachedHandle.toLowerCase() === visitedHandle.toLowerCase());
  const isVisitorView = !!visitedHandle && !ownsThisPage;

  const manifestPromise = hydrateManifest({ isVisitorView });

  if (isVisitorView) {
    const currentToken = ++refreshToken;
    const visitorReady = setupVisitorView(visitedHandle);
    visitorReady.finally(clearDataLoading);
    const leaderboardReady = renderLeaderboard({}, "User", currentToken, visitedHandle);
    hideProfileSkeleton();
    Promise.allSettled([visitorReady, leaderboardReady, manifestPromise]);
  } else {
    // First paint straight from the store's cache / local data; the server confirms right after.
    refreshUI({ skipNetworkFetches: true });
    hideProfileSkeleton();
    clearDataLoading();
    wireSyncControls();

    let lastSignature = "";
    const signatureOf = (p) => JSON.stringify([
      p.mode, p.displayName, p.bio, p.handle, p.avatarUrl, p.bannerUrl, p.isPrivate, p.socialLinks,
      profileStore.getTotals().totalPoints, profileStore.getHistory().length, p.hydrated,
    ]);
    profileStore.subscribe((p) => {
      renderSyncStatus(p);
      const sig = signatureOf(p);
      if (sig !== lastSignature) {
        lastSignature = sig;
        refreshUI({ skipNetworkFetches: true });
      }
    });

    profileStore.init().then((p) => {
      if ((p.mode === "student" || p.mode === "admin") && p.handle && (!visitedHandle || p.handle.toLowerCase() !== visitedHandle.toLowerCase())) {
        window.location.replace("/@" + p.handle);
        return;
      }
      lastSignature = signatureOf(p);
      refreshUI();
      if (p.mode === "local") {
        // Optional, dismissible: nobody is ever forced to sign in.
        mountSignInPrompt(document.querySelector(".profile-main") || document.querySelector(".main-content"), "profile", {
          onSignIn: () => openSignInDialog(),
        });
      }
    });

    whenIdle(() => initAvatarPicker());

    window.addEventListener("avatarUpdated", () => {
      renderAvatar(gameEngine.getUserData(), profileStore.getProfile().displayName || "مستخدم");
    });
    window.addEventListener("thumbnailUpdated", () => {
      renderThumbnail(gameEngine.getUserData());
    });

    // Another tab changed the local name/picture (storage events fire in OTHER tabs only).
    window.addEventListener("storage", (e) => {
      if (["username", "quiz_user_avatar", "quiz_user_thumbnail", "quiz_user_profile"].includes(e.key)) {
        refreshUI({ skipNetworkFetches: true });
      }
    });

    // Unsent attempts leave when the tab is hidden (the store also retries on "online").
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") profileStore.flush();
    });
  }

  initEmptyStateIconDraw();
});

function renderAvatar(user, currentName) {
  const img = document.getElementById("avatarImage");
  if (!img) return;

  // Signed in: the uploaded picture's URL (or an in-memory preview while it uploads).
  // Signed out: whatever this browser stored. Never a base64 value from the server.
  const p = profileStore.getProfile();
  const stored = p.signedIn ? safeImageUrl(p.avatarUrl) || (/^blob:/.test(p.avatarUrl || "") ? p.avatarUrl : "") : p.avatarUrl;
  const name = currentName || p.displayName || "مستخدم";

  if (stored) {
    img.src = stored;
  } else {
    const svg = avatarEngine.generateDefaultAvatarSVG(name);
    img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
  }
  img.alt = `الصورة الشخصية لـ ${name}`;
}

// Wraps a stored avatar/thumbnail value as a CSS background-image, since
// two different shapes of value can end up here: an actual picture (data
// URL or /assets path — needs url(...)) or a raw CSS gradient string from
// the thumbnail preset grid (already valid background-image syntax on its
// own — wrapping it in url(...) would make it an invalid, broken image
// reference). Detected by prefix rather than by mode, since both shapes
// are plain strings by the time they reach here.
function backgroundImageFor(value) {
  return /^linear-gradient\(/.test(value) ? value : `url("${value}")`;
}

// Thumbnail (cover strip) — unlike the avatar, there's no generated
// fallback: no cover set just means .identity-cover stays empty
// (see .has-thumbnail in profile.css, which only applies the scrim/
// background once a picture actually exists).
function renderThumbnail(user) {
  const el = document.getElementById("identityThumbnail");
  if (!el) return;

  const p = profileStore.getProfile();
  const stored = p.signedIn ? safeImageUrl(p.bannerUrl) || (/^blob:/.test(p.bannerUrl || "") ? p.bannerUrl : "") : p.bannerUrl;
  if (stored) {
    el.style.backgroundImage = backgroundImageFor(stored);
    el.classList.add("has-thumbnail");
  } else {
    // No user-set thumbnail: render a distinct gradient banner instead
    // of leaving the banner blank so avatar vs banner defaults are
    // visually distinct. Uses thumbnailGradientForName (not
    // gradientForName) specifically because gradientForName returns the
    // same palette entry the default avatar's own background is drawn
    // from — reusing it here made the banner and the avatar backdrop the
    // same two colors for every user.
    try {
      const name = p.displayName || "?";
      const grad = avatarEngine.thumbnailGradientForName(name);
      el.style.backgroundImage = `linear-gradient(135deg, ${grad[0]}, ${grad[1]})`;
      el.classList.remove("has-thumbnail");
      el.classList.add("is-default-thumbnail");
    } catch (e) {
      el.style.backgroundImage = "";
      el.classList.remove("has-thumbnail");
      el.classList.remove("is-default-thumbnail");
    }
  }
}

function renderStats(user) {
  // One number for the tile, the level gauge and the leaderboard row: the store's total
  // (server total + attempts not yet sent when signed in, history sum when signed out).
  const totals = profileStore.getTotals();
  const computedTotalPoints = totals.totalPoints;
  const levelInfo = gameEngine.calculateLevel(computedTotalPoints);

  // Safely update element helper
  const updateEl = (id, htmlOrText, isHtml = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (isHtml) el.innerHTML = htmlOrText;
    else el.textContent = htmlOrText;
  };
  // Core Stats
  updateEl("totalPoints", computedTotalPoints.toLocaleString() || 0);
  updateEl("totalQuizzes", totals.totalQuizzes);
  updateEl("totalBadges", totals.totalBadges);
  updateEl("currentLevel", levelInfo.level | 0);

  // Level gauge — radial SVG gauge, replaces the old flat bar. Resets
  // visually each level because calculateLevel() already resets
  // pointsInCurrentLevel/progressPercent at each level-up boundary.
  renderLevelGauge(levelInfo);

  // Statistics Sidebar
  const accuracyRateEl = document.getElementById("accuracyRate");
  const perfectScoresEl = document.getElementById("perfectScores");

  if (
    user.history &&
    user.history.length > 0 &&
    accuracyRateEl &&
    perfectScoresEl
  ) {
    const totalCorrect = user.history.reduce(
      (sum, h) => sum + (h.score || 0),
      0,
    );
    const totalQuestions = user.history.reduce(
      (sum, h) => sum + (h.total || 0),
      0,
    );
    const accuracy =
      totalQuestions > 0
        ? Math.round((totalCorrect / totalQuestions) * 100)
        : 0;
    const perfectCount = user.history.filter(
      (h) => h.percentage === 100,
    ).length;

    accuracyRateEl.textContent = `${accuracy}%`;
    perfectScoresEl.textContent = perfectCount;
  }

  if (user.streaks) {
    const currentDaily = user.streaks.currentDaily || 0;
    const longestStreak = user.streaks.longestStreak || 0;
    updateEl(
      "currentStreak",
      ` ${currentDaily === 1 ? "يوم:" : "أيام:"}  ${currentDaily} `,
    );
    updateEl(
      "bestStreak",
      ` ${longestStreak === 1 ? "يوم:" : "أيام:"}  ${longestStreak} `,
    );
  }

  // This-week recap strip
  renderWeeklyRecap(user);
}

function renderWeeklyRecap(user) {
  const el = document.getElementById("weeklyRecap");
  if (!el) return;

  el.setAttribute("aria-live", "polite");

  // Compare against local-midnight boundaries rather than the exact
  // current timestamp: a date-only string like "2026-07-15" parses as
  // UTC midnight, which for timezones behind UTC can fall just outside
  // an exact `now`/`weekAgo` window even though it's still "this week"
  // for the user. Using midnight-anchored boundaries avoids that edge
  // case dropping entries near the week cutoff.
  const now = new Date();
  const todayEnd = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  );
  const weekAgoStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 7,
    0,
    0,
    0,
    0,
  );

  const recent = (user.history || []).filter((h) => {
    const d = new Date(h.date);
    return !Number.isNaN(d.getTime()) && d >= weekAgoStart && d <= todayEnd;
  });

  if (recent.length === 0) {
    el.textContent = "لم تقم بأي امتحان هذا الأسبوع، ابدأ الآن!";
    return;
  }

  const avgPct = Math.round(
    recent.reduce((sum, h) => sum + (h.percentage || 0), 0) / recent.length,
  );
  const points = recent.reduce((sum, h) => sum + (h.pointsEarned || 0), 0);

  el.textContent = `هذا الأسبوع: ${recent.length} ${recent.length === 1 ? "امتحان" : "امتحانات"} • متوسط ${avgPct}% • +${points.toLocaleString()} نقطة`;
}

function historyItemHtml(attempt, index) {
  const exam = examById.get(attempt.examId);
  const title = escapeHtml(exam ? exam.title : attempt.title || "امتحان محذوف");
  const date = escapeHtml(new Date(attempt.date).toLocaleDateString());
  const percentage =
    attempt.percentage || Math.round((attempt.score / attempt.total) * 100);

  return `
      <div class="history-item">
        <div class="history-info">
          <h4>${title}</h4>
          <small>${date} • ${escapeHtml(attempt.mode || "امتحان")}${attempt.pending ? " • بانتظار الحفظ" : ""}</small>
        </div>
        <div class="history-actions">
          <div class="history-score ${percentage >= 60 ? "pass" : "fail"
    }">${percentage}%</div>
          ${exam ? `<a href="/quiz/${encodeURIComponent(attempt.examId)}" class="nav-btn primary" style="padding:8px 14px;font-size:0.8rem;text-decoration:none;">اذهب إلى الامتحان</a>` : ""}
          <button class="delete-btn" data-action="delete-history" data-index="${index}" aria-label="حذف هذا الامتحان من السجل"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-trash-icon lucide-trash" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
        </div>
      </div>`;
}

function renderHistory(user) {
  const container = document.getElementById("historyList");
  if (!container) return;

  if (historyList) historyList.destroy();

  historyList = new InfiniteList({
    containerEl: container,
    items: user.history || [],
    renderItem: historyItemHtml,
    emptyHtml: `<div class="empty-state"><div class="empty-state-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path class="icon-line" pathLength="1" d="M3 3v18h18"/><path class="icon-line" pathLength="1" d="M7 15l4-4 3 3 5-6"/></svg></div><h3>لا يوجد سجل امتحانات بعد</h3></div>`,
    mode: "button",
  });
  historyList.mount();
}

function bookmarkItemHtml(key) {
  const [examId, qIdx] = key.split("_");
  const exam = examById.get(examId);
  const safeKey = escapeHtml(key);
  const qNum = (parseInt(qIdx, 10) || 0) + 1;
  return `
          <div class="history-item">
            <div class="history-info">
              <h4>${escapeHtml(exam ? exam.title : examId)}</h4>
              <small>السؤال رقم ${qNum}</small>
            </div>
            <div class="history-actions">
              <a href="/quiz/${encodeURIComponent(examId)}?startAt=${encodeURIComponent(qIdx)}" class="nav-btn primary" style="padding:8px 14px;font-size:0.8rem;text-decoration:none;">اذهب إلى السؤال</a>
              <button class="unstar-btn" data-action="remove-bookmark" data-key="${safeKey}" aria-label="إزالة هذا السؤال من المفضلة"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-star-off-icon lucide-star-off" aria-hidden="true"><path d="m10.344 4.688 1.181-2.393a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.237 3.152"/><path d="m17.945 17.945.43 2.505a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a8 8 0 0 0 .4-.099"/><path d="m2 2 20 20"/></svg></button>
            </div>
          </div>`;
}

function renderBookmarks(user) {
  // Ensure we don't duplicate the section if refreshUI is called
  let bookmarkSection = document.getElementById("bookmarks-section");
  if (!bookmarkSection) {
    bookmarkSection = document.createElement("div");
    bookmarkSection.id = "bookmarks-section";
    bookmarkSection.innerHTML = `
      <h2 style="margin-top:40px;">⭐ الأسئلة المفضلة</h2>
      <div id="bookmarksListContainer" class="history-list"></div>`;
    document.querySelector(".main-content").appendChild(bookmarkSection);
  }

  const container = document.getElementById("bookmarksListContainer");
  if (!container) return;

  const keys = Object.keys(user.bookmarks || {});

  if (bookmarksList) bookmarksList.destroy();

  bookmarksList = new InfiniteList({
    containerEl: container,
    items: keys,
    renderItem: bookmarkItemHtml,
    emptyHtml: `<p>لم تقم بتفضيل أية أسئلة</p>`,
    mode: "button",
  });
  bookmarksList.mount();
}

function renderBadges(user) {
  const container = document.getElementById("badgeContainer");
  if (!container) return;

  container.innerHTML =
    (user.badges || [])
      .map((id) => {
        const b = badgeById.get(id);
        if (!b) return "";
        const descLen = (b.desc || "").length;
        const sizeClass =
          descLen > 28 ? "desc-long" : descLen > 18 ? "desc-medium" : "desc-short";
        return `<div class="dash-badge" tabindex="0" role="button" title="${escapeHtml(b.desc)}" aria-label="${escapeHtml(b.title)}: ${escapeHtml(b.desc)}">
          <div class="badge-icon" aria-hidden="true">${escapeHtml(b.icon)}</div>
          <div class="badge-title">${escapeHtml(b.title)}</div>
          <div class="badge-desc-overlay ${sizeClass}" aria-hidden="true">${escapeHtml(b.desc)}</div>
        </div>`;
      })
      .join("") || "اكسب الشارات بإكمال الامتحانات!";
}

// The leaderboard card: top 10 signed-in students + my rank, or a "sign in to join" call to action.
// Hidden on a visited /@handle profile (the viewer has no position on someone else's page).
async function renderLeaderboard(user, currentName, myToken = refreshToken, visitedHandle = null) {
  const card = document.getElementById("leaderboardCard");
  const el = document.getElementById("leaderboardList");
  if (!el) return;
  const isVisitor = !!visitedHandle;
  if (card) card.hidden = isVisitor;
  if (isVisitor) return;

  const prof = profileStore.getProfile();
  const session = prof.mode === "student" ? await getStudentSession() : null;
  if (myToken !== refreshToken) return;
  await renderStudentLeaderboard(el, {
    token: session?.accessToken || null,
    myHandle: prof.signedIn ? prof.handle : null,
    isAdmin: prof.mode === "admin",
    myPoints: profileStore.getTotals().totalPoints, // the same number as the points tile
    signedIn: prof.signedIn,
    onSignIn: () => openSignInDialog(),
  });
}

