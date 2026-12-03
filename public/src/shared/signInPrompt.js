// =============================================================================
// public/src/shared/signInPrompt.js
// The two OPTIONAL "sign in to save your progress" prompts (result page, profile page).
// Dismissible, never blocking, and remembered for a week after "not now".
// =============================================================================

const DISMISS_PREFIX = "bq_signin_prompt_dismissed:";
const SNOOZE_MS = 7 * 24 * 3600 * 1000;

export function isPromptDismissed(kind, storage = globalThis.localStorage, now = Date.now()) {
  try {
    const at = Number(storage.getItem(DISMISS_PREFIX + kind) || 0);
    return at > 0 && now - at < SNOOZE_MS;
  } catch (_) {
    return false;
  }
}

export function dismissPrompt(kind, storage = globalThis.localStorage, now = Date.now()) {
  try { storage.setItem(DISMISS_PREFIX + kind, String(now)); } catch (_) { /* ignore */ }
}

const TEXT = {
  result: { title: "احفظ تقدمك", body: "سجّل الدخول لتحفظ نقاطك وشاراتك وتظهر في المتصدرين، وتجدها على أي جهاز." },
  profile: { title: "احفظ ملفك الشخصي", body: "سجّل الدخول لتحصل على رابط ملفك العام وتحفظ تقدمك على كل أجهزتك. التسجيل اختياري." },
};

/**
 * Inserts the prompt as the first child of `host`. Returns the element or null (already dismissed).
 * @param {HTMLElement} host
 * @param {"result"|"profile"} kind
 * @param {{ onSignIn: () => void }} handlers
 */
export function mountSignInPrompt(host, kind, { onSignIn }) {
  if (!host || isPromptDismissed(kind)) return null;
  const t = TEXT[kind];
  const box = document.createElement("div");
  box.className = "signin-prompt";
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", t.title);
  box.innerHTML = `
    <div class="signin-prompt-text"><strong></strong><span></span></div>
    <div class="signin-prompt-actions">
      <button type="button" class="nav-btn primary" data-act="in">تسجيل الدخول</button>
      <button type="button" class="nav-btn" data-act="later">ليس الآن</button>
    </div>`;
  box.querySelector("strong").textContent = t.title;
  box.querySelector("span").textContent = t.body;
  box.querySelector('[data-act="in"]').addEventListener("click", () => onSignIn());
  box.querySelector('[data-act="later"]').addEventListener("click", () => {
    dismissPrompt(kind);
    box.remove();
  });
  host.insertBefore(box, host.firstChild);
  return box;
}
