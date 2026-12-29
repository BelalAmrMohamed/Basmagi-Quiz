// The pill that says where a plugin or connector stands: not installed, installed or enabled.
export const STATE_LABELS = { none: "غير مثبّتة", installed: "مثبّتة", enabled: "مفعّلة" };

export function stateBadge(installed, enabled) {
  const state = !installed ? "none" : enabled ? "enabled" : "installed";
  const badge = document.createElement("span");
  badge.className = "ai-plg-state";
  badge.dataset.state = state;
  badge.textContent = STATE_LABELS[state];
  return badge;
}
