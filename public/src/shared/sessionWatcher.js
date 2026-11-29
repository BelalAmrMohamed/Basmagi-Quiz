// =============================================================================
// public/src/shared/sessionWatcher.js
// Signs this device out the moment the server says its admin session was revoked
// (from the "الأجهزة المتصلة" list), instead of waiting for the next token renewal.
//
// installSessionRevokedWatcher() wraps fetch once. For each same-origin /api/ request
// that carried the CURRENT admin token and came back 401, a CLONE of the response is
// read; `code === "SESSION_REVOKED"` runs onRevoked(token) once. The original response
// is returned untouched (never consumed), and requests that did not use the admin token
// (anonymous, user-profile tokens, other origins, a token from an account we switched
// away from) are never inspected.
// =============================================================================

const MARK = "__bqSessionWatch";

/**
 * @param {object} options
 * @param {() => string|null} options.getToken - current admin JWT
 * @param {(token: string) => (void|Promise<void>)} options.onRevoked - local sign-out + reload
 * @param {object} [options.host] - window-like (fetch + location); defaults to window
 * @returns {boolean} true when installed now, false when unavailable or already installed
 */
export function installSessionRevokedWatcher({ getToken, onRevoked, host = globalThis.window } = {}) {
  if (!host || typeof host.fetch !== "function" || !host.location) return false;
  if (host.fetch[MARK]) return false;
  const original = host.fetch;
  let handling = false; // one sign-out, however many in-flight requests fail together

  const bearerOf = (input, init) => {
    try {
      const headers = new Headers(init?.headers || (typeof input === "object" && input && "headers" in input ? input.headers : undefined));
      const auth = headers.get("authorization") || "";
      return /^Bearer /i.test(auth) ? auth.slice(7).trim() : "";
    } catch (_) {
      return "";
    }
  };

  const isSameOriginApi = (input) => {
    try {
      const raw = typeof input === "string" || input instanceof URL ? String(input) : input?.url;
      const url = new URL(raw, host.location.href);
      return url.origin === host.location.origin && url.pathname.startsWith("/api/");
    } catch (_) {
      return false;
    }
  };

  const watched = function (input, init) {
    const sent = isSameOriginApi(input) ? bearerOf(input, init) : "";
    const pending = original.call(this, input, init);
    if (!sent) return pending;
    return pending.then((res) => {
      if (res && res.status === 401 && !handling && sent === getToken()) {
        let copy = null;
        try { copy = res.clone(); } catch (_) { }
        if (copy) {
          copy.json().then((body) => {
            if (body?.code !== "SESSION_REVOKED" || handling || sent !== getToken()) return;
            handling = true;
            return Promise.resolve(onRevoked(sent)).catch((err) => console.warn("Session sign-out failed:", err));
          }).catch(() => { });
        }
      }
      return res;
    });
  };
  watched[MARK] = true;
  host.fetch = watched;
  return true;
}
