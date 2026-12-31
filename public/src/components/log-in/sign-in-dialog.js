// =============================================================================
// public/src/components/log-in/sign-in-dialog.js
//
// Self-contained sign-in dialog (students and admins).
//
// KEY DESIGN DECISIONS:
//   • All DOM queries are scoped to #adminSignInDialog to avoid collisions
//     with existing main-page elements.
//   • After a successful sign-in the dialog closes and the page reloads so
//     every admin-dependent UI element (upload buttons, sign-out button) is
//     re-rendered cleanly — mirrors the reload used on logout.
//   • Non-admin rejections (HTTP 403 from /api/auth) explicitly destroy the
//     Supabase session BEFORE showing the error, preventing the reload loop
//     where syncAdminSessionWithSupabase() finds the live session and re-tries.
//   • OAuth popup flow includes zombie-window cleanup and a hard timeout.
//   • `prompt: 'select_account'` is passed to OAuth so Google/GitHub always
//     show the account picker — this prevents a non-admin's live session from
//     silently re-authenticating on the next sign-in attempt.
// =============================================================================

import { signInWithSupabase, getAdminRoleInfo } from "../../shared/adminAuth.js";
import { prepareToAddAccount, restoreActiveAccountSession } from "../../shared/accountSwitcher.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { beginStudentSession } from "../../shared/studentAuth.js";

// ── Module state ──────────────────────────────────────────────────────────────

let _supabaseClient = null;
let _dialog = null;
let _initialized = false;

// SSO popup tracking
let _ssoPopup = null;
let _ssoPopupPollInterval = null;
let _ssoMessageHandler = null;
let _ssoTimeoutId = null; // Bug 2 fix: hard timeout tracker
let _ssoStorageHandler = null; // localhost-only fallback — see _handleSSO()

// Resend OTP cooldown tracking (Bug 3 fix)
let _resendOtpTimeoutId = null;

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Opens the admin sign-in dialog.
 * Safe to call multiple times — lazily initialises Supabase on first call.
 */
export async function openSignInDialog() {
  _dialog = document.getElementById("adminSignInDialog");
  if (!_dialog) {
    console.error("[sign-in-dialog] #adminSignInDialog not found in the DOM.");
    return;
  }

  // Adding an account while one is signed in: save that account's newest tokens
  // first, because signing in as the new one replaces the shared Supabase session.
  if (getAdminRoleInfo()) {
    try {
      await prepareToAddAccount();
    } catch (err) {
      console.warn("Could not save the current account before adding another:", err);
    }
  }

  // Reset UI to initial state every time dialog opens
  _resetDialog();

  // Show the dialog
  _dialog.showModal();

  // Lazy-init Supabase (only once per page load)
  if (!_initialized) {
    await _initSupabase();
    _initialized = true;
  }
}

// ── Supabase init ─────────────────────────────────────────────────────────────

async function _initSupabase() {
  try {
    // ensureSharedSupabaseClient() is memoized — if index.html's own
    // session-sync (or another component) already created the client this
    // page load, this reuses that exact instance instead of creating a
    // second GoTrueClient against the same "sb-...-auth-token" storage
    // key (that duplication was the source of the "Multiple GoTrueClient
    // instances" console warning and the intermittent Supabase 503s).
    _supabaseClient = await ensureSharedSupabaseClient();
  } catch (err) {
    console.error("[sign-in-dialog] Failed to initialize Supabase:", err);
  }
}

// ── DOM helpers (all scoped inside the dialog) ───────────────────────────────

function _q(id) {
  return _dialog ? _dialog.querySelector(`#${id}`) : null;
}

