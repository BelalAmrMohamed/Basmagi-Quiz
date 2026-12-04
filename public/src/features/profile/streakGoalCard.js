// =============================================================================
// public/src/features/profile/streakGoalCard.js
// "Streak and weekly goal" card, shared by the owner dashboard (editable goal) and the public
// /@handle view (read only). Pure markup from numbers: nothing user-typed is interpolated.
// =============================================================================

const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0);
const fmt = (v) => n(v).toLocaleString("en");

/**
 * @param {{ streak: {current:number,longest:number,activeToday:boolean,atRisk:boolean},
 *           week: {done:number,goal:number,pct:number,remaining:number,reached:boolean,daysLeft:number} }} summary
 * @param {{ editable?: boolean }} [opts]
 */
export function streakGoalHtml(summary, { editable = false } = {}) {
  const { streak, week } = summary;
  const pct = Math.min(100, n(week.pct));
  let hint;
  if (week.reached) hint = "حققت هدفك الأسبوعي. أحسنت!";
  else if (streak.atRisk) hint = "حافظ على سلسلتك: حل امتحاناً اليوم";
  else hint = `باقي ${fmt(week.remaining)} ${week.remaining === 1 ? "امتحان" : "امتحانات"} هذا الأسبوع`;

  return `
    <h3>السلسلة والهدف الأسبوعي</h3>
    <div class="sg-grid">
      <div class="sg-streak" aria-label="السلسلة الحالية">
        <span class="sg-flame" aria-hidden="true">${streak.current > 0 ? "🔥" : "✨"}</span>
        <strong class="sg-num" id="streakCurrent">${fmt(streak.current)}</strong>
        <span class="sg-unit">${streak.current === 1 ? "يوم متتالٍ" : "أيام متتالية"}</span>
        <small class="sg-sub">أطول سلسلة: ${fmt(streak.longest)}</small>
      </div>
      <div class="sg-week">
        <div class="sg-week-head">
          <span>هذا الأسبوع</span>
          <strong id="weeklyDone">${fmt(week.done)} / ${fmt(week.goal)}</strong>
        </div>
        <div class="sg-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${n(week.goal)}" aria-valuenow="${n(Math.min(week.done, week.goal))}" aria-label="تقدم الهدف الأسبوعي">
          <span class="sg-bar-fill${week.reached ? " is-done" : ""}" style="width:${pct}%"></span>
        </div>
        <small class="sg-hint">${hint}</small>
        ${editable ? '<button type="button" class="nav-btn sg-edit" id="editWeeklyGoalBtn">تغيير الهدف</button>' : ""}
      </div>
    </div>`;
}
