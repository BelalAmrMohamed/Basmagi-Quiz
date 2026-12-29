// The 3D brain (features/home/brain3d.js) as the agent's activity indicator. One WebGL context per chat panel,
// mounted on first use and moved into each new indicator. The flat icon stays when 3D is unavailable or motion
// is reduced. Tapping it sparks; `finish` shows a short closing moment after a turn.
export const FINISH_MS = 900;
const reducedMotion = () => document.documentElement?.dataset?.motion === "reduced";

export function createTypingBrain({
  load = () => import("../../../features/home/brain3d.js"),
  now = () => performance.now(),
} = {}) {
  let host = null;
  let brain = null;
  let loading = false;
  let activity = "thinking";
  let slot = null;
  let since = null; // when the current wait began
  let finishing = null; // { el, timer }

  const apply = () => brain?.set({ activity, since, speed: 1, follow: false, light: document.documentElement?.dataset?.theme === "light" });
  const place = () => {
    if (!brain || !slot?.isConnected) return;
    if (host.parentNode !== slot) {
      slot.textContent = "";
      slot.appendChild(host);
      slot.classList.add("has-brain");
    }
    apply();
  };

  const tappable = () => {
    host.setAttribute("role", "button");
    host.setAttribute("tabindex", "0");
    host.setAttribute("aria-label", "أطلق شرارة من المخ");
    host.addEventListener("click", (event) => {
      event.preventDefault(); // the row can be a <summary>: a tap sparks, it does not open the block
      event.stopPropagation();
      brain.spark();
    });
    host.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (!event.repeat) brain.spark();
    });
  };
  const stopFinish = () => {
    if (!finishing) return;
    clearTimeout(finishing.timer);
    finishing.el.remove();
    finishing = null;
  };

  return {
    stopFinish,
    /** A flip ("done") or a droop ("error") at the end of `container`, removed by itself. Takes no layout space. */
    finish(container, outcome) {
      stopFinish();
      if (!brain || reducedMotion()) return false;
      const el = document.createElement("div");
      el.className = "ai-agent-brain-finish";
      el.appendChild(host);
      container.appendChild(el);
      slot = null;
      brain.reset?.();
      brain.set({ activity: outcome === "error" ? "error" : "done", since: null });
      finishing = { el, timer: setTimeout(stopFinish, FINISH_MS) };
      return true;
    },
    /** Puts the brain in `element`; false when the caller should draw its flat icon instead. */
    attach(element, kind) {
      if (reducedMotion()) return false;
      stopFinish();
      if (element !== slot) {
        since = now();
        brain?.reset?.();
      }
      slot = element;
      activity = kind === "tool" || kind === "retrying" ? kind : "thinking";
      if (brain) {
        place();
        return true;
      }
      if (!loading) {
        loading = true;
        host = document.createElement("span");
        host.className = "ai-agent-typing-brain";
        load()
          .then(({ mountBrain }) => mountBrain(host, { follow: false, speed: 1 }))
          .then((mounted) => { brain = mounted; tappable(); place(); })
          .catch((error) => console.warn("[ai-agent] 3D indicator unavailable:", error)); // keeps the flat icon
      }
      return false;
    },
  };
}