function _resetDialog() {
  const emailStep = _q("sd-emailStep");
  const otpStep = _q("sd-otpStep");
  const ssoDivider = _q("sd-ssoDivider");
  const ssoButtons = _q("sd-ssoButtonsContainer");
  const emailInput = _q("sd-emailInput");
  const otpInput = _q("sd-otpInput");
  const resendOtpBtn = _q("sd-resendOtpBtn"); // Bug 3 fix

  if (emailStep) emailStep.style.display = "";
  if (otpStep) otpStep.style.display = "none";
  if (ssoDivider) ssoDivider.style.display = "";
  if (ssoButtons) ssoButtons.style.display = "";
  const rejectionStep = _q("sd-rejectionStep");
  const requestStep = _q("sd-requestStep");
  const requestLink = _q("sd-requestDirectLink");
  const docsLink = _q("sd-docsLink");
  const mainTitle = _q("sd-mainTitle");
  const mainSubtitle = _q("sd-mainSubtitle");
  const reqFields = _q("sd-requestFormFields");
  const reqSuccess = _q("sd-requestSuccess");
  if (mainTitle) mainTitle.style.display = "";
  if (mainSubtitle) mainSubtitle.style.display = "";
  if (rejectionStep) rejectionStep.style.display = "none";
  if (requestStep) requestStep.style.display = "none";
  if (reqFields) reqFields.style.display = "";
  if (reqSuccess) reqSuccess.style.display = "none";
  if (requestLink) requestLink.style.display = "";
  if (docsLink) docsLink.style.display = "";
  if (emailInput) emailInput.value = "";
  if (otpInput) otpInput.value = "";
  if (resendOtpBtn) resendOtpBtn.disabled = false; // Bug 3 fix: reset on reopen

  // Bug 3 fix: clear any pending resend cooldown timer so a stale timer
  // from a previous dialog session can't interfere with the new one.
  if (_resendOtpTimeoutId) {
    clearTimeout(_resendOtpTimeoutId);
    _resendOtpTimeoutId = null;
  }

  _clearError();
  _clearSuccess();
  _setLoading("email", false);
  _setLoading("otp", false);

  // Clean up any in-flight SSO state
  _cleanupSSOState();
}

// ── UI state helpers ──────────────────────────────────────────────────────────

function _setLoading(which, on) {
  if (which === "email") {
    const btn = _q("sd-submitBtnEmail");
    const spinner = _q("sd-spinnerEmail");
    const text = _q("sd-btnTextEmail");
    if (btn) btn.disabled = on;
    if (spinner) spinner.style.display = on ? "block" : "none";
    if (text) text.textContent = on ? "جارٍ الإرسال..." : "إرسال رمز التحقق";
  } else if (which === "otp") {
    const btn = _q("sd-submitBtnOtp");
    const spinner = _q("sd-spinnerOtp");
    const text = _q("sd-btnTextOtp");
    if (btn) btn.disabled = on;
    if (spinner) spinner.style.display = on ? "block" : "none";
    if (text) text.textContent = on ? "جارٍ التحقق..." : "تأكيد رمز التحقق";
  }
}

function _showError(msg) {
  const el = _q("sd-errorMsg");
  if (!el) return;
  el.textContent = "⚠️ " + msg;
  el.style.display = "flex";
  // Re-trigger shake
  el.style.animation = "none";
  requestAnimationFrame(() => { el.style.animation = ""; });
}

function _clearError() {
  const el = _q("sd-errorMsg");
  if (el) { el.textContent = ""; el.style.display = "none"; }
}

function _showSuccess(msg) {
  const el = _q("sd-successMsg");
  if (!el) return;
  el.textContent = "✅ " + msg;
  el.style.display = "flex";
}

function _clearSuccess() {
  const el = _q("sd-successMsg");
  if (el) { el.textContent = ""; el.style.display = "none"; }
}

// ── On successful sign-in ─────────────────────────────────────────────────────

function _onSignedIn() {
  if (_dialog) _dialog.close();
  // The first-sign-in welcome message is created on the server (api/auth.js) and shown by the
  // notification center after the reload below, so nothing needs to be remembered here.
  // Reload so all admin-dependent UI (upload buttons, sign-out button) refreshes.
  window.location.reload();
}

// ── Non-admin rejection ───────────────────────────────────────────────────────
//
// When /api/auth returns 403 (user authenticated with Supabase but is not an
// admin), the Supabase session is still alive in localStorage. Without
// explicitly destroying it here, syncAdminSessionWithSupabase() (in index.js)
// would find it on the next page interaction, call signInWithSupabase() again,
// get 403 again, call fullSignOut(), reload, and loop forever.
//
// Fix: destroy the Supabase session immediately on 403 BEFORE showing the error.

