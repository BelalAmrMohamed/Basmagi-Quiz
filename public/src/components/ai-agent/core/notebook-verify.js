// =============================================================================
// core/notebook-verify.js
// Runs a freshly created notebook once in an off-screen runtime and reports errors / failed challenges.
// Never throws; returns "" when nothing could be checked.
// =============================================================================

export const VERIFY_TIMEOUT_MS = 45_000;

const TIMEOUT = Symbol("timeout");

export async function verifyNotebook({ title, runtime, cells }, { loadRuntime, baseUrl, doc = globalThis.document, win = globalThis.window, storage = globalThis.localStorage, timeoutMs = VERIFY_TIMEOUT_MS } = {}) {
  // A mounted notebook would be destroyed by mounting a second one.
  if (!loadRuntime || !doc?.body || !win || win.__mlweb) return "";
  if (!(cells || []).some((c) => c.type === "code")) return "";

  const id = `verify-${globalThis.crypto.randomUUID()}`;
  const root = doc.createElement("div");
  root.setAttribute("aria-hidden", "true");
  root.setAttribute("inert", "");
  root.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:600px;overflow:hidden;visibility:hidden";

  let handle = null;
  let cancelled = false;
  let timer;
  const problems = [];
  const unverified = [];

  const run = async () => {
    const api = await loadRuntime(runtime);
    if (cancelled || win.__mlweb) return false;
    doc.body.appendChild(root);
    const prepared = cells.map((c, i) => {
      const stdin = c.challenge?.testStdin ?? c.stdin;
      return {
        id: `cell-${i + 1}`,
        type: c.type,
        source: c.type === "code" && c.challenge?.solution ? c.challenge.solution : c.source,
        ...(typeof stdin === "string" ? { stdin } : {}),
        ...(c.challenge ? { challenge: c.challenge } : {}),
      };
    });
    // No `mode`: learner mode. Edit mode would overwrite expectedOutput with whatever the code prints.
    handle = api.mount({ root, baseUrl, lang: "en", notebook: { id, title, schemaVersion: 1, runtime, cells: prepared } });
    for (let n = 1; n <= cells.length && !cancelled; n++) {
      const cell = cells[n - 1];
      if (cell.type !== "code") continue;
      const result = await handle.runCellAt(n);
      if (!result || cancelled) continue;
      if (result.failed) {
        problems.push(`cell ${n} failed: ${String(result.output || "").slice(0, 300)}`);
        break;
      }
      if (!cell.challenge) continue;
      if (!cell.challenge.solution) unverified.push(n);
      else if (result.challenge?.status !== "pass") {
        problems.push(`cell ${n} challenge did not pass. Expected: ${String(cell.challenge.expectedOutput).slice(0, 150)} | Got: ${String(result.output || "").slice(0, 150)}`);
      }
    }
    return true;
  };

  try {
    const outcome = await Promise.race([run(), new Promise((resolve) => { timer = setTimeout(() => resolve(TIMEOUT), timeoutMs); })]);
    if (outcome === false) return "";
    if (outcome === TIMEOUT && !problems.length) return "not verified (the run timed out)";
    const note = unverified.length ? ` Challenge cells without a solution are unverified: ${unverified.join(", ")}.` : "";
    return problems.length ? problems.join("; ") + note : `all code cells ran without errors.${note}`;
  } catch (error) {
    console.warn("[notebook-verify] could not verify:", error);
    return "";
  } finally {
    cancelled = true;
    clearTimeout(timer);
    try { handle?.destroy(); } catch { /* already gone */ }
    root.remove?.();
    try {
      storage?.removeItem(`mlweb.nb.${id}.v1`);
      storage?.removeItem(`mlweb.hist.${id}.v1`);
    } catch { /* storage blocked */ }
  }
}
