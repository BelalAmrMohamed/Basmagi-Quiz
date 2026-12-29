// The 3D brain (features/home/brain3d.js) as the agent's activity indicator. One WebGL context per chat panel,
// mounted on first use and moved into each new indicator. The flat icon stays when 3D is unavailable or motion
// is reduced.
const reducedMotion = () => document.documentElement?.dataset?.motion === "reduced";

export function createTypingBrain({ load = () => import("../../../features/home/brain3d.js") } = {}) {
  let host = null;
  let brain = null;
  let loading = false;
  let activity = "thinking";
  let slot = null;

  const apply = () => brain?.set({ activity, speed: 1, follow: false, light: document.documentElement?.dataset?.theme === "light" });
  const place = () => {
    if (!brain || !slot?.isConnected) return;
    if (host.parentNode !== slot) {
      slot.textContent = "";
      slot.appendChild(host);
      slot.classList.add("has-brain");
    }
    apply();
  };

  return {
    /** Puts the brain in `element`; false when the caller should draw its flat icon instead. */
    attach(element, kind) {
      if (reducedMotion()) return false;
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
        host.setAttribute("aria-hidden", "true");
        load()
          .then(({ mountBrain }) => mountBrain(host, { follow: false, speed: 1 }))
          .then((mounted) => { brain = mounted; place(); })
          .catch((error) => console.warn("[ai-agent] 3D indicator unavailable:", error)); // keeps the flat icon
      }
      return false;
    },
  };
}