async function _handleNonAdminRejection(errorMsg, rejectedEmail) {
  // 1. Sign out of Supabase to remove the session from localStorage. "local" so
  //    nothing happens to this user's sessions on other devices.
  if (_supabaseClient) {
    try {
      await _supabaseClient.auth.signOut({ scope: "local" });
    } catch (_) { }
  }

  // 2. Belt-and-suspenders: clear all Supabase auth keys from localStorage
  try {
    const keysToRemove = Object.keys(localStorage).filter(
      (k) => k.startsWith("sb-") && k.endsWith("-auth-token")
    );
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch (_) { }

  // 2b. When this was an "add another account" attempt, the admin who was
  //     already signed in here must stay signed in: put their session back.
  await restoreActiveAccountSession();

  // 3. Show rejection step with option to request admin membership
  _clearError();
  _clearSuccess();
  _showRejectionStep(rejectedEmail || "");
}

// A valid Supabase user who is not an admin becomes a student (optional account). Only if
// that cannot work (an admin is already signed in here, or the server refuses) do we fall back
// to the old rejection, which also signs the Supabase session out so nothing loops.
async function _continueAsStudent(session, email) {
  let result;
  try {
    result = await beginStudentSession({ ...session, accessToken: session.access_token });
  } catch (_) {
    result = { ok: false, reason: "server" };
  }
  if (result.ok) {
    _onSignedIn();
    return;
  }
  if (result.reason === "admin-active") {
    // Not a rejection: the account is a normal student, but an admin session already lives in this
    // browser, so it cannot become a student session here. Drop the new Supabase session quietly,
    // keep the admin signed in, and say what to do (instead of the misleading "not an admin" screen).
    if (_supabaseClient) { try { await _supabaseClient.auth.signOut({ scope: "local" }); } catch (_) { } }
    try {
      Object.keys(localStorage).filter((k) => k.startsWith("sb-") && k.endsWith("-auth-token")).forEach((k) => localStorage.removeItem(k));
    } catch (_) { }
    await restoreActiveAccountSession();
    _showError("أنت مسجّل الدخول بحساب مشرف على هذا المتصفح. سجّل الخروج منه أولاً، أو افتح نافذة تصفّح خاصة، ثم سجّل الدخول بحساب الطالب.");
    return;
  }
  if (result.reason === "network" || result.reason === "server") {
    _showError("تعذّر إكمال تسجيل الدخول الآن. تحقق من الاتصال وحاول مرة أخرى.");
  }
  await _handleNonAdminRejection("هذا الحساب لا يمكن استخدامه هنا.", email);
}

// ── Email → OTP / Magic Link flow ────────────────────────────────────────────

let _currentEmailForOtp = "";

function _initEmailForm() {
  const emailForm = _q("sd-emailForm");
  if (!emailForm) return;

  emailForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!_supabaseClient) {
      _showError("تعذر الاتصال بخدمة المصادقة.");
      return;
    }

    const emailInput = _q("sd-emailInput");
    const email = emailInput ? emailInput.value.trim() : "";
    if (!email) {
      _showError("الرجاء إدخال البريد الإلكتروني");
      return;
    }

    _setLoading("email", true);
    _clearError();
    _clearSuccess();

    try {
      // redirectTo points to /#my-quizzes so Magic Link clicks land correctly.
      // The OTP code flow still works alongside this for users who prefer it.
      const callbackUrl = window.location.origin + "/#my-quizzes";
      const { error } = await _supabaseClient.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: callbackUrl },
      });
      if (error) throw error;

      _currentEmailForOtp = email;
      _showSuccess("تم إرسال رابط تسجيل الدخول إلى بريدك الإلكتروني. يمكنك أيضاً إدخال رمز التحقق المكون من 6 أرقام.");

      // Switch to OTP step
      const emailStep = _q("sd-emailStep");
      const otpStep = _q("sd-otpStep");
      const ssoDivider = _q("sd-ssoDivider");
      const ssoButtons = _q("sd-ssoButtonsContainer");
      if (emailStep) emailStep.style.display = "none";
      if (otpStep) otpStep.style.display = "";
      if (ssoDivider) ssoDivider.style.display = "none";
      if (ssoButtons) ssoButtons.style.display = "none";
      const otpInput = _q("sd-otpInput");
      if (otpInput) otpInput.focus();
    } catch (err) {
      _showError(err.message || "حدث خطأ أثناء إرسال رمز التحقق.");
    } finally {
      _setLoading("email", false);
    }
  });
}

