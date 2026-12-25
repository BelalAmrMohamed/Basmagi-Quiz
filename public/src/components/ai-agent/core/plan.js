// PURE: the update_plan checklist (input normalizing and the text the model reads back).
export const PLAN_STATUSES = ["pending", "in_progress", "done", "blocked"];
export const MAX_PLAN_STEPS = 20;
const MARKS = { pending: "[ ]", in_progress: "[>]", done: "[x]", blocked: "[!]" };

export function normalizePlanSteps(input) {
  return (Array.isArray(input?.steps) ? input.steps : [])
    .map((s) => ({ title: String(s?.title || "").trim().slice(0, 200), status: PLAN_STATUSES.includes(s?.status) ? s.status : "pending" }))
    .filter((s) => s.title)
    .slice(0, MAX_PLAN_STEPS);
}

export function formatPlanText(input) {
  const steps = normalizePlanSteps(input);
  if (!steps.length) return "The plan is empty.";
  return `Plan saved:\n${steps.map((s, i) => `${MARKS[s.status]} ${i + 1}. ${s.title}`).join("\n")}`;
}
