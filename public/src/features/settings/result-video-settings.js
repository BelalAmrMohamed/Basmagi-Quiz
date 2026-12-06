// =============================================================================
// public/src/features/settings/result-video-settings.js
// "فيديوهات صفحة النتيجة" card: a master switch plus one switch per theme. Everything is on by
// default; the choice lives in this browser only (localStorage, via shared/result-video-pick.js).
// =============================================================================
import { RESULT_VIDEO_THEMES, readPrefs, writePrefs } from "../../shared/result-video-pick.js";

function toggleRow(id, label, checked, hint) {
  const row = document.createElement("div");
  row.className = "rvs-row";
  const text = document.createElement("label");
  text.htmlFor = id;
  text.className = "rvs-label";
  text.textContent = label;
  if (hint) {
    const small = document.createElement("small");
    small.textContent = hint;
    text.append(small);
  }
  const wrap = document.createElement("span");
  wrap.className = "rvs-toggle";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = id;
  input.checked = checked;
  const track = document.createElement("span");
  track.className = "rvs-track";
  track.setAttribute("aria-hidden", "true");
  wrap.append(input, track);
  row.append(text, wrap);
  return { row, input };
}

/** Adds the card right after `anchor` (the settings form). Safe to call once; a second call does nothing. */
export function initResultVideoSettings(anchor) {
  if (!anchor || document.getElementById("resultVideoSettings")) return;
  const prefs = readPrefs();

  const card = document.createElement("section");
  card.id = "resultVideoSettings";
  card.className = "settings-card result-video-settings";
  card.setAttribute("aria-labelledby", "rvsHeading");
  const h2 = document.createElement("h2");
  h2.id = "rvsHeading";
  h2.innerHTML = "<span>🎬</span> فيديوهات صفحة النتيجة";
  const hint = document.createElement("p");
  hint.className = "profile-hint";
  hint.textContent = "فيديو قصير يظهر بعد الامتحان حسب نتيجتك. لا يبدأ تشغيله إلا عندما تضغط عليه.";
  card.append(h2, hint);

  const master = toggleRow("rvsEnabled", "إظهار فيديوهات النتيجة", prefs.enabled);
  card.append(master.row);

  const group = document.createElement("div");
  group.className = "rvs-themes";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "أنواع الفيديوهات");
  const inputs = {};
  for (const t of RESULT_VIDEO_THEMES) {
    const r = toggleRow(`rvsTheme_${t.id}`, t.label, prefs.themes[t.id]);
    inputs[t.id] = r.input;
    group.append(r.row);
  }
  card.append(group);

  const status = document.createElement("p");
  status.className = "rvs-status";
  status.setAttribute("role", "status");
  card.append(status);

  const sync = () => {
    for (const i of Object.values(inputs)) i.disabled = !master.input.checked;
    group.classList.toggle("is-off", !master.input.checked);
  };
  const save = () => {
    const next = { enabled: master.input.checked, themes: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.checked])) };
    status.textContent = writePrefs(next) ? "تم الحفظ على هذا الجهاز." : "تعذر الحفظ على هذا المتصفح.";
    sync();
  };
  card.addEventListener("change", save);
  sync();
  anchor.after(card);
}