function _initOtpSubmit() {
  const submitBtnOtp = _q("sd-submitBtnOtp");
  if (!submitBtnOtp) return;

  submitBtnOtp.addEventListener("click", async () => {
    const otpInput = _q("sd-otpInput");
    const otp = otpInput ? otpInput.value.trim() : "";
    if (!otp || otp.length < 6) {
      _showError("الرجاء إدخال رمز تحقق صحيح مكون من 6 أرقام");
      return;
    }

    _setLoading("otp", true);
    _clearError();
    _clearSuccess();

    try {
      const { data, error } = await _supabaseClient.auth.verifyOtp({
        email: _currentEmailForOtp,
        token: otp,
        type: "email",
      });
      if (error) throw error;

      // Try to get an admin JWT from our backend
      const ok = await signInWithSupabase(data.session.access_token, data.session);
      if (!ok) {
        // Not an admin: sign in as a STUDENT instead of rejecting.
        await _continueAsStudent(data.session, _currentEmailForOtp);
        return;
      }
      _onSignedIn();
    } catch (err) {
      _showError("رمز التحقق غير صحيح أو منتهي الصلاحية.");
      if (otpInput) otpInput.select();
    } finally {
      _setLoading("otp", false);
    }
  });
}

function _initResendOtp() {
  const resendOtpBtn = _q("sd-resendOtpBtn");
  if (!resendOtpBtn) return;

  resendOtpBtn.addEventListener("click", async () => {
    if (!_currentEmailForOtp) return;
    _clearError();
    _clearSuccess();
    try {
      resendOtpBtn.disabled = true;
      // redirectTo points to /#my-quizzes to support both OTP and Magic Link.
      const callbackUrl = window.location.origin + "/#my-quizzes";
      const { error } = await _supabaseClient.auth.signInWithOtp({
        email: _currentEmailForOtp,
        options: { emailRedirectTo: callbackUrl },
      });
      if (error) throw error;
      _showSuccess("تمت إعادة إرسال رمز التحقق.");

      // Bug 3 fix: track the timer ID so _resetDialog() can cancel it
      _resendOtpTimeoutId = setTimeout(() => {
        resendOtpBtn.disabled = false;
        _resendOtpTimeoutId = null;
      }, 30000);
    } catch (err) {
      _showError("حدث خطأ أثناء إعادة إرسال الرمز.");
      resendOtpBtn.disabled = false;
    }
  });
}

function _initChangeEmail() {
  const changeEmailBtn = _q("sd-changeEmailBtn");
  if (!changeEmailBtn) return;

  changeEmailBtn.addEventListener("click", () => {
    const emailStep = _q("sd-emailStep");
    const otpStep = _q("sd-otpStep");
    const ssoDivider = _q("sd-ssoDivider");
    const ssoButtons = _q("sd-ssoButtonsContainer");
    const otpInput = _q("sd-otpInput");

    if (otpStep) otpStep.style.display = "none";
    if (emailStep) emailStep.style.display = "";
    if (ssoDivider) ssoDivider.style.display = "";
    if (ssoButtons) ssoButtons.style.display = "";
    if (otpInput) otpInput.value = "";
    _clearError();
    _clearSuccess();

    const emailInput = _q("sd-emailInput");
    if (emailInput) emailInput.focus();
  });
}

// ── SSO (Popup + Fallback) ────────────────────────────────────────────────────
//
// WHY POPUP:
//   skipBrowserRedirect:true gets the OAuth URL without navigating the tab.
//   We open a blank popup SYNCHRONOUSLY (inside the click handler) to avoid
//   popup blocker, then set its href after the async SDK call.
//
// FIXES APPLIED:
//   Bug 1: _setSSOLoading(false) moved to AFTER signInWithSupabase resolves.
//   Bug 2: 2-minute hard timeout added to handle hung popups.
//   Bug 4: Removed `noreferrer` from popup features (browser-inconsistent).
//   Plan:  `prompt: 'select_account'` added to force account picker on each
//          OAuth attempt — prevents non-admin ghost-session silent re-auth.

const SSO_TIMEOUT_MS = 120_000; // 2 minutes — Bug 2 fix

function _cleanupSSOState() {
  if (_ssoPopupPollInterval) {
    clearInterval(_ssoPopupPollInterval);
    _ssoPopupPollInterval = null;
  }
  if (_ssoMessageHandler) {
    window.removeEventListener("message", _ssoMessageHandler);
    _ssoMessageHandler = null;
  }
  if (_ssoStorageHandler) {
    window.removeEventListener("storage", _ssoStorageHandler);
    _ssoStorageHandler = null;
  }
  // Bug 2 fix: clear hard timeout so it doesn't fire after normal completion
  if (_ssoTimeoutId) {
    clearTimeout(_ssoTimeoutId);
    _ssoTimeoutId = null;
  }
  _ssoPopup = null;
}

