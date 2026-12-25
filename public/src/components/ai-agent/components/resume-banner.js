// "The previous task stopped" banner, and the cross-tab lock that keeps it off turns still running.
import { pick } from "../core/ui-strings.js";

const LOCK_PREFIX = "ai-agent-turn-";
export const RESUME_MAX_AGE_MS = 24 * 3600 * 1000;

/** Holds a Web Lock while a turn runs (released by the returned function, or when the page goes away). */
export function holdTurnLock(id, locks = globalThis.navigator?.locks) {
  let release = () => {};
  const held = new Promise((resolve) => { release = resolve; });
  locks?.request(LOCK_PREFIX + id, () => held).catch(() => {});
  return release;
}

/** The first pending, recent conversation that no tab is currently running. */
export async function findResumable(conversations, { now = Date.now(), maxAgeMs = RESUME_MAX_AGE_MS, locks = globalThis.navigator?.locks } = {}) {
  let running = new Set();
  try {
    const state = await locks?.query();
    running = new Set((state?.held || []).map((l) => l.name));
  } catch {
    // locks unavailable: offer anyway
  }
  return conversations.find((c) => c.pending && now - c.updatedAt < maxAgeMs && !running.has(LOCK_PREFIX + c.id)) || null;
}

export function createResumeBanner({ onResume, onDismiss }, doc = document) {
  const banner = doc.createElement("div");
  banner.className = "ai-agent-resume";
  banner.setAttribute("role", "status");
  const text = doc.createElement("span");
  text.textContent = pick({ ar: "توقفت المهمة السابقة", en: "The previous task stopped" });
  banner.appendChild(text);
  const button = (className, label, onClick) => {
    const b = doc.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = label;
    b.addEventListener("click", () => { banner.remove(); onClick(); });
    banner.appendChild(b);
  };
  button("ai-set-btn ai-set-btn--primary", pick({ ar: "استئناف", en: "Resume" }), onResume);
  button("ai-set-btn", pick({ ar: "تجاهل", en: "Dismiss" }), onDismiss);
  return banner;
}
