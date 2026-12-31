// ============================================================================
// public/src/features/home/root-view.js
// ROOT VIEW — the home screen: "محتواي" card + subscribed courses
// (or all courses, if none subscribed).
// ============================================================================

import { LIBRARY_KEY } from "../../shared/library-key.js";
import { userProfile } from "../../shared/userProfile.js";
import { getSubscribedCourses } from "../../shared/filterUtils.js";
import { getFromStorage } from "../../shared/storage-helpers.js";
import { createReviewCard } from "./review-card.js";
import "./card-context-menu.js";
import { container, title } from "./dom-refs.js";
import {
  getNavigationStack,
  getSelectedUserContent,
  isRestoring,
  getSearchManager,
  getCategoryTree,
  setCategoryTree,
} from "./app-state.js";
import { updateBreadcrumb } from "./breadcrumb.js";
import { renderTitleBreadcrumb } from "./title-breadcrumb.js";
import { updateBulkActionBar, renderUserContentView } from "./user-content-view.js";
import { setFolderState, deleteAllUserContent } from "./user-content-folders.js";
import {
  getUserContentBreakdown,
  userContentToFolderCounts,
  formatUserContentBreakdown,
  refreshUserContentCard,
  exportUserContentAsJson,
  getUserContentStorageWarning,
} from "./course-count.js";

import { renderCategory, getCategoriesLazy, getCategoryContentsStats } from "./category-view.js";
import { createCourseCell, createComb, setCapMessage, courseHref } from "./course-cell.js";
import { openItemDropdownMenu } from "./item-dropdown-menu.js";
import { createExamInfoSubmenu, createActionGroupSubmenu } from "./item-dropdown-menu.js";
import { showCourseInfoModal } from "./course-actions.js";
import { buildCourseInfoRows } from "./course-info-fields.js";
import { buildContainerInfoRows } from "./info-details.js";
import { copyCategoryTreeToUserContent, withCopyButtonLoadingState } from "./copy-to-my-content.js";
import {
  canManageItem,
  renameSharedItem,
  deleteSharedItem,
} from "./admin-item-actions.js";
import { createContainerSortSubmenuAction } from "./category-sort-menu.js";
import {
  MORE_DOTS_ICON_SVG,
  MORE_DOTS_HORIZONTAL_ICON_SVG,
  SPARKLE_ICON_SVG,
  COPY_ICON_SVG,
  DUPLICATE_ICON_SVG,
  SHARE_ICON_SVG,
  DOWNLOAD_ICON_SVG,
  TRASH_ICON_SVG,
  RENAME_ICON_SVG,
  TRASH_BIN_ICON_SVG,
} from "./icons.js";
import { openLocalTrashPanel } from "./user-content-trash-panel.js";
import { getTrashItemCount } from "./user-content-trash.js";
import {
  openAIAgentWithAttachment,
  buildPlatformCourseAttachment,
  buildUserRootAttachmentForAskAi,
} from "../../components/ai-agent/ai-agent-attach-launcher.js";
import { HOME_PAGE_SYSTEM_PROMPT } from "../../components/ai-agent/ai-agent-default-prompts.js";
import { showNotification } from "../../components/notifications/notifications.js";
import { _confirm } from "../../components/notifications/notifications.js";
import { toSlug } from "./slug-utils.js";