function _setSSOLoading(on, provider) {
  const btnGoogle = _q("sd-btnGoogle");
  const btnGitHub = _q("sd-btnGitHub");
  const btn = provider === "google" ? btnGoogle : btnGitHub;
  const other = provider === "google" ? btnGitHub : btnGoogle;
  if (btn) {
    btn.disabled = on;
    const span = btn.querySelector("span");
    if (span) span.textContent = on ? "جارٍ الاتصال..." : (provider === "google" ? "Google" : "GitHub");
  }
  if (other) other.disabled = on;
}

function _fallbackFullPageRedirect(provider) {
  (async () => {
    try {
      const { error } = await _supabaseClient.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: window.location.origin + "/#my-quizzes",
          queryParams: { prompt: "select_account" },
        },
      });
      if (error) throw error;
      // signInWithOAuth without skipBrowserRedirect navigates the tab — done.
    } catch (err) {
      _showError("فشل تسجيل الدخول بواسطة " + provider);
    }
  })();
}

// Tracks whether the current SSO attempt has already been resolved, so
// that if both the postMessage listener and the localhost `storage`
// fallback ever fire for the same result (e.g. a browser that keeps
// window.opener AND still emits the storage event), the second arrival is
// a harmless no-op instead of double-running signInWithSupabase() /
// _onSignedIn(). Reset at the start of every _handleSSO() attempt.
let _ssoResultHandled = false;

// Shared handler for a completed OAuth attempt, regardless of which
// channel it arrived on (window postMessage from oauth-callback.html, or
// the localhost-only localStorage handoff — see _handleSSO() below for
// why both exist). `data` is the same shape either way:
// { type: 'BQ_OAUTH_SUCCESS', session } or { type: 'BQ_OAUTH_ERROR', error }.
async function _handleOAuthResult(data, provider) {
  if (_ssoResultHandled) return;

  if (data?.type === "BQ_OAUTH_SUCCESS") {
    _ssoResultHandled = true;
    _cleanupSSOState();
    // Bug 1 fix: do NOT call _setSSOLoading(false) here — wait for the
    // async signInWithSupabase call to finish first (see below).

    const session = data.session;
    if (session?.access_token) {
      const ok = await signInWithSupabase(session.access_token, session);
      // Bug 1 fix: buttons re-enabled only NOW, after the check resolves
      _setSSOLoading(false, provider);
      if (!ok) {
        await _continueAsStudent(session, session?.user?.email || "");
        return;
      }
      _onSignedIn();
    } else {
      // No access_token in the message — re-enable buttons defensively
      _setSSOLoading(false, provider);
      _showError("لم يتم استلام بيانات الجلسة. حاول مرة أخرى.");
    }
  } else if (data?.type === "BQ_OAUTH_ERROR") {
    _ssoResultHandled = true;
    _cleanupSSOState();
    _setSSOLoading(false, provider);
    _showError("فشل تسجيل الدخول: " + (data.error || "خطأ غير معروف"));
  }
}

