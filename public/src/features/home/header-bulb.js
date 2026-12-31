// public/src/features/home/header-bulb.js
// The bulb in the home header (shown all year): exam countdown, tap bursts and study tips.
import { mountBulb } from "./bulb3d.js";
import { COUNTDOWN_KEY, DEFAULT_COUNTDOWN, cleanCountdown, countdownText, daysUntil } from "../../shared/exam-countdown.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../../shared/public-config.js";

const CACHE_KEY = "bq_exam_countdown";
const TIP_MS = 8000;
const TIPS = [
  "ذاكر ٢٥ دقيقة وخد ٥ راحة.",
  "اختبر نفسك قبل ما تراجع الملخص.",
  "ابدأ بأصعب جزء وأنت فايق.",
  "النوم قبل الامتحان جزء من المذاكرة.",
  "اشرح الفكرة بصوت عالي كأنك بتدرّسها.",
  "راجع غلطاتك، دي أسرع حاجة بتعلّي الدرجة.",
  "ابعد الموبايل عنك وأنت بتذاكر.",
  "اشرب مية وخد نفس، أنت قدّها.",
];

const host = document.getElementById("headerBulb");
const subtitle = document.querySelector(".header-subtitle");
const countdown = document.getElementById("finalsCountdown");

// The last value seen paints immediately; the database answer replaces it.
let settings = DEFAULT_COUNTDOWN;
try { settings = cleanCountdown(JSON.parse(localStorage.getItem(CACHE_KEY))) || settings; } catch { /* no cache */ }
let syncBulb = () => {};

function paintCountdown() {
  if (!countdown) return;
  const text = countdownText(settings);
  countdown.textContent = text;
  countdown.hidden = !text;
}

async function loadCountdown() {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/site_settings?key=eq.${COUNTDOWN_KEY}&select=value`, { headers: { apikey: SUPABASE_ANON_KEY } });
    if (!res.ok) return;
    const fresh = cleanCountdown((await res.json())[0]?.value);
    if (!fresh) return;
    settings = fresh;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(fresh)); } catch { /* storage blocked */ }
    paintCountdown();
    syncBulb();
  } catch { /* offline: keep what is shown */ }
}

paintCountdown();
if (countdown) loadCountdown();

const original = subtitle?.textContent;
let timer, last = -1;
function showMessage(text) {
  if (!subtitle) return;
  subtitle.textContent = text;
  clearTimeout(timer);
  timer = setTimeout(() => { subtitle.textContent = original; }, TIP_MS);
}

function showTip() {
  if (!subtitle) return;
  let i = Math.floor(Math.random() * (TIPS.length - 1));
  if (i >= last && last >= 0) i += 1; // never the same tip twice in a row
  last = i;
  showMessage(TIPS[i]);
}

async function start() {
  const root = document.documentElement;
  let bulb;
  try {
    bulb = await mountBulb(host, {
      interactive: true,
      onTap: showTip,
      onOverload: () => showMessage("فكرة عبقرية! اهدى شوية قبل ما اللمبة تتحرق! 💥"),
      onLongPress: () => showMessage("وضع التركيز: نفس عميق، ركّز في خطوة واحدة بس دلوقتي. ✨"),
    });
  } catch (error) {
    console.warn("Header bulb unavailable, keeping the icon:", error);
    return;
  }
  host.querySelector("img")?.remove();
  host.setAttribute("role", "button");
  host.tabIndex = 0;
  host.setAttribute("aria-label", "نصيحة للمذاكرة — اضغط أو اسحب للتدوير أو اضغط مطولًا لوضع التركيز");
  host.setAttribute("title", "اضغط، اسحب للتدوير، أو اضغط مطولًا لوضع التركيز");
  host.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    bulb.burst();
  });
  const sync = () => bulb.set({
    light: root.dataset.theme === "light",
    speed: 1, // also in High Performance Mode, on purpose
    // the bulb glows harder as the finals get close
    boost: countdownText(settings) ? Math.max(0, 1 - Math.max(daysUntil(settings.date), 0) / 30) : 0,
  });
  syncBulb = sync;
  sync();
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
}

if (host) {
  const idle = () => (window.requestIdleCallback ? requestIdleCallback(start, { timeout: 3000 }) : setTimeout(start, 300));
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}