export function attachCourseActionsMenu(card, course, categoryTree, { showUnsubscribe = true } = {}) {
  const moreBtn = document.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "exam-more-btn exam-more-btn--lg hx-more";
  moreBtn.innerHTML = MORE_DOTS_HORIZONTAL_ICON_SVG;
  moreBtn.setAttribute("aria-label", `خيارات ${course.name}`);
  moreBtn.onclick = (event) => {
    event.stopPropagation();
    openItemDropdownMenu(moreBtn, (menu, closeMenu, reposition) => {
      // Courses are always top-level (single-segment path), so this is
      // always just /course/{courseSlug} — matches renderCategory()'s
      // pathname scheme and render-course.js's slug-based canonical URL.
      const folderUrl = `${window.location.origin}/course/${encodeURIComponent(toSlug(course.name))}`;

      const copyLink = document.createElement("button");
      copyLink.type = "button";
      copyLink.className = "exam-action-btn";
      copyLink.innerHTML = `${COPY_ICON_SVG}<span>نسخ الرابط</span>`;
      copyLink.onclick = async (e) => {
        e.stopPropagation();
        await navigator.clipboard.writeText(folderUrl);
        closeMenu();
        showNotification("تم النسخ", "تم نسخ رابط المادة.", "success");
      };
      menu.appendChild(copyLink);

      const shareLink = document.createElement("button");
      shareLink.type = "button";
      shareLink.className = "exam-action-btn";
      shareLink.innerHTML = `${SHARE_ICON_SVG}<span>مشاركة الرابط</span>`;
      shareLink.onclick = async (e) => {
        e.stopPropagation();
        closeMenu();
        if (navigator.share) {
          await navigator.share({ title: course.name, url: folderUrl }).catch(() => { });
        } else {
          await navigator.clipboard.writeText(folderUrl);
          showNotification("تم النسخ", "تم نسخ رابط المادة.", "success");
        }
      };
      menu.appendChild(shareLink);

      const copyMine = document.createElement("button");
      copyMine.type = "button";
      copyMine.className = "exam-action-btn";
      copyMine.innerHTML = `${DUPLICATE_ICON_SVG}<span>نسخ إلى محتواي</span>`;
      copyMine.onclick = async (e) => {
        e.stopPropagation();
        await withCopyButtonLoadingState(copyMine, () =>
          copyCategoryTreeToUserContent(course, categoryTree, "course"),
        );
        refreshUserContentCard();
        closeMenu();
      };
      menu.appendChild(copyMine);

      const askAi = document.createElement("button");
      askAi.type = "button";
      askAi.className = "exam-action-btn";
      askAi.innerHTML = `${SPARKLE_ICON_SVG}<span>اسأل الباشـمبصمج</span>`;
      askAi.onclick = () => {
        closeMenu();
        openAIAgentWithAttachment(buildPlatformCourseAttachment(course, categoryTree), {
          defaultSystemPrompt: HOME_PAGE_SYSTEM_PROMPT,
        });
      };
      menu.appendChild(askAi);

      menu.appendChild(createExamInfoSubmenu(
        buildContainerInfoRows(categoryTree, course),
        () => showCourseInfoModal(course),
        closeMenu,
        reposition,
        "معلومات المادة",
      ));

      // ── Admin manage group — تغيير العنوان / حذف (→ trash) ─────────────────
      // Courses only: rename + soft-delete (move is intentionally absent —
      // courses are top-level by construction; edit is quizzes-only). Gated
      // on the canManageItem() 3-tier check (owner → creator match → scope
      // match); `course` is the category-tree course node that
      // quizManifest.js threads with the DB course id / created_by / etc.
      // Collapsed into a single "إدارة" submenu-trigger row, same as the
      // quiz/folder dropdowns.
      if (canManageItem(course)) {
        const divider = document.createElement("div");
        divider.className = "exam-action-divider";
        menu.appendChild(divider);

        const adminSubmenu = createActionGroupSubmenu(
          [
            {
              label: "تغيير العنوان",
              icon: RENAME_ICON_SVG,
              onClick: () => renameSharedItem(course),
            },
            createContainerSortSubmenuAction(course, closeMenu, reposition),
            {
              label: "حذف المادة",
              icon: TRASH_ICON_SVG,
              danger: true,
              onClick: () => deleteSharedItem(course),
            },
          ],
          closeMenu,
          reposition,
        );
        menu.appendChild(adminSubmenu);
      }

      // Only offered when the course is a real subscription (see the
      // "all courses" fallback branch in renderRootCategories(), where the
      // user isn't subscribed to anything yet — unsubscribing there would
      // be a no-op button that looks like it works but does nothing).
      if (showUnsubscribe) {
        const unsubscribe = document.createElement("button");
        unsubscribe.type = "button";
        unsubscribe.className = "exam-action-btn exam-action-btn--danger";
        unsubscribe.innerHTML = `${TRASH_ICON_SVG}<span>إلغاء الاشتراك</span>`;
        unsubscribe.onclick = async (e) => {
          e.stopPropagation();
          if (!(await _confirm("هل أنت متأكد من إلغاء الاشتراك في هذه المادة؟"))) return;
          userProfile.setSubscribedCourses(
            userProfile.getSubscribedCourseIds().filter((id) => id !== course.id),
          );
          closeMenu();
          renderRootCategories();
        };
        menu.appendChild(unsubscribe);
      }
    });
  };
  card.appendChild(moreBtn);
}