function _handleSSO(provider) {
  if (!_supabaseClient) return;

  // Fresh attempt — clear any stale "already handled" flag from a
  // previous SSO attempt in this dialog session.
  _ssoResultHandled = false;

  // 1. Open blank popup SYNCHRONOUSLY to beat popup blocker
  // Bug 4 fix: removed `noreferrer` — it's browser-inconsistent and breaks
  // the `_ssoPopup` reference that we depend on for .location.href and .closed.
  const popupFeatures = [
    "width=480",
    "height=640",
    `left=${Math.round(window.screenX + (window.outerWidth - 480) / 2)}`,
    `top=${Math.round(window.screenY + (window.outerHeight - 640) / 2)}`,
    "scrollbars=yes",
    "resizable=yes",
  ].join(",");

  _ssoPopup = window.open("about:blank", "bq_oauth_popup", popupFeatures);

  if (!_ssoPopup) {
    // Popup was blocked — fall back to full-page redirect immediately
    console.warn("[sign-in-dialog] Popup blocked — falling back to full-page redirect.");
    _fallbackFullPageRedirect(provider);
    return;
  }

  _setSSOLoading(true, provider);
  _clearError();

  // 2. Async: get the OAuth URL without triggering navigation
  (async () => {
    try {
      const callbackUrl = window.location.origin + "/oauth-callback";
      const { data, error } = await _supabaseClient.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: callbackUrl,
          skipBrowserRedirect: true,
          // Plan fix: force account picker so non-admin ghost sessions can't
          // silently re-authenticate and trigger the sign-in loop.
          queryParams: { prompt: "select_account" },
        },
      });

      if (error || !data?.url) {
        throw new Error(error?.message || "فشل الحصول على رابط تسجيل الدخول");
      }

      // 3. Navigate the popup — wrapped in try-catch:
      //    Brave/Edge with shields can block the navigation and throw a
      //    SecurityError even though _ssoPopup is non-null.
      try {
        _ssoPopup.location.href = data.url;
      } catch (navErr) {
        // Zombie window cleanup: close the stuck blank popup
        console.warn("[sign-in-dialog] Popup navigation blocked:", navErr.message);
        try { _ssoPopup.close(); } catch (_) { }
        _cleanupSSOState();
        _setSSOLoading(false, provider);
        // Fall back to full-page redirect
        _fallbackFullPageRedirect(provider);
        return;
      }

      // 4. Listen for postMessage from oauth-callback.html (production +
      //    everywhere window.opener survives the round trip intact).
      // Bug 1 fix: _setSSOLoading(false) is moved to AFTER signInWithSupabase
      // resolves so the SSO buttons stay disabled during the async admin check,
      // preventing a second click from starting a concurrent sign-in attempt.
      //
      // _handleOAuthResult (below) is shared with the localhost-only
      // `storage` fallback so both paths funnel through identical
      // success/error handling — only how the result arrives differs.
      _ssoMessageHandler = (event) => {
        // Only trust messages from our own origin
        if (event.origin !== window.location.origin) return;
        _handleOAuthResult(event.data, provider);
      };
      window.addEventListener("message", _ssoMessageHandler);

      // 4b. localhost-only fallback: oauth-callback.html writes the same
      // result to localStorage (see its OAUTH_HANDOFF_KEY) right alongside
      // postMessage. On production this listener simply never fires first
      // — postMessage always wins there since window.opener stays intact
      // — so this is purely additive and changes nothing for real users.
      // It only matters under `vercel dev` on http://localhost, where a
      // cross-origin round trip through Google's accounts.google.com can
      // come back with window.opener severed (Cross-Origin-Opener-Policy
      // isolation), which previously left oauth-callback.html unable to
      // reach this tab at all and made it self-navigate to "/" instead —
      // the "second signed-in window" this fixes.
      const OAUTH_HANDOFF_KEY = "bq_oauth_handoff";
      _ssoStorageHandler = (event) => {
        if (event.key !== OAUTH_HANDOFF_KEY || !event.newValue) return;
        let payload;
        try {
          payload = JSON.parse(event.newValue);
        } catch (_) {
          return;
        }
        // Consume immediately — a stray leftover value should never be
        // replayed into a later, unrelated sign-in attempt (storage events
        // only fire on change, but a page freshly loaded after the popup
        // already wrote it wouldn't see a "change" at all otherwise).
        try {
          localStorage.removeItem(OAUTH_HANDOFF_KEY);
        } catch (_) { }
        _handleOAuthResult(payload, provider);
      };
      window.addEventListener("storage", _ssoStorageHandler);

      // 5. Poll for popup being closed manually
      _ssoPopupPollInterval = setInterval(() => {
        if (_ssoPopup && _ssoPopup.closed) {
          _cleanupSSOState();
          _setSSOLoading(false, provider);
        }
      }, 500);

      // 6. Bug 2 fix: hard timeout — if no message arrives and the popup isn't
      //    closed manually within 2 minutes, give up and show an error.
      _ssoTimeoutId = setTimeout(() => {
        if (_ssoPopup) {
          try { _ssoPopup.close(); } catch (_) { }
        }
        _cleanupSSOState();
        _setSSOLoading(false, provider);
        _showError("انتهت مهلة تسجيل الدخول. حاول مرة أخرى.");
      }, SSO_TIMEOUT_MS);

    } catch (err) {
      // Close any open popup and clean up
      if (_ssoPopup && !_ssoPopup.closed) {
        try { _ssoPopup.close(); } catch (_) { }
      }
      _cleanupSSOState();
      _setSSOLoading(false, provider);
      _showError("فشل تسجيل الدخول بواسطة " + provider + ": " + (err.message || ""));
    }
  })();
}

