// One progress card per turn for update_plan, updated in place (replaces the generic tool card).
import { normalizePlanSteps } from "../core/plan.js";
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
  const head = doc.createElement("div");
  head.className = "ai-agent-plan-card__head";
  const list = doc.createElement("ol");
  list.className = "ai-agent-plan-card__list";
  el.appendChild(head);
  el.appendChild(list);
  el.update = (next) => {
    const steps = normalizePlanSteps(next);
    head.textContent = `${pick({ ar: "الخطة", en: "Plan" })} · ${steps.filter((s) => s.status === "done").length}/${steps.length}`;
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