// Renders the "manifest failed to load" error state (replaces the skeleton /
// content) with an in-app retry button. Shown from renderRootCategories() when
// the quiz manifest never loaded — Supabase outage, request timeout, or any
// network blip. Without this, a hung Supabase request would leave the skeleton
// spinning forever, and a fast rejection would mislead users into thinking the
// catalog is legitimately empty.
function renderManifestLoadError() {
  if (!container) return;

  container.innerHTML = `
    <div class="error-state" role="alert">
      <p>تعذّر تحميل المحتوى. الخادم لا يستجيب حالياً — حاول مرة أخرى بعد قليل.</p>
      <button type="button" id="retryManifestBtn">إعادة المحاولة</button>
      <button type="button" onclick="location.reload()">تحديث الصفحة</button>
    </div>
  `;
  container.setAttribute("aria-busy", "false");

  const retryBtn = container.querySelector("#retryManifestBtn");
  if (retryBtn) {
    retryBtn.addEventListener("click", () => {
      // Dynamic import avoids the navigation.js <-> root-view.js circular
      // import (navigation.js imports renderRootCategories from this module).
      import("./navigation.js")
        .then((m) => m.retryLoadManifest())
        .catch((err) => {
          console.error("Failed to retry manifest load:", err);
          location.reload(); // last-resort fallback
        });
    });
  }
}