function _initSSOButtons() {
  const btnGoogle = _q("sd-btnGoogle");
  const btnGitHub = _q("sd-btnGitHub");
  if (btnGoogle) btnGoogle.addEventListener("click", () => _handleSSO("google"));
  if (btnGitHub) btnGitHub.addEventListener("click", () => _handleSSO("github"));
}

// ── Close button ──────────────────────────────────────────────────────────────

function _initCloseBtn() {
  const closeBtn = _q("sd-closeBtn");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      _cleanupSSOState();
      if (_dialog) _dialog.close();
    });
  }

  // Also close on backdrop click
  if (_dialog) {
    _dialog.addEventListener("click", (e) => {
      // The dialog element itself is the backdrop — a click on ::backdrop
      // hits the dialog, not a descendant.
      if (e.target === _dialog) {
        _cleanupSSOState();
        _dialog.close();
      }
    });
  }
}

// ── Rejection step + Admin request form ───────────────────────────────────────

let _rejectedEmail = "";

function _showRejectionStep(email) {
  _rejectedEmail = email || "";
  const emailStep = _q("sd-emailStep");
  const otpStep = _q("sd-otpStep");
  const ssoDivider = _q("sd-ssoDivider");
  const ssoButtons = _q("sd-ssoButtonsContainer");
  const rejectionStep = _q("sd-rejectionStep");
  const requestLink = _q("sd-requestDirectLink");
  const docsLink = _q("sd-docsLink");
  const mainTitle = _q("sd-mainTitle");
  const mainSubtitle = _q("sd-mainSubtitle");
  if (mainTitle) mainTitle.style.display = "none";
  if (mainSubtitle) mainSubtitle.style.display = "none";
  if (emailStep) emailStep.style.display = "none";
  if (otpStep) otpStep.style.display = "none";
  if (ssoDivider) ssoDivider.style.display = "none";
  if (ssoButtons) ssoButtons.style.display = "none";
  if (requestLink) requestLink.style.display = "none";
  if (docsLink) docsLink.style.display = "none";
  if (rejectionStep) {
    rejectionStep.style.display = "";
    const emailDisplay = _q("sd-rejectedEmail");
    if (emailDisplay) emailDisplay.textContent = _rejectedEmail || "";
  }
}

function _showRequestForm(email) {
  const emailStep = _q("sd-emailStep");
  const otpStep = _q("sd-otpStep");
  const ssoDivider = _q("sd-ssoDivider");
  const ssoButtons = _q("sd-ssoButtonsContainer");
  const docsLink = _q("sd-docsLink");
  const requestLink = _q("sd-requestDirectLink");
  const rejectionStep = _q("sd-rejectionStep");
  const requestStep = _q("sd-requestStep");
  const mainTitle = _q("sd-mainTitle");
  const mainSubtitle = _q("sd-mainSubtitle");
  const reqFields = _q("sd-requestFormFields");
  const reqSuccess = _q("sd-requestSuccess");

  if (mainTitle) mainTitle.style.display = "none";
  if (mainSubtitle) mainSubtitle.style.display = "none";
  if (emailStep) emailStep.style.display = "none";
  if (otpStep) otpStep.style.display = "none";
  if (ssoDivider) ssoDivider.style.display = "none";
  if (ssoButtons) ssoButtons.style.display = "none";
  if (docsLink) docsLink.style.display = "none";
  if (requestLink) requestLink.style.display = "none";
  if (rejectionStep) rejectionStep.style.display = "none";
  if (requestStep) requestStep.style.display = "";
  if (reqFields) reqFields.style.display = "";
  if (reqSuccess) reqSuccess.style.display = "none";

  // Pre-fill email
  const reqEmail = _q("sd-reqEmail");
  if (reqEmail && email) reqEmail.value = email;
  // Focus first empty field
  const reqName = _q("sd-reqName");
  if (reqName && !reqName.value) reqName.focus();
  else if (reqEmail && !reqEmail.value) reqEmail.focus();
}

