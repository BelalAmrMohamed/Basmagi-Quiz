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

// ── Chat: the question "types itself" word by word as the page is scrolled ──
// (words, not letters: splitting Arabic into single letters would break the joined shapes)
function splitTypeWords() {
  document.querySelectorAll("[data-type]").forEach((el) => {
    const words = el.textContent.trim().split(/\s+/);
    el.textContent = "";
    words.forEach((word, i) => {
      const span = document.createElement("span");
      span.className = "w";
      span.style.setProperty("--i", String(i));
      span.textContent = word;
      el.append(span);
      if (i < words.length - 1) el.append(" ");
    });
    el.style.setProperty("--n", String(words.length));
  });
}

// ── Step pager + keyboard: arrows jump between the steps of a pinned chapter (no wheel/scroll hijacking) ──
function initPagers() {
  document.querySelectorAll("[data-fx='pin'][data-steps]").forEach((el) => {
    const n = Number(el.dataset.steps);
    const stage = el.querySelector("[class$='-stage']");
    if (!n || !stage) return;
    const pager = document.createElement("div");
    pager.className = "ab-pager";
    pager.setAttribute("aria-hidden", "true");
    for (let i = 0; i < n; i++) { const dot = document.createElement("i"); dot.dataset.step = String(i); pager.append(dot); }
    stage.prepend(pager);
    stage.tabIndex = 0;
    stage.setAttribute("role", "group");
    stage.setAttribute("aria-label", "خطوات العرض: استخدم السهمين الأيمن والأيسر للتنقل بينها");
    stage.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const rtl = getComputedStyle(root).direction === "rtl";
      const delta = (e.key === "ArrowRight" ? 1 : -1) * (rtl ? -1 : 1);
      const cur = Math.min(n - 1, Math.floor(Number(el.__p || 0) * n * 0.999));
      const target = clamp(cur + delta, 0, n - 1);
      const top = el.getBoundingClientRect().top + window.scrollY;
      const span = el.offsetHeight - window.innerHeight;
      e.preventDefault();
      window.scrollTo({ top: top + span * ((target + 1) / n - 0.006), behavior: "instant" });
    });
  });
}

// ── Chat chapter: three scenes (tabs). Only the content changes; the 4 steps, the pager and --p stay the same ──
// On phones the feed scrolls up as the answer arrives: measure how far the active scene has to travel (not a scroll effect).
function measureFeeds() {
  document.querySelectorAll(".ab-win-feed").forEach((feed) => {
    const scene = feed.closest(".ab-scene");
    const last = feed.lastElementChild;
    if (!last || (scene && scene.hidden)) return;
    const pad = parseFloat(getComputedStyle(feed).paddingBottom) || 0;
    const need = last.offsetTop - feed.offsetTop + last.offsetHeight + pad - feed.clientHeight;
    feed.style.setProperty("--ab-sh", `${Math.max(0, Math.ceil(need))}px`);
  });
}
function initChatTabs() {
  // two tablists drive the same scenes: the bar above the window (phones, narrow windows) and the sidebar chats (desktop)
  const lists = [...document.querySelectorAll("[data-chat-tabs]")];
  const pin = document.querySelector(".ab-chat-pin");
  if (!lists.length || !pin) return;
  const all = lists.flatMap((l) => [...l.querySelectorAll("[role='tab']")]);
  const scenes = [...document.querySelectorAll(".ab-scene")];
  const keys = scenes.map((s) => s.dataset.scene);
  const select = (key, { focusIn = null, reset = true } = {}) => {
    all.forEach((t) => {
      const on = t.dataset.scene === key;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      t.classList.toggle("is-on", on);
    });
    scenes.forEach((s) => { s.hidden = s.dataset.scene !== key; });
    focusIn?.querySelector(`[role='tab'][data-scene='${key}']`)?.focus();
    // a new scene starts from its first step: back to the top of the pinned chapter
    if (reset) window.scrollTo({ top: pin.getBoundingClientRect().top + window.scrollY, behavior: "instant" });
    measureFeeds();
    schedule();
  };
  all.forEach((tab) => {
    tab.addEventListener("click", () => select(tab.dataset.scene));
    tab.addEventListener("keydown", (e) => {
      const list = tab.closest("[data-chat-tabs]");
      const vertical = list.getAttribute("aria-orientation") === "vertical";
      const i = keys.indexOf(tab.dataset.scene);
      const rtl = getComputedStyle(root).direction === "rtl";
      let n = -1;
      if (vertical && e.key === "ArrowUp") n = i - 1;
      else if (vertical && e.key === "ArrowDown") n = i + 1;
      else if (!vertical && e.key === "ArrowLeft") n = i + (rtl ? 1 : -1);
      else if (!vertical && e.key === "ArrowRight") n = i + (rtl ? -1 : 1);
      else if (e.key === "Home") n = 0;
      else if (e.key === "End") n = keys.length - 1;
      else return; // vertical lists leave Left/Right to the stage's own step keys
      e.preventDefault();
      e.stopPropagation(); // the stage's own arrow-key stepping must not also fire
      select(keys[(n + keys.length) % keys.length], { focusIn: list });
    });
  });
}

