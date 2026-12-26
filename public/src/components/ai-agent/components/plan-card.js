// One progress card per turn for update_plan, updated in place (replaces the generic tool card).
import { normalizePlanSteps } from "../core/plan.js";
import { detectDirection } from "../../../shared/markdown.js";
import { pick } from "../core/ui-strings.js";

const ICONS = { pending: "○", in_progress: "◐", done: "✓", blocked: "!" };
const LABELS = {
  pending: { ar: "لم تبدأ", en: "Pending" },
  in_progress: { ar: "قيد التنفيذ", en: "In progress" },
  done: { ar: "تمت", en: "Done" },
  blocked: { ar: "متوقفة", en: "Blocked" },
};

export function createPlanCard(input, doc = document) {
  const el = doc.createElement("div");
  el.className = "ai-agent-plan-card";
  const head = doc.createElement("button");
  head.type = "button";
  head.className = "ai-agent-plan-card__head";
  const list = doc.createElement("ol");
  list.className = "ai-agent-plan-card__list";
  const title = doc.createElement("span");
  const count = doc.createElement("span");
  count.className = "ai-agent-plan-card__count";
  head.append(title, count);
  const bar = doc.createElement("div");
  bar.className = "ai-agent-plan-card__bar";
  const fill = doc.createElement("span");
  bar.appendChild(fill);
  el.append(head, bar, list);
  el.hidden = true; // never show an empty checklist
  // A finished plan folds to its header line; a click opens or folds it, and that choice sticks.
  let chosen = null;
  const setCollapsed = (collapsed) => {
    el.classList.toggle("is-collapsed", collapsed);
    head.setAttribute("aria-expanded", String(!collapsed));
  };
  head.addEventListener("click", () => setCollapsed((chosen = !el.classList.contains("is-collapsed"))));
  el.update = (next) => {
    const steps = normalizePlanSteps(next);
    if (!steps.length) return; // keep the last good list
    el.hidden = false;
    // The card follows the language of the steps, not of the surrounding chat.
    const rtl = detectDirection(steps.map((s) => s.title).join(" ")) === "rtl";
    el.dir = rtl ? "rtl" : "ltr";
    const done = steps.filter((s) => s.status === "done").length;
    title.textContent = rtl ? "الخطة" : "Plan";
    count.textContent = `${done}/${steps.length}`;
    count.dir = "ltr";
    fill.style.width = `${(done / steps.length) * 100}%`;
    setCollapsed(chosen ?? done === steps.length);
    list.textContent = "";
    for (const step of steps) {
      const li = doc.createElement("li");
      li.className = `ai-agent-plan-card__step is-${step.status}`;
      const icon = doc.createElement("span");
      icon.className = "ai-agent-plan-card__icon";
      icon.textContent = ICONS[step.status];
      icon.title = pick(LABELS[step.status]);
      const text = doc.createElement("span");
      text.dir = "auto";
      text.textContent = step.title;
      li.appendChild(icon);
      li.appendChild(text);
      list.appendChild(li);
    }
  };
  // Tool-card interface the agent loop calls.
  el.updateStatus = () => {};
  el.update(input);
  return el;
}