async function _submitAdminRequest() {
  const reqEmail = _q("sd-reqEmail");
  const reqName = _q("sd-reqName");
  const reqCollege = _q("sd-reqCollege");
  const reqReason = _q("sd-reqReason");
  const reqNotes = _q("sd-reqNotes");
  const submitBtn = _q("sd-reqSubmitBtn");
  const spinnerReq = _q("sd-spinnerReq");
  const btnTextReq = _q("sd-btnTextReq");

  const email = reqEmail ? reqEmail.value.trim() : "";
  const fullName = reqName ? reqName.value.trim() : "";
  const college = reqCollege ? reqCollege.value.trim() : "";
  const reason = reqReason ? reqReason.value.trim() : "";
  const notes = reqNotes ? reqNotes.value.trim() : "";

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    _showError("يرجى إدخال بريد إلكتروني صالح");
    return;
  }
  if (!fullName) {
    _showError("يرجى إدخال الاسم الكامل");
    return;
  }
  if (!reason || reason.length < 10) {
    _showError("يرجى كتابة سبب الطلب (10 أحرف على الأقل)");
    return;
  }

  _clearError();
  _clearSuccess();
  if (submitBtn) submitBtn.disabled = true;
  if (spinnerReq) spinnerReq.style.display = "block";
  if (btnTextReq) btnTextReq.textContent = "جارٍ الإرسال...";

  try {
    const res = await fetch("/api/admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "request_admin",
        email,
        fullName,
        college: college || undefined,
        reason,
        notes: notes || undefined,
      }),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      _showError(body.error || "فشل في تقديم الطلب");
      return;
    }

    // Show success state
    const reqFields = _q("sd-requestFormFields");
    const reqSuccess = _q("sd-requestSuccess");
    if (reqFields) reqFields.style.display = "none";
    if (reqSuccess) reqSuccess.style.display = "";
  } catch (err) {
    _showError("تعذّر الاتصال بالخادم. تحقق من اتصالك بالإنترنت.");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
    if (spinnerReq) spinnerReq.style.display = "none";
    if (btnTextReq) btnTextReq.textContent = "تقديم الطلب";
  }
}

function _initRequestForm() {
  // "Request admin" button on rejection step
  const requestBtn = _q("sd-requestAdminBtn");
  if (requestBtn) {
    requestBtn.addEventListener("click", () => {
      _clearError();
      _showRequestForm(_rejectedEmail);
    });
  }

  // "Back to sign-in" button on rejection step
  const backToSignIn = _q("sd-backToSignIn");
  if (backToSignIn) {
    backToSignIn.addEventListener("click", () => {
      _resetDialog();
    });
  }

  // Submit button on request form
  const reqSubmitBtn = _q("sd-reqSubmitBtn");
  if (reqSubmitBtn) {
    reqSubmitBtn.addEventListener("click", _submitAdminRequest);
  }

  // "Back" button on request form
  const reqBackBtn = _q("sd-reqBackBtn");
  if (reqBackBtn) {
    reqBackBtn.addEventListener("click", () => {
      _resetDialog();
    });
  }

  // Close button on success state
  const closeSuccessBtn = _q("sd-closeSuccessBtn");
  if (closeSuccessBtn) {
    closeSuccessBtn.addEventListener("click", () => {
      if (_dialog) _dialog.close();
    });
  }

  // Direct "request admin" link at the bottom of the sign-in dialog
  const directLink = _q("sd-requestDirectLink");
  if (directLink) {
    directLink.addEventListener("click", (e) => {
      e.preventDefault();
      _clearError();
      _clearSuccess();
      _showRequestForm("");
    });
  }
}

// ── Wire up all event listeners after dialog is in DOM ────────────────────────

/**
 * Called once from index.html's DOMContentLoaded to attach all dialog
 * event listeners. Must be called after the dialog HTML is in the page.
 */
/** Opens the dialog directly on «طلب انضمام كمشرف», saying why the visitor got there. */
export async function openAdminRequestForm(reason) {
  await openSignInDialog();
  _showRequestForm("");
  const subtitle = document.querySelector("#adminSignInDialog .sd-request-subtitle");
  if (subtitle && reason) subtitle.textContent = reason;
}

export function initSignInDialog() {
  _dialog = document.getElementById("adminSignInDialog");
  if (!_dialog) return;

  _initCloseBtn();
  _initEmailForm();
  _initOtpSubmit();
  _initResendOtp();
  _initChangeEmail();
  _initSSOButtons();
  _initRequestForm();
}