// ── Numbers count up from zero once, when they appear (time-based, not tied to scrolling) ──
function initCountUp() {
  const digits = "٠١٢٣٤٥٦٧٨٩";
  const toNumber = (s) => Number(s.replace(/[٠-٩]/g, (d) => String(digits.indexOf(d))).replace(/[,٬\s]/g, ""));
  const seen = new Set();
  const run = (el) => {
    const raw = el.textContent.trim();
    if (!/^[\d٠-٩][\d٠-٩,٬\s]*$/.test(raw) || el.__shown === raw && seen.has(el)) return;
    const target = toNumber(raw);
    if (!Number.isFinite(target) || target <= 0) return;
    seen.add(el);
    const locale = /[٠-٩]/.test(raw) ? "ar-EG" : "en-US";
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 1400);
      const text = k >= 1 ? raw : Math.round(target * (1 - Math.pow(1 - k, 3))).toLocaleString(locale);
      el.__shown = text;
      el.textContent = text;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  const visible = new Set();
  const io = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
    entries.forEach((e) => { if (e.isIntersecting) { visible.add(e.target); run(e.target); } else visible.delete(e.target); });
  }, { threshold: 0.4 }) : null;
  const mo = new MutationObserver((records) => records.forEach((r) => {
    const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
    if (!el || el.textContent === el.__shown) return; // our own write
    seen.delete(el);
    if (!io || visible.has(el)) run(el);
  }));
  document.querySelectorAll(".platform-stat-value").forEach((el) => {
    io?.observe(el);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    if (!io) run(el);
  });
}

// ── Progress engine ──────────────────────────────────────────────────────────
const fx = [...document.querySelectorAll("[data-fx]")];
const rail = document.querySelector(".ab-rail");
const topbar = document.querySelector(".ab-topbar");
const railLinks = rail ? [...rail.querySelectorAll("a[href^='#']")] : [];
const chapters = railLinks.map((a) => document.getElementById(a.getAttribute("href").slice(1))).filter(Boolean);
let queued = false;

function setSteps(el, p) {
  const n = Number(el.dataset.steps);
  if (!n) return;
  let active = Math.min(n - 1, Math.floor(p * n * 0.999));
  if (el.hasAttribute("data-finish") && p >= 0.94) active = n; // the last step ends as done, not stuck on "current"
  el.querySelectorAll("[data-step]").forEach((item) => {
    const i = Number(item.dataset.step);
    item.classList.toggle("is-on", i === active);
    item.classList.toggle("is-done", i < active);
  });
}

// Where the reader is, in chapters: 2.5 = halfway from the third dot to the fourth. The dots are evenly
// spaced while the chapters are not, so each gap of the line is filled by its own chapter's scroll distance.
function railPosition(vh, max) {
  const y = window.scrollY;
  const starts = chapters.map((c, i) => (i ? c.getBoundingClientRect().top + y - vh * 0.4 : 0));
  // the last chapters may be too short to reach 40% of the screen: pull them back so each stays reachable
  let limit = max;
  for (let i = starts.length - 1; i > 0; i--) {
    starts[i] = Math.min(starts[i], limit);
    limit = starts[i] - 40;
  }
  let i = 0;
  while (i < starts.length - 1 && y >= starts[i + 1] - 1) i++;
  if (i === starts.length - 1) return i;
  return i + clamp((y - starts[i]) / Math.max(starts[i + 1] - starts[i], 1));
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
    if (topbar) topbar.style.setProperty("--ab-rail", clamp(window.scrollY / max).toFixed(4));
    // one number drives both the line and the dots, so a dot lights exactly when the line reaches it
    const at = railPosition(vh, max);
    const gaps = Math.max(chapters.length - 1, 1);
    rail.style.setProperty("--rail", (at / gaps).toFixed(4));
    railLinks.forEach((a, i) => a.classList.toggle("is-on", i <= at + 0.001));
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
// A window that has a real screenshot for the current theme swaps its redrawn version for it.
function syncShots() {
  document.querySelectorAll(".ab-win").forEach((win) => {
    const has = [...win.querySelectorAll(".ab-shot.is-ready")].some((img) => getComputedStyle(img).display !== "none");
    win.classList.toggle("has-shot", has);
    win.closest("[data-fx]")?.classList.toggle("has-shot", has);
  });
}
function initScreenshots() {
  document.querySelectorAll(".ab-shot").forEach((img) => {
    const ok = () => { img.classList.add("is-ready"); syncShots(); };
    img.addEventListener("load", ok);
    img.addEventListener("error", () => { img.remove(); syncShots(); });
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
splitTypeWords();
initPagers();
initChatTabs();
initCountUp();
syncScheme();
initScreenshots();
measureLayers();
measureFeeds();
initReveal();
initRailLinks();

window.addEventListener("scroll", schedule, { passive: true });
const remeasure = () => { measureLayers(); measureFeeds(); schedule(); };
window.addEventListener("resize", remeasure);
window.addEventListener("load", remeasure);
document.fonts?.ready?.then(remeasure);
new MutationObserver(() => { syncScheme(); syncShots(); schedule(); }).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
schedule();
