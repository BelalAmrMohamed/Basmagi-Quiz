// public/src/shared/lazy-css.js
// Tiny idempotent helper for loading a stylesheet on demand.
// Deduplicates concurrent callers and always resolves (on load, error, or timeout)
// so UI flows never hang if a stylesheet fails to download.

const inflight = new Map();

export function ensureStylesheet(href, { timeoutMs = 4000 } = {}) {
  const absHref = new URL(href, location.origin).href;
  if (inflight.has(absHref)) return inflight.get(absHref);

  const existing = [...document.querySelectorAll('link[rel="stylesheet"]')].find(
    (l) => l.href === absHref,
  );
  if (existing?.sheet) {
    const done = Promise.resolve();
    inflight.set(absHref, done);
    return done;
  }

  const promise = new Promise((resolve) => {
    let link = existing;
    if (!link) {
      link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = absHref;
      document.head.appendChild(link);
    }
    const finish = () => resolve();
    link.addEventListener("load", finish, { once: true });
    link.addEventListener("error", finish, { once: true });
    setTimeout(finish, timeoutMs);
  });

  inflight.set(absHref, promise);
  return promise;
}
