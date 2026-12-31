// public/src/features/settings/settings.js - Settings page: education type, faculty, year, term, quiz style, default mode

import { getManifest } from "../../shared/quizManifest.js";
import { userProfile } from "../../shared/userProfile.js";
import {
  getAvailableFaculties,
  getAvailableYears,
  getAvailableTerms,
  filterTrackCourses,
  filterFeaturedCourses,
  isUniversityTrack,
} from "../../shared/filterUtils.js";

import { showNotification } from "../../components/notifications/notifications.js";
import { initDevicesCard } from "./devices.js";
import { initResultVideoSettings } from "./result-video-settings.js";
import { isBulbOffForever, setBulbEnabled } from "../../shared/quiz-bulb-prefs.js";
import { getAdminRoleInfo } from "../../shared/adminAuth.js";

const AUTOSAVE_DELAY = 800;

let categoryTree = null;
let autoSaveTimeout = null;
let isSaving = false;

function escapeHtml(unsafe) {
  if (unsafe === null || unsafe === undefined) return "";
  return String(unsafe)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function getEducationType() {
  return document.getElementById("settingsEducationType")?.value || "University";
}

function getTrackFilters(overrides = {}) {
  const education_type = getEducationType();
  const faculty = document.getElementById("settingsFaculty")?.value;
  const year = document.getElementById("settingsYear")?.value;
  const term = document.getElementById("settingsTerm")?.value;

  const filters = {
    education_type,
    ...overrides,
  };

  if (isUniversityTrack(education_type) && faculty) {
    filters.faculty = faculty;
  }
  if (year) filters.year = year;
  if (term) filters.term = term;

  return filters;
}

function formatCourseDetails(course) {
  if (course.education_type === "Featured") return "";
  if (isUniversityTrack(course.education_type)) {
    return `${escapeHtml(course.faculty)} | ${course.year} | ${course.term}`;
  }
  return `${course.year} | ${course.term}`;
}

function toggleFacultyVisibility() {
  const row = document.getElementById("settingsFacultyRow");
  if (!row) return;
  row.style.display = isUniversityTrack(getEducationType()) ? "" : "none";
}

function setOptionCardsSelection(name, value) {
  document.querySelectorAll(`input[name="${name}"]`).forEach((radio) => {
    const wrap = radio.closest(".option-card");
    if (wrap) {
      if (radio.value === value) {
        wrap.classList.add("selected");
        radio.checked = true;
      } else {
        wrap.classList.remove("selected");
        radio.checked = false;
      }
    }
  });
}

function bindOptionCards(name) {
  document.querySelectorAll(`input[name="${name}"]`).forEach((radio) => {
    radio.addEventListener("change", () => {
      document
        .querySelectorAll(`.option-cards input[name="${name}"]`)
        .forEach((r) => {
          r.closest(".option-card")?.classList.remove("selected");
        });
      radio.closest(".option-card")?.classList.add("selected");
    });
  });
}

function setupCascade() {
  const educationTypeSelect = document.getElementById("settingsEducationType");
  const facultySelect = document.getElementById("settingsFaculty");
  const yearSelect = document.getElementById("settingsYear");
  const termSelect = document.getElementById("settingsTerm");

  if (!educationTypeSelect || !facultySelect || !yearSelect || !termSelect || !categoryTree) {
    return;
  }

  educationTypeSelect.addEventListener("change", () => {
    if (!isUniversityTrack(getEducationType())) {
      facultySelect.value = "All";
    }
    populateAcademic(
      getEducationType(),
      facultySelect.value,
      "All",
      "All",
    );
    toggleFacultyVisibility();
    renderCourseManagerList();
    renderFeaturedCourseManagerList();
  });

  facultySelect.addEventListener("change", () => {
    const education_type = getEducationType();
    const faculty = facultySelect.value;
    const years = isUniversityTrack(education_type)
      ? faculty === "All"
        ? getAvailableYears(categoryTree, { education_type, faculty: "All" })
        : getAvailableYears(categoryTree, { education_type, faculty })
      : getAvailableYears(categoryTree, { education_type });

    yearSelect.innerHTML =
      '<option value="All">All Years</option>' +
      years
        .map(
          (y) =>
            `<option value="${escapeHtml(y)}">العام ${escapeHtml(y)}</option>`,
        )
        .join("");
    yearSelect.value = "All";

    const terms = getAvailableTerms(categoryTree, {
      education_type,
      faculty: isUniversityTrack(education_type) ? faculty : undefined,
      year: "All",
    });
    termSelect.innerHTML =
      '<option value="All">All Terms</option>' +
      terms
        .map(
          (t) =>
            `<option value="${escapeHtml(t)}">الترم ${escapeHtml(t)}</option>`,
        )
        .join("");
    termSelect.value = "All";
  });

  yearSelect.addEventListener("change", () => {
    const education_type = getEducationType();
    const faculty = facultySelect.value;
    const year = yearSelect.value;
    const terms = getAvailableTerms(categoryTree, {
      education_type,
      faculty: isUniversityTrack(education_type) ? faculty : undefined,
      year,
    });
    const current = termSelect.value;
    termSelect.innerHTML =
      '<option value="All">All Terms</option>' +
      terms
        .map(
          (t) =>
            `<option value="${escapeHtml(t)}">الترم ${escapeHtml(t)}</option>`,
        )
        .join("");
    if (terms.includes(current)) termSelect.value = current;
    else termSelect.value = "All";
  });
}

function populateAcademic(education_type, faculty, year, term) {
  const educationTypeSelect = document.getElementById("settingsEducationType");
  const facultySelect = document.getElementById("settingsFaculty");
  const yearSelect = document.getElementById("settingsYear");
  const termSelect = document.getElementById("settingsTerm");
  if (!educationTypeSelect || !facultySelect || !yearSelect || !termSelect) {
    return;
  }

  educationTypeSelect.value = education_type || "University";

  if (isUniversityTrack(education_type)) {
    const faculties = getAvailableFaculties(categoryTree, "University");
    facultySelect.innerHTML =
      '<option value="All">All Faculties</option>' +
      faculties
        .map(
          (f) =>
            `<option value="${escapeHtml(f)}" ${f === faculty ? "selected" : ""}>${escapeHtml(f)}</option>`,
        )
        .join("");
  } else {
    facultySelect.innerHTML = '<option value="All">All Faculties</option>';
    facultySelect.value = "All";
  }

  const years = getAvailableYears(categoryTree, {
    education_type,
    faculty: isUniversityTrack(education_type) ? faculty : undefined,
  });
  yearSelect.innerHTML =
    '<option value="All">All Years</option>' +
    years
      .map(
        (y) =>
          `<option value="${escapeHtml(y)}" ${String(y) === String(year) ? "selected" : ""}>العام ${escapeHtml(y)}</option>`,
      )
      .join("");

  const terms = getAvailableTerms(categoryTree, {
    education_type,
    faculty: isUniversityTrack(education_type) ? faculty : undefined,
    year,
  });
  termSelect.innerHTML =
    '<option value="All">All Terms</option>' +
    terms
      .map(
        (t) =>
          `<option value="${escapeHtml(t)}" ${String(t) === String(term) ? "selected" : ""}>الترم ${escapeHtml(t)}</option>`,
      )
      .join("");

  toggleFacultyVisibility();
}

function scheduleAutoSave() {
  clearTimeout(autoSaveTimeout);
  autoSaveTimeout = setTimeout(async () => {
    await saveSettingsAuto();
  }, AUTOSAVE_DELAY);
}

function unsubscribeTrackCourses(profile) {
  const oldMatchingCourses = filterTrackCourses(categoryTree, {
    education_type: profile.education_type || "University",
    faculty: profile.faculty,
    year: profile.year,
    term: profile.term,
  });
  const subscribedIds = userProfile.getSubscribedCourseIds();
  oldMatchingCourses.forEach((course) => {
    if (subscribedIds.includes(course.id)) {
      userProfile.unsubscribeFromCourse(course.id);
    }
  });
}

async function saveSettingsAuto() {
  if (isSaving) return;
  isSaving = true;

  try {
    const education_type = getEducationType();
    const faculty = document.getElementById("settingsFaculty")?.value;
    const year = document.getElementById("settingsYear")?.value;
    const term = document.getElementById("settingsTerm")?.value;

    const oldProfile = userProfile.getProfile();
    userProfile.updateAcademicInfo({
      education_type,
      faculty: isUniversityTrack(education_type) ? faculty : "All",
      year,
      term,
    });

    const academicInfoChanged =
      oldProfile.education_type !== education_type ||
      oldProfile.faculty !== (isUniversityTrack(education_type) ? faculty : "All") ||
      oldProfile.year !== year ||
      oldProfile.term !== term;

    if (academicInfoChanged) {
      const hadSpecificTrack =
        oldProfile.year !== "All" &&
        oldProfile.term !== "All" &&
        (isUniversityTrack(oldProfile.education_type || "University")
          ? oldProfile.faculty && oldProfile.faculty !== "All"
          : true);

      if (hadSpecificTrack) {
        unsubscribeTrackCourses(oldProfile);
      }

      userProfile.initializeDefaultSubscriptions(categoryTree);
      renderCourseManagerList();
      renderFeaturedCourseManagerList();
    }

    showNotification("تم الحفظ", "", "success");
  } catch (error) {
    console.error("Auto-save failed:", error);
    showNotification("فشل الحفظ التلقائي", "", "error");
  } finally {
    isSaving = false;
  }
}

function setupAutoSave() {
  [
    "settingsEducationType",
    "settingsFaculty",
    "settingsYear",
    "settingsTerm",
  ].forEach((id) => {
    const select = document.getElementById(id);
    if (select) {
      select.addEventListener("change", () => {
        scheduleAutoSave();
        renderCourseManagerList();
        renderFeaturedCourseManagerList();
      });
    }
  });

  document.querySelectorAll('input[name="quizStyle"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      userProfile.setQuizStyle(radio.value);
      showNotification("تم تحديث نمط العرض", "", "success");
    });
  });

  document.querySelectorAll('input[name="defaultMode"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      userProfile.setDefaultQuizMode(radio.value);
      showNotification("تم تحديث الوضع الافتراضي", "", "success");
    });
  });
}