export async function renderRootCategories() {
  try {
    const navigationStack = getNavigationStack();
    navigationStack.length = 0; // clear in place — same effect as reassigning []
    updateBreadcrumb();

    // Leaving the "محتواي" view entirely — selection mode and the
    // floating bulk action bar belong to that view only. The bar lives on
    // document.body (not inside `container`), so it wouldn't otherwise get
    // cleaned up just because the view underneath it changed.
    getSelectedUserContent().clear();
    updateBulkActionBar(false);

    // ── Course URLs are now real pathnames (/course/:name), not hashes on
    // "/" — so, unlike before, we can no longer just re-stamp
    // window.location.pathname as-is when returning to root: if we got here
    // from a /course/:name URL, that pathname needs to be cleared back to
    // "/" explicitly (search/query string, if any, is preserved).
    const rootPath = `/${window.location.search}`;
    if (isRestoring()) {
      history.replaceState({ view: "root" }, "", rootPath);
      if (typeof window.syncActiveNavState === "function") window.syncActiveNavState();
    } else {
      history.pushState({ view: "root" }, "", rootPath);
      if (typeof window.syncActiveNavState === "function") window.syncActiveNavState();
    }

    // Update search context when returning to root
    const searchManager = getSearchManager();
    if (searchManager) {
      searchManager.updateContextVisibility();
    }

    if (!title || !container) return;

    const subscribedIds = userProfile.getSubscribedCourseIds();
    let categoryTree = getCategoryTree();

    // If categoryTree isn't populated yet (e.g. user loaded /my-content directly
    // and clicked back before manifest finished fetching in background), try awaiting getManifest()
    if (!categoryTree) {
      try {
        const { getManifest } = await import("../../shared/quizManifest.js");
        const manifest = await getManifest();
        if (manifest?.categoryTree) {
          setCategoryTree(manifest.categoryTree);
          categoryTree = manifest.categoryTree;
        }
      } catch (err) {
        console.warn("[renderRootCategories] On-demand manifest fetch failed:", err);
      }
    }

    if (!categoryTree) {
      renderManifestLoadError();
      return;
    }

    const subscribedCourses = getSubscribedCourses(categoryTree, subscribedIds);
    const profile = userProfile.getProfile();

    // Title: use the smart breadcrumb component (single item = just the label,
    // no path links shown — we're at the root).
    const rootLabel = subscribedCourses.length > 0 ? "المواد خاصتي" : "جميع المواد";
    renderTitleBreadcrumb(title, [{ label: rootLabel }]);
    const tooltipText = subscribedCourses.length > 0
      ? `${profile.faculty} faculty · Year ${profile.year} · Term ${profile.term}`
      : "All Faculties · All Years · Both Terms";
    title.title = tooltipText;

    container.innerHTML = "";
    container.className = "hive-root";
    container.setAttribute("aria-busy", "false");

    // Honeycomb scaffold: .cap is always shown — the unsubscribed notice when
    // there are no subscriptions, otherwise the academic stage + settings link.
    const { comb, cap, cells } = createComb();
    if (subscribedCourses.length === 0) {
      setCapMessage(cap, {
        icon: "ℹ️",
        title: "أنت غير مشترك في أي مادة محددة حالياً",
        text: "نعرض لك جميع المواد",
        linkHref: "/settings",
        linkLabel: "الذهاب للإعدادات",
        tone: "warn",
      });
    } else {
      const labels = [
        profile.faculty && profile.faculty !== "All" ? profile.faculty : null,
        profile.year && profile.year !== "All" ? `السنة ${profile.year}` : null,
        profile.term && profile.term !== "All" ? `الترم ${profile.term}` : null,
      ].filter(Boolean);
      setCapMessage(cap, {
        icon: "🎓",
        title: labels.length ? labels.join(" · ") : "موادي",
        text: `${subscribedCourses.length} مادة مشترك بها`,
        linkHref: "/settings",
        linkLabel: "تغيير موادي",
        tone: "ok",
      });
    }
    const reviewCard = createReviewCard();
    if (reviewCard) {
      const capIn = cap.querySelector(".cap-in");
      capIn.insertBefore(reviewCard, capIn.querySelector(".pill"));
    }
    container.appendChild(comb);

    const fragment = document.createDocumentFragment();

    // 1. Add the locally stored user-content card.
    try {
      const userContent = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
      const breakdown = getUserContentBreakdown(userContent);
      const quizzesCard = createCourseCell({
        name: "محتواي",
        contents: userContentToFolderCounts(breakdown),
        icon: "✏️",
        href: "/my-content",
        onActivate: () => {
          // Always reset to the root of user-content, regardless of where the
          // user last navigated inside the folder tree.
          setFolderState([], null);
          renderUserContentView();
        },
      });
      // Tagged so refreshUserContentCard() can find this specific card by
      // attribute instead of assuming DOM order.
      quizzesCard.setAttribute("data-user-content-card", "true");
      const cardSubtext = quizzesCard.querySelector(".face s");
      if (cardSubtext) {
        cardSubtext.title = formatUserContentBreakdown(breakdown, {
          includeCourses: true,
          includeFolders: true,
        });
      }

      const rootMenuBtn = document.createElement("button");
      rootMenuBtn.type = "button";
      rootMenuBtn.className = "exam-more-btn exam-more-btn--lg hx-more";
      rootMenuBtn.innerHTML = MORE_DOTS_HORIZONTAL_ICON_SVG;
      rootMenuBtn.setAttribute("aria-label", "خيارات محتواي");
      rootMenuBtn.onclick = (event) => {
        event.stopPropagation();
        openItemDropdownMenu(rootMenuBtn, (menu, closeMenu) => {
          menu.dataset.unordered = "1"; // root actions menu, not an item menu
          const askAi = document.createElement("button");
          askAi.type = "button";
          askAi.className = "exam-action-btn";
          askAi.innerHTML = `${SPARKLE_ICON_SVG}<span>اسأل الباشـمبصمج</span>`;
          askAi.onclick = (clickEvent) => {
            clickEvent.stopPropagation();
            closeMenu();
            openAIAgentWithAttachment(buildUserRootAttachmentForAskAi(), {
              defaultSystemPrompt: HOME_PAGE_SYSTEM_PROMPT,
            });
          };
          menu.appendChild(askAi);

          // Contents breakdown — same idea as the course/folder submenus
          // (education/college-style key/value rows), but with no "كل
          // المعلومات" button: there's no separate "full info" modal for
          // this card, since its contents are strictly local and already
          // fully described right here.
          const freshBreakdown = getUserContentBreakdown(
            JSON.parse(getFromStorage(LIBRARY_KEY, "[]")),
          );
          const breakdownRows = [
            { label: "الامتحانات", val: String(freshBreakdown.quizCount) },
            { label: "الدروس", val: String(freshBreakdown.lessonCount) },
            { label: "الدفاتر", val: String(freshBreakdown.notebookCount) },
            { label: "المواد", val: String(freshBreakdown.courseCount) },
            { label: "المجلدات", val: String(freshBreakdown.folderCount) },
          ].filter((row) => row.val !== "0");
          const breakdownWrap = document.createElement("div");
          breakdownWrap.className = "exam-action-btn root-quizzes-breakdown";
          breakdownWrap.innerHTML = breakdownRows.length
            ? breakdownRows
              .map(
                ({ label, val }) =>
                  `<div class="tooltip-row"><span>${label}:</span><span>${val}</span></div>`,
              )
              .join("")
            : `<p class="quiz-info-empty">لا يوجد محتوى بعد</p>`;
          menu.appendChild(breakdownWrap);

          // Storage-size soft warning (Part D of the restriction/rules
          // plan) — only shown once the raw "basmagi_library" value is large
          // enough to be a real risk; silent otherwise so this doesn't
          // clutter the menu for the overwhelming majority of users.
          const storageWarning = getUserContentStorageWarning();
          if (storageWarning.warn) {
            const warningEl = document.createElement("p");
            warningEl.className = "quiz-info-empty root-quizzes-storage-warning";
            warningEl.textContent = storageWarning.message;
            menu.appendChild(warningEl);
          }

          // Export-as-JSON (Part D): a low-key, no-devtools-required way to
          // get the raw "basmagi_library" data out, both for debugging (what
          // this session previously needed a manual console `copy(...)` for)
          // and as a manual backup before a destructive action like the
          // Hidden entirely once "محتواي" is already empty (freshBreakdown
          // computed above) — nothing to export, mirroring the "حذف الكل"
          // visibility rule right below it.
          if (freshBreakdown.total > 0) {
            const exportBtn = document.createElement("button");
            exportBtn.type = "button";
            exportBtn.className = "exam-action-btn";
            exportBtn.innerHTML = `${DOWNLOAD_ICON_SVG}<span>تصدير بيانات محتواي</span>`;
            exportBtn.onclick = (clickEvent) => {
              clickEvent.stopPropagation();
              closeMenu();
              exportUserContentAsJson();
            };
            menu.appendChild(exportBtn);
          }

          // "سلة المهملات" — local trash panel (see user-content-trash.js
          // and plan §4/§8 Step 8). Shown whenever there's at least one
          // trashed item, regardless of whether "محتواي" itself
          // currently has any live content — a fully-emptied collection can
          // still have recoverable items sitting in the trash.
          const trashCount = getTrashItemCount();
          if (trashCount > 0) {
            const trashBtn = document.createElement("button");
            trashBtn.type = "button";
            trashBtn.className = "exam-action-btn";
            trashBtn.innerHTML = `${TRASH_BIN_ICON_SVG}<span>سلة المهملات (${trashCount})</span>`;
            trashBtn.onclick = (clickEvent) => {
              clickEvent.stopPropagation();
              closeMenu();
              openLocalTrashPanel();
            };
            menu.appendChild(trashBtn);
          }

          // "حذف الكل" (Part C, item 1) — a fully destructive, collection-
          // wide wipe, kept separate from every other action here with its
          // own double-verification flow (button confirm + type-to-confirm,
          // see deleteAllUserContent's doc comment) rather than the single
          // default _confirm wording used for single-item deletes elsewhere.
          // Hidden entirely once "محتواي" is already empty (freshBreakdown
          // computed above) — nothing left to wipe.
          if (freshBreakdown.total > 0) {
            const deleteAllBtn = document.createElement("button");
            deleteAllBtn.type = "button";
            deleteAllBtn.className = "exam-action-btn exam-action-btn--danger";
            deleteAllBtn.innerHTML = `${TRASH_ICON_SVG}<span>حذف الكل</span>`;
            deleteAllBtn.onclick = async (clickEvent) => {
              clickEvent.stopPropagation();
              closeMenu();
              await deleteAllUserContent();
            };
            menu.appendChild(deleteAllBtn);
          }
        });
      };
      quizzesCard.appendChild(rootMenuBtn);

      fragment.appendChild(quizzesCard);
    } catch (e) {
      console.error("Error creating User Quizzes card", e);
    }

    // Show subscribed courses if any
    if (subscribedCourses.length > 0) {
      subscribedCourses.forEach((course) => {
        const card = createCourseCell({
          name: course.name,
          contents: getCategoryContentsStats(course),
          href: courseHref(course),
          courseData: course,
          onActivate: () => renderCategory(categoryTree[course.key]),
        });

        // DEDUPLICATION: this used to be ~85 lines of copy-pasted
        // tooltip-building code (identical to the "all courses" branch
        // below except for the unsubscribe button) — now a single shared,
        // escaped builder.
        attachCourseActionsMenu(card, course, categoryTree, { showUnsubscribe: true });

        fragment.appendChild(card);
      });
    } else {
      // Show all courses if no subscriptions
      const rootCategories = getCategoriesLazy();
      rootCategories.forEach((category) => {
        const card = createCourseCell({
          name: category.name,
          contents: getCategoryContentsStats(category),
          href: courseHref(category),
          courseData: category,
          onActivate: () => renderCategory(category),
        });

        // DEDUPLICATION: same shared builder as the subscribed-courses
        // branch above. The unsubscribe action is hidden here — the user
        // isn't actually subscribed to anything, so there's nothing valid
        // for it to remove (see the "all courses" banner above the grid).
        attachCourseActionsMenu(card, category, categoryTree, { showUnsubscribe: false });

        fragment.appendChild(card);
      });
    }

    cells.appendChild(fragment);

    // Show empty state if no courses at all
    if (subscribedCourses.length === 0 && getCategoriesLazy().length === 0) {
      container.insertAdjacentHTML("beforeend", `
        <div class="empty-state" role="status">
          <div class="empty-state-icon" aria-hidden="true">📚</div>
          <h3>لا توجد مواد متاحة حالياً</h3>
          <p>تابعنا قريباً لمزيد من المحتوى!</p>
        </div>
      `);
    }
  } catch (error) {
    console.error("Error rendering root categories:", error);
    if (container) {
      container.innerHTML = `
        <div class="error-state" role="alert">
          <p>حدث خطأ أثناء تحميل المحتوى. يرجى تحديث الصفحة.</p>
          <button onclick="location.reload()" type="button">تحديث</button>
        </div>
      `;
    }
  }
}