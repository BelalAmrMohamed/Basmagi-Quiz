// =============================================================================
// public/src/features/about/about-journey.js
// The About page's own scroll engine. Deliberately small and deliberately NOT a "smooth
// scroll" library:
//   * nothing intercepts the wheel / touch / keyboard, and scrolling is never eased or delayed;
//   * for every chapter marked data-fx the engine measures the real scroll position and writes
//     one number, --p (0..1), on that element. about.css turns --p into transforms 1:1, so the page
//     moves exactly as far as the user has scrolled, the way a native page does.
// data-fx modes:   leave    0 -> 1 while the element scrolls out through the top
//                  through  0 -> 1 from entering at the bottom to leaving at the top
//                  read     0 -> 1 while the element arrives into the reading area
//                  pin      0 -> 1 across a tall element holding a position: sticky stage
// It runs in High-Performance Mode too: the page is exempt from the global motion kill-switch.
// =============================================================================

const root = document.documentElement;
const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

const MODES = {
  leave: (r) => -r.top / Math.max(r.height, 1),
  through: (r, vh) => (vh - r.top) / (vh + r.height),
  read: (r, vh) => (vh * 0.85 - r.top) / (vh * 0.65),
  pin: (r, vh) => -r.top / Math.max(r.height - vh, 1),
};

// ── Words that light up as the problem statement is read ─────────────────────
function splitFocusWords() {
  document.querySelectorAll("[data-words]").forEach((scope) => {
    let index = 0;
    scope.querySelectorAll(".ab-focus").forEach((p) => {
      const words = p.textContent.trim().split(/\s+/);
      p.textContent = "";
      words.forEach((word, i) => {
        const span = document.createElement("span");
        span.className = "w";
        span.style.setProperty("--i", String(index++));
        span.textContent = word;
        p.append(span);
        if (i < words.length - 1) p.append(" ");
      });
    });
    scope.style.setProperty("--n", String(index));
  });
}

// ── Progress engine ──────────────────────────────────────────────────────────
const fx = [...document.querySelectorAll("[data-fx]")];
const rail = document.querySelector(".ab-rail");
const railLinks = rail ? [...rail.querySelectorAll("a[href^='#']")] : [];
const chapters = railLinks.map((a) => document.getElementById(a.getAttribute("href").slice(1))).filter(Boolean);
let queued = false;

function setSteps(el, p) {
  const n = Number(el.dataset.steps);
  if (!n) return;
  const active = Math.min(n - 1, Math.floor(p * n * 0.999));
  el.querySelectorAll("[data-step]").forEach((item) => {
    const i = Number(item.dataset.step);
    item.classList.toggle("is-on", i === active);
    item.classList.toggle("is-done", i < active);
  });
}

function update() {
  queued = false;
  const vh = window.innerHeight;
  for (const el of fx) {
    const r = el.getBoundingClientRect();
    if (r.bottom < -vh || r.top > vh * 2) continue; // far away: keep the last value
    const mode = MODES[el.dataset.fx] || MODES.through;
    const p = clamp(mode(r, vh));
    const text = p.toFixed(4);
    if (el.__p !== text) {
      el.__p = text;
      el.style.setProperty("--p", text);
      setSteps(el, p);
    }
  }
  if (rail) {
    const max = Math.max(root.scrollHeight - vh, 1);
    rail.style.setProperty("--rail", clamp(window.scrollY / max).toFixed(4));
    let current = -1;
    chapters.forEach((c, i) => { if (c.getBoundingClientRect().top <= vh * 0.4) current = i; });
    railLinks.forEach((a, i) => a.classList.toggle("is-on", i <= current));
  }
}
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };

// ── One-shot reveal for the number cards ─────────────────────────────────────
function initReveal() {
  const items = [...document.querySelectorAll(".ab-rise")];
  if (!("IntersectionObserver" in window)) { items.forEach((i) => i.classList.add("is-in")); return; }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); } });
  }, { rootMargin: "0px 0px -10% 0px" });
  items.forEach((i) => io.observe(i));
}

// ── Real screenshots: shown only when the file exists, matched to the theme's color-scheme ──
function syncScheme() {
  const scheme = getComputedStyle(root).colorScheme || "";
  root.dataset.abScheme = /dark/.test(scheme) ? "dark" : "light";
}
function initScreenshots() {
  document.querySelectorAll(".ab-shot").forEach((img) => {
    const ok = () => img.classList.add("is-ready");
    img.addEventListener("load", ok);
    img.addEventListener("error", () => img.remove());
    if (img.complete) { if (img.naturalWidth > 0) ok(); else img.remove(); }
  });
}

// Each layer of the build stack starts on top of the first one: measure how far it has to travel.
function measureLayers() {
  const layers = [...document.querySelectorAll(".ab-layer")];
  if (!layers.length) return;
  layers.forEach((l) => l.style.removeProperty("--dy"));
  const top = layers[0].offsetTop;
  layers.forEach((l) => l.style.setProperty("--dy", `${top - l.offsetTop}px`));
}

function initRailLinks() {
  railLinks.forEach((a) => a.addEventListener("click", (e) => {
    const target = document.getElementById(a.getAttribute("href").slice(1));
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    history.replaceState(null, "", a.getAttribute("href"));
  }));
}

splitFocusWords();
syncScheme();
initScreenshots();
measureLayers();
initReveal();
initRailLinks();

window.addEventListener("scroll", schedule, { passive: true });
const remeasure = () => { measureLayers(); schedule(); };
window.addEventListener("resize", remeasure);
window.addEventListener("load", remeasure);
document.fonts?.ready?.then(remeasure);
new MutationObserver(() => { syncScheme(); schedule(); }).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
schedule();
