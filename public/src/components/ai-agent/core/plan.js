// PURE: the update_plan checklist (input normalizing and the text the model reads back).
export const PLAN_STATUSES = ["pending", "in_progress", "done", "blocked"];
export const MAX_PLAN_STEPS = 20;
const MARKS = { pending: "[ ]", in_progress: "[>]", done: "[x]", blocked: "[!]" };

export function normalizePlanSteps(input) {
  // Models sometimes send the list as a JSON string, plain strings, or other key names.
  let steps = input?.steps;
  if (typeof steps === "string") {
    try { steps = JSON.parse(steps); } catch { steps = steps.split("\n"); }
  }
  return (Array.isArray(steps) ? steps : [])
    .map((s) => {
      const title = typeof s === "string" ? s : s?.title || s?.step || s?.content || s?.text || s?.description || "";
      const raw = String(s?.status || "").toLowerCase().replace(/[- ]/g, "_");
      const status = raw === "completed" ? "done" : raw;
      return { title: String(title).trim().slice(0, 200), status: PLAN_STATUSES.includes(status) ? status : "pending" };
    })
    .filter((s) => s.title)
    .slice(0, MAX_PLAN_STEPS);
}

export function formatPlanText(input) {
  const steps = normalizePlanSteps(input);
  if (!steps.length) return "The plan is empty.";
  return `Plan saved:\n${steps.map((s, i) => `${MARKS[s.status]} ${i + 1}. ${s.title}`).join("\n")}`;
}