function updateAllCoursesNotice() {
  const notice = document.getElementById("allCoursesNotice");
  if (!notice) return;

  // Same condition as the home page's fallback banner (root-view.js): the
  // user has zero course subscriptions, so the home page shows every course
  // as a fallback instead of a personalized list — whether they set an
  // academic stage and just never picked specific courses, or skipped
  // onboarding entirely. Both cases land on the same "all courses" screen,
  // so both get the same explanation.
  const hasNoSubscriptions = userProfile.getSubscribedCourseIds().length === 0;

  if (hasNoSubscriptions) {
    notice.textContent =
      "أنت غير مشترك في أي مادة محددة حالياً، لذا ستظهر لك جميع المواد في الصفحة الرئيسية.";
    notice.style.display = "";
  } else {
    notice.textContent = "";
    notice.style.display = "none";
  }
}

function renderCourseManagerList() {
  const listContainer = document.getElementById("courseManagerList");
  if (!listContainer) return;

  updateAllCoursesNotice();

  const displayFilters = getTrackFilters();
  delete displayFilters.year;
  delete displayFilters.term;

  const allCourses = filterTrackCourses(categoryTree, displayFilters);
  const subscribedIds = userProfile.getSubscribedCourseIds();
  const searchInput = document.getElementById("courseManagerSearch");
  const searchTerm = (searchInput?.value || "").trim().toLocaleLowerCase();
  const visibleCourses = searchTerm
    ? allCourses.filter((course) => `${course.name || ""} ${formatCourseDetails(course)}`.toLocaleLowerCase().includes(searchTerm))
    : allCourses;

  if (visibleCourses.length === 0) {
    listContainer.innerHTML =
      `<p class="course-list-empty">${searchTerm ? "لا توجد مواد تطابق بحثك" : "لا توجد مواد تطابق خيارات العرض الحالية"}</p>`;
    return;
  }

  listContainer.innerHTML = visibleCourses
    .map((course) => {
      const isSubscribed = subscribedIds.includes(course.id);
      const details = formatCourseDetails(course);
      return `
      <div class="course-item">
        <div class="course-info">
          <h4>${escapeHtml(course.name)}</h4>
          ${details ? `<p class="course-details">${details}</p>` : ""}
        </div>
        <label class="toggle-container">
            <input type="checkbox" onchange="toggleCourseSubscription('${escapeHtml(course.id)}')" ${isSubscribed ? "checked" : ""}>
            <span class="toggle-switch"></span>
        </label>
      </div>
    `;
    })
    .join("");
}

document.getElementById("courseManagerSearch")?.addEventListener("input", renderCourseManagerList);

function renderFeaturedCourseManagerList() {
  const listContainer = document.getElementById("featuredCourseManagerList");
  if (!listContainer) return;

  const featuredCourses = filterFeaturedCourses(categoryTree);
  const subscribedIds = userProfile.getSubscribedCourseIds();

  if (featuredCourses.length === 0) {
    listContainer.innerHTML =
      '<p style="grid-column: 1/-1; text-align:center; padding:20px; color:var(--color-text-secondary);">لا توجد مواد مميزة متاحة حالياً</p>';
    return;
  }

  listContainer.innerHTML = featuredCourses
    .map((course) => {
      const isSubscribed = subscribedIds.includes(course.id);
      return `
      <div class="course-item">
        <div class="course-info">
          <h4>${escapeHtml(course.name)}</h4>
        </div>
        <label class="toggle-container">
            <input type="checkbox" onchange="toggleCourseSubscription('${escapeHtml(course.id)}')" ${isSubscribed ? "checked" : ""}>
            <span class="toggle-switch"></span>
        </label>
      </div>
    `;
    })
    .join("");
}

window.toggleCourseSubscription = function (courseId) {
  try {
    userProfile.toggleSubscription(courseId);
    updateAllCoursesNotice();
  } catch (error) {
    console.error("Error toggling subscription:", error);
  }
};

