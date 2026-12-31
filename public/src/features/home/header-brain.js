// public/src/features/home/header-brain.js
// 3D brain in the home header: click effect, and a button that opens الباشـمبصمج.
import { mountBrain } from "./brain3d.js";

const TOUCH_BUTTON_MS = 5000;

const wrap = document.getElementById("headerBrain");
const model = wrap?.querySelector(".header-brain__model");
const openButton = wrap?.querySelector(".header-brain__open");

let brain, hideTimer;

function hideButton() {
  clearTimeout(hideTimer);
  wrap.classList.remove("is-open");
}

// Touch screens have no hover, so a tap shows the button for a few seconds.
function showButton() {
  clearTimeout(hideTimer);
  wrap.classList.add("is-open");
  hideTimer = setTimeout(hideButton, TOUCH_BUTTON_MS);
}

function press() {
  brain?.spark();
  if (window.matchMedia("(hover: none)").matches) showButton();
}

async function openAgent() {
  if (openButton.getAttribute("aria-busy") === "true") return;
  openButton.setAttribute("aria-busy", "true");
  try {
    // Set by the home bundle (index-entrypoint.js). Importing the agent from here
    // would load a second, unbundled copy of the app's modules.
    if (window.openHomeAgent) await window.openHomeAgent();
    else window.location.assign("/ai-agent");
    hideButton();
  } catch (error) {
    console.error("Could not open the AI agent:", error);
    window.location.assign("/ai-agent");
  } finally {
    openButton.removeAttribute("aria-busy");
  }
}

async function start() {
  const root = document.documentElement;
  try {
    brain = await mountBrain(model, {
      interactive: true,
      onTap: () => {
        if (window.matchMedia("(hover: none)").matches) showButton();
      },
      onOverload: () => showButton(),
      onLongPress: () => showButton(),
    });
  } catch (error) {
    console.warn("Header brain unavailable, keeping the icon:", error);
    return;
  }
  model.removeEventListener("click", press);
  model.setAttribute("title", "اضغط، اسحب للتدوير، أو اضغط مطولًا لفتح الباشــمبصمج");
  model.querySelector("img")?.remove();
  const sync = () => brain.set({
    light: root.dataset.theme === "light",
    speed: 1, // also in High Performance Mode, on purpose
  });
  sync();
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
}

if (model && openButton) {
  // Listeners go on first, so the button works even before (or without) WebGL.
  model.addEventListener("click", press);
  model.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    press();
  });
  openButton.addEventListener("click", openAgent);
  document.addEventListener("pointerdown", (e) => { if (!wrap.contains(e.target)) hideButton(); }, { passive: true });
  wrap.addEventListener("keydown", (e) => { if (e.key === "Escape") { hideButton(); document.activeElement?.blur(); } });

  const idle = () => (window.requestIdleCallback ? requestIdleCallback(start, { timeout: 3000 }) : setTimeout(start, 300));
  if (document.readyState === "complete") idle();
  else window.addEventListener("load", idle, { once: true });
}
