// =============================================================================
// public/src/features/about/about-mind.js
// The «سؤال وعقل» chapter: the home header's 3D bulb and brain. about-journey.js
// writes --p on the chapter and about-mind.css moves the two hosts; this file only
// mounts the models (when the chapter gets close) and turns --p into rotation,
// glow and the effects that fire when each step is reached.
// =============================================================================
import { mountBulb } from "../home/bulb3d.js";
import { mountBrain } from "../home/brain3d.js";

const root = document.documentElement;
const chapter = document.getElementById("ch-mind");
const bulbHost = document.getElementById("abMindBulb");
const brainHost = document.getElementById("abMindBrain");

let bulb, brain, queued = false, step = 0;

const clamp = (n) => Math.min(1, Math.max(0, n));

function drive() {
  queued = false;
  const p = Number(chapter.style.getPropertyValue("--p")) || 0;
  const arrive = clamp((p - 0.14) * 3.6);
  const meet = clamp((p - 0.62) * 4);
  // each makes one full turn on its way in, then they face each other
  bulb?.set({ yaw: arrive * Math.PI * 2 + meet * 0.45, glow: 0.6 + arrive * 0.4 + meet * 0.8 });
  brain?.set({ yaw: -arrive * Math.PI * 2 - meet * 0.45 });
  const next = meet >= 0.5 ? 2 : arrive >= 0.5 ? 1 : 0;
  if (next > step) {
    if (next === 1) brain?.spark();
    else { bulb?.burst(); brain?.spark(); }
  }
  step = next;
}
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(drive); } };

function press(host, effect) {
  host.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    effect();
  });
}

async function mount() {
  const theme = () => ({ light: root.dataset.theme === "light" });
  // follow: false — the scroll position turns them here, not the cursor
  const base = { ...theme(), follow: false };
  const add = async (host, make) => {
    try {
      const model = await make();
      host.querySelector("img")?.remove();
      return model;
    } catch (error) {
      console.warn("About 3D model unavailable, keeping the icon:", error);
      return null;
    }
  };
  [bulb, brain] = await Promise.all([
    add(bulbHost, () => mountBulb(bulbHost, { ...base, onTap: () => bulb?.burst() })),
    add(brainHost, () => mountBrain(brainHost, base)),
  ]);
  brainHost.addEventListener("click", () => brain?.spark());
  press(bulbHost, () => bulb?.burst());
  press(brainHost, () => brain?.spark());
  new MutationObserver(() => { bulb?.set(theme()); brain?.set(theme()); })
    .observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("scroll", schedule, { passive: true });
  schedule();
}

if (chapter && bulbHost && brainHost) {
  if (!("IntersectionObserver" in window)) mount();
  else {
    const io = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting) return;
      io.disconnect();
      mount();
    }, { rootMargin: "100% 0px" });
    io.observe(chapter);
  }
}