function setupSectionTabs() {
  const nav = document.getElementById("settingsNav");
  if (!nav) return;
  const buttons = [...nav.querySelectorAll("[data-section]")];
  const sections = [...document.querySelectorAll(".settings-section")];

  const activate = (id, { updateHash = false } = {}) => {
    const targetBtn = buttons.find((b) => b.dataset.section === id && !b.hidden);
    const chosen = targetBtn ? id : "academic";
    for (const btn of buttons) {
      const on = btn.dataset.section === chosen;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-selected", String(on));
    }
    for (const sec of sections) {
      const on = sec.id === `section-${chosen}`;
      sec.classList.toggle("is-active", on);
      sec.hidden = !on;
    }
    if (updateHash && history.replaceState) {
      history.replaceState(null, "", chosen === "academic" ? location.pathname : `#${chosen}`);
    }
  };

  for (const btn of buttons) {
    btn.addEventListener("click", () => activate(btn.dataset.section, { updateHash: true }));
  }

  const securityTab = document.getElementById("tab-security");
  const isAdmin = !!getAdminRoleInfo();
  if (securityTab) securityTab.hidden = !isAdmin;

  const fromHash = () => {
    const raw = location.hash.replace(/^#/, "");
    if (raw === "devices" && isAdmin) return "security";
    return buttons.some((b) => b.dataset.section === raw && !b.hidden) ? raw : "academic";
  };

  activate(fromHash());
  window.addEventListener("hashchange", () => activate(fromHash()));
}

async function init() {
  try {
    const manifest = await getManifest();
    categoryTree = manifest.categoryTree || {};
  } catch (err) {
    console.error("Failed to load manifest:", err);
    categoryTree = {};
  }

  const profile = userProfile.getProfile();
  const education_type = profile.education_type || "University";

  populateAcademic(
    education_type,
    profile.faculty || "All",
    profile.year || "All",
    profile.term || "All",
  );
  setupCascade();

  renderCourseManagerList();
  renderFeaturedCourseManagerList();

  setOptionCardsSelection("quizStyle", profile.quizStyle || "pagination");
  setOptionCardsSelection("defaultMode", profile.defaultQuizMode || "practice");
  bindOptionCards("quizStyle");
  bindOptionCards("defaultMode");

  setupAutoSave();

  const bulbToggle = document.getElementById("quizBulbToggle");
  if (bulbToggle) {
    bulbToggle.checked = !isBulbOffForever();
    bulbToggle.addEventListener("change", () => {
      setBulbEnabled(bulbToggle.checked);
      showNotification(bulbToggle.checked ? "تم إظهار اللمبة" : "تم إخفاء اللمبة", "", "success");
    });
  }

  // Reveal the real form and drop the skeleton only now that every field
  // above has actually been populated with the user's real saved values —
  // this is the whole point of the skeleton: no in-between frame where a
  // default/placeholder value is visible before snapping to the real one.
  const skeleton = document.getElementById("settingsSkeleton");
  const content = document.getElementById("settingsForm");
  if (skeleton) skeleton.remove();
  if (content) content.classList.remove("is-loading");
  initDevicesCard(document.getElementById("devicesSlot") || content);
  initResultVideoSettings(document.getElementById("resultVideoSlot") || content);
  setupSectionTabs();
}

init();
