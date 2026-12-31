// =============================================================================
// public/src/features/home/youtube-study-pane.js
// The body of both YouTube windows: the player on a lit stage, the course ribbon,
// the controls, and a side column (lectures / notes / description). A single
// video is the same pane without the ribbon and the lecture list.
// Plays through YouTube's privacy-enhanced embed.
// =============================================================================

import { formatDurationSeconds, isAllowedThumbnailUrl } from "../../shared/youtube-rules.js";
import { buildPlayerSrc } from "./youtube-embed.js";
import { trackIframe, resumeFor } from "./youtube-player-bridge.js";
import { attachSplit } from "./youtube-split.js";
import { fetchVideoDetails } from "./youtube-library.js";
import { mapDetailsForInfo, readListHidden, writeListHidden } from "./youtube-window-utils.js";
import { PROGRESS_EVENT, readProgress, saveListPosition, saveWatched, readAutoplay, writeAutoplay } from "./youtube-progress-store.js";
import { isWatched, progressPercent, lastPlayedIndex } from "./youtube-progress.js";
import { filterPlaylistItems, shouldShowSearch } from "./youtube-playlist-helpers.js";
import { courseStats, formatStudyTime, parseChapters, updateSeen, clearFresh } from "./youtube-course-model.js";
import { readSeen, writeSeen } from "./youtube-study-store.js";
import {
  el, button, setButton, ICONS, createRibbon, createTabs, createChapters, renderDescription, createNotesPanel,
} from "./youtube-study-parts.js";

const IFRAME_ALLOW = "accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
const UP_NEXT_SECONDS = 5;
const isPhone = () => Boolean(globalThis.matchMedia?.("(max-width: 640px)").matches);

const lectures = (n) => (n === 1 ? "محاضرة واحدة" : n === 2 ? "محاضرتان" : n <= 10 ? `${n} محاضرات` : `${n} محاضرة`);

function ago(iso) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 2) return "الآن";
  const format = new Intl.RelativeTimeFormat("ar-EG", { numeric: "auto" });
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 60 * 24) return format.format(-Math.round(minutes / 60), "hour");
  return format.format(-Math.round(minutes / 1440), "day");
}

function publishedOn(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" });
}

/**
 * @param {object} options
 * @param {{videoId,title,durationSeconds?,thumbnailUrl?}[]} options.items  at least one playable video
 * @param {boolean} [options.playlist]   show the ribbon and the lecture list
 * @param {string} [options.playlistId]
 * @param {string} [options.title]       list title (used when notes are copied)
 * @param {{publishedAt?:string, description?:string}} [options.info] known details of a single video
 * @param {(force:boolean) => Promise<object>} [options.sync] loads the current list from YouTube
 * @param {(result:object) => void} [options.onSync]
 * @returns {HTMLElement} with `.attach(windowEl)` and `.dispose()`
 */
export function buildStudyPane({ items: initialItems, playlist = false, playlistId = "", title = "", info, sync, onSync }) {
  let items = initialItems;
  let index = 0;
  let fresh = new Set();
  let filter = "all";
  let autoplay = readAutoplay();
  let disposed = false;
  let detailsTimer = 0;
  let upNextTimer = 0;
  const details = new Map();
  if (info && items.length === 1) details.set(items[0].videoId, info);

  const pane = el("div", `ytw-playlist${playlist ? " is-course" : ""}`);
  const main = el("div", "ytw-split-main");
  const side = el("aside", "ytw-split-list");
  side.setAttribute("aria-label", playlist ? "المحاضرات والملاحظات" : "الملاحظات والوصف");

  // ── Stage ─────────────────────────────────────────────────────────────────
  const stage = el("div", "ytw-stage");
  const glow = el("img", "ytw-glow");
  glow.alt = "";
  glow.setAttribute("aria-hidden", "true");
  glow.referrerPolicy = "no-referrer";
  const frame = el("div", "yt-embed ytw-video");
  const iframe = document.createElement("iframe");
  iframe.referrerPolicy = "strict-origin-when-cross-origin";
  iframe.allow = IFRAME_ALLOW;
  iframe.allowFullscreen = true;
  const upNext = el("div", "ytw-upnext");
  upNext.hidden = true;
  frame.append(iframe, upNext);
  stage.append(glow, frame);

  // ── Title and controls ────────────────────────────────────────────────────
  const heading = el("div", "ytw-current");
  const currentTitle = el("h3", "ytw-current-title");
  currentTitle.dir = "auto";
  const facts = el("p", "ytw-current-facts");
  heading.append(currentTitle, facts);

  const nav = el("div", "ytw-nav");
  const prevBtn = button("ytw-action ytw-prev", ICONS.prev, "السابق");
  const nextBtn = button("ytw-action ytw-next", ICONS.next, "التالي");
  const watchedBtn = button("ytw-action ytw-watched-btn", ICONS.check, "تمت المشاهدة");
  const noteBtn = button("ytw-action", ICONS.note, "ملاحظة");
  noteBtn.setAttribute("aria-keyshortcuts", "M");
  const autoBtn = el("button", "ytw-switch");
  autoBtn.type = "button";
  autoBtn.setAttribute("role", "switch");
  autoBtn.setAttribute("aria-label", "تشغيل المحاضرة التالية تلقائياً عند الانتهاء");
  autoBtn.append(el("span", "ytw-switch-knob"), el("span", "ytw-label", "تلقائي"));
  const panelBtn = button("ytw-action ytw-panel-toggle", ICONS.panel, "اللوحة الجانبية");
  panelBtn.setAttribute("aria-keyshortcuts", "L");
  if (playlist) nav.append(prevBtn, nextBtn, watchedBtn, noteBtn, autoBtn, panelBtn);
  else nav.append(watchedBtn, noteBtn, panelBtn);

  const chapters = createChapters((t) => tracker.seek(t));
  const ribbon = createRibbon((i) => show(i, true));
  main.append(stage);
  if (playlist) main.append(ribbon.el);
  main.append(heading, nav, chapters.el);

  // ── Side: lectures ────────────────────────────────────────────────────────
  const lectureView = el("div", "ytw-list-view");
  const summary = el("div", "ytw-summary");
  const ring = el("div", "ytw-ring");
  ring.setAttribute("aria-hidden", "true");
  const ringValue = el("span", "");
  ring.append(ringValue);
  const summaryText = el("div", "ytw-summary-text");
  const summaryMain = el("p", "ytw-summary-main");
  const summarySub = el("p", "ytw-hint");
  summaryText.append(summaryMain, summarySub);
  summary.append(ring, summaryText);

  const syncRow = el("div", "ytw-sync");
  syncRow.hidden = !sync;
  const syncText = el("p", "ytw-hint");
  syncText.setAttribute("role", "status");
  const syncBtn = el("button", "ytw-iconbtn");
  syncBtn.type = "button";
  syncBtn.innerHTML = ICONS.sync;
  syncBtn.setAttribute("aria-label", "تحقّق من وجود فيديوهات جديدة");
  syncBtn.title = "تحقّق من وجود فيديوهات جديدة";
  syncRow.append(syncText, syncBtn);

  const tools = el("div", "ytw-list-tools");
  const searchBox = el("input", "ytw-search");
  searchBox.type = "search";
  searchBox.placeholder = "بحث في القائمة";
  searchBox.setAttribute("aria-label", "بحث في عناوين القائمة");
  searchBox.autocomplete = "off";
  const filters = el("div", "ytw-filters");
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "تصفية المحاضرات");
  const filterBtns = [["all", "الكل"], ["left", "المتبقية"], ["new", "الجديدة"]].map(([id, label]) => {
    const b = el("button", "ytw-filter", label);
    b.type = "button";
    b.dataset.filter = id;
    b.addEventListener("click", () => { filter = id; applyFilter(); });
    filters.append(b);
    return b;
  });
  tools.append(searchBox, filters);
  const none = el("p", "ytw-empty ytw-search-none");
  none.setAttribute("role", "status");
  none.hidden = true;
  const list = el("ol", "ytw-list");
  list.setAttribute("aria-label", "فيديوهات القائمة");
  lectureView.append(summary, syncRow, tools, none, list);
  let rows = [];

  function buildRows() {
    rows = items.map((it, i) => {
      const li = el("li");
      li.dataset.idx = String(i);
      const row = el("button", "ytw-row");
      row.type = "button";
      const thumb = el("span", "ytw-thumb");
      if (isAllowedThumbnailUrl(it.thumbnailUrl)) {
        const img = el("img", "");
        img.width = 112;
        img.height = 63;
        img.src = it.thumbnailUrl;
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.referrerPolicy = "no-referrer";
        thumb.append(img);
      }
      const duration = formatDurationSeconds(it.durationSeconds);
      if (duration) thumb.append(el("span", "ytw-duration", duration));
      const bars = el("span", "ytw-eq");
      bars.append(el("i"), el("i"), el("i"));
      thumb.append(bars, el("span", "ytw-thumb-progress"));
      const text = el("span", "ytw-row-info");
      const name = el("span", "ytw-row-title", it.title);
      name.dir = "auto";
      const meta = el("span", "ytw-row-meta");
      meta.append(el("span", "ytw-row-num", String(i + 1)), el("span", "ytw-row-state"));
      text.append(name, meta);
      row.append(thumb, text);
      row.addEventListener("click", () => show(i, true));
      li.append(row);
      return row;
    });
    list.replaceChildren(...rows.map((r) => r.parentElement));
    searchBox.hidden = !shouldShowSearch(items.length);
    tools.hidden = items.length < 2;
    ribbon.setItems(items);
  }

  function applyFilter() {
    if (filter === "new" && !fresh.size) filter = "all";
    const hits = new Set(filterPlaylistItems(items, searchBox.hidden ? "" : searchBox.value));
    const progress = readProgress();
    let visible = 0;
    rows.forEach((row, i) => {
      const id = items[i].videoId;
      const keep = hits.has(i)
        && (filter !== "left" || !isWatched(progress[id]))
        && (filter !== "new" || fresh.has(id));
      row.parentElement.hidden = !keep;
      if (keep) visible++;
    });
    for (const b of filterBtns) {
      b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
      if (b.dataset.filter === "new") b.hidden = !fresh.size;
    }
    none.hidden = visible > 0;
    none.textContent = filter === "left" && !searchBox.value ? "أنهيت كل المحاضرات. أحسنت!" : "لا توجد نتائج مطابقة.";
  }
  searchBox.addEventListener("input", applyFilter);
  searchBox.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchBox.value) { e.preventDefault(); e.stopPropagation(); searchBox.value = ""; applyFilter(); }
  });

  /** Everything that depends on watch progress. */
  function paintProgress() {
    const progress = readProgress();
    const current = items[index];
    const done = isWatched(progress[current.videoId]);
    watchedBtn.classList.toggle("is-on", done);
    watchedBtn.setAttribute("aria-pressed", String(done));
    if (!playlist) return;
    ribbon.update(index, progress);
    rows.forEach((row, i) => {
      const it = items[i];
      const entry = progress[it.videoId];
      const watched = isWatched(entry);
      const percent = watched ? 100 : progressPercent(entry);
      const state = watched ? "تمت" : fresh.has(it.videoId) ? "جديدة" : i === index ? "تشاهدها الآن" : percent ? `${percent}٪` : "";
      row.classList.toggle("is-done", watched);
      row.classList.toggle("is-new", !watched && fresh.has(it.videoId));
      row.style.setProperty("--p", `${percent}%`);
      row.querySelector(".ytw-row-state").textContent = state;
      row.setAttribute("aria-label", `${i + 1}. ${it.title}${state ? `، ${state}` : ""}`);
      if (i === index) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
    const stats = courseStats(items, progress);
    ring.style.setProperty("--p", String(stats.percent));
    ringValue.textContent = `${stats.percent}٪`;
    summaryMain.textContent = `أنهيت ${stats.watched} من ${stats.total}`;
    summarySub.textContent = stats.watched === stats.total
      ? "اكتملت القائمة"
      : stats.totalSeconds ? `باقي ${formatStudyTime(stats.remainingSeconds)} من المشاهدة` : `باقي ${lectures(stats.total - stats.watched)}`;
  }

  // ── Side: description and notes ───────────────────────────────────────────
  const descView = el("div", "ytw-desc-view");
  const notes = createNotesPanel({
    video: () => items[index],
    time: () => tracker.time(),
    seek: (t) => tracker.seek(t),
    allVideos: () => items,
    heading: () => title || items[index].title,
    onCount: (n) => tabs.setCount("notes", n),
  });

  function paintDetails() {
    const it = items[index];
    const known = details.get(it.videoId);
    facts.replaceChildren();
    if (playlist) facts.append(el("span", "ytw-counter", `المحاضرة ${index + 1} من ${items.length}`));
    const duration = formatDurationSeconds(it.durationSeconds);
    if (duration) facts.append(el("span", "", duration));
    const date = publishedOn(known?.publishedAt);
    if (date) facts.append(el("span", "", `نُشرت ${date}`));
    chapters.set(known ? parseChapters(known.description, it.durationSeconds) : []);
    chapters.setTime(tracker.time());
    descView.replaceChildren(known
      ? renderDescription(known.description, (t) => tracker.seek(t))
      : el("p", "ytw-hint", "جارٍ تحميل الوصف…"));
  }

  /** Details load on demand (they carry the chapters); skipping quickly asks once, for the last one. */
  function loadDetails() {
    clearTimeout(detailsTimer);
    const { videoId } = items[index];
    if (details.has(videoId)) return;
    detailsTimer = setTimeout(async () => {
      try {
        const data = (await fetchVideoDetails([videoId])).get(videoId);
        details.set(videoId, mapDetailsForInfo(data));
        if (!disposed && items[index].videoId === videoId) paintDetails();
      } catch {
        if (!disposed && items[index].videoId === videoId) descView.replaceChildren(el("p", "ytw-hint", "تعذّر تحميل الوصف."));
      }
    }, 450);
  }

  const tabs = createTabs([
    ...(playlist ? [{ id: "lectures", label: "المحاضرات", panel: lectureView }] : []),
    ...(playlist ? [] : [{ id: "desc", label: "الوصف", panel: descView }]),
    { id: "notes", label: "ملاحظاتي", panel: notes.el },
    ...(playlist ? [{ id: "desc", label: "الوصف", panel: descView }] : []),
  ]);
  side.append(tabs.el);

  // ── Player ────────────────────────────────────────────────────────────────
  function cancelUpNext() {
    clearInterval(upNextTimer);
    upNext.hidden = true;
    upNext.replaceChildren();
  }

  function offerUpNext() {
    cancelUpNext();
    const target = items[index + 1];
    let left = UP_NEXT_SECONDS;
    const count = el("p", "ytw-upnext-count");
    const paint = () => { count.textContent = `المحاضرة التالية خلال ${left}`; };
    const name = el("p", "ytw-upnext-title", target.title);
    name.dir = "auto";
    const go = button("ytw-btn-solid", ICONS.play, "شغّلها الآن");
    const stay = el("button", "ytw-chipbtn", "إلغاء");
    stay.type = "button";
    go.addEventListener("click", () => show(index + 1, true));
    stay.addEventListener("click", cancelUpNext);
    const actions = el("div", "ytw-upnext-actions");
    actions.append(go, stay);
    paint();
    upNext.append(count, name, actions);
    upNext.hidden = false;
    upNextTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) show(index + 1, true);
      else paint();
    }, 1000);
  }

  const tracker = trackIframe(iframe, {
    onPlay: (id) => {
      const n = items.findIndex((x) => x.videoId === id);
      if (n >= 0 && playlistId) saveListPosition(playlistId, { videoId: id, index: n, count: items.length });
    },
    onEnd: () => { if (autoplay && index < items.length - 1) offerUpNext(); },
    onTime: (t) => { chapters.setTime(t); notes.tick(); },
    onState: (playing) => {
      pane.classList.toggle("is-playing", playing);
      if (playing) cancelUpNext();
    },
  });

  function show(i, userAction = false) {
    cancelUpNext();
    index = Math.min(Math.max(i, 0), items.length - 1);
    const it = items[index];
    iframe.src = buildPlayerSrc(it.videoId, { start: resumeFor(it.videoId), autoplay: userAction, origin: window.location.origin });
    tracker.setVideo(it.videoId);
    iframe.title = it.title;
    currentTitle.textContent = it.title;
    const art = isAllowedThumbnailUrl(it.thumbnailUrl) ? it.thumbnailUrl : `https://i.ytimg.com/vi/${encodeURIComponent(it.videoId)}/mqdefault.jpg`;
    if (glow.getAttribute("src") !== art) glow.src = art;
    prevBtn.disabled = index === 0;
    nextBtn.disabled = index === items.length - 1;
    if (userAction && fresh.has(it.videoId)) {
      fresh.delete(it.videoId);
      writeSeen(clearFresh(readSeen(), playlistId, it.videoId));
      applyFilter();
    }
    notes.refresh();
    paintDetails();
    loadDetails();
    paintProgress();
    revealRow();
  }

  /** Keeps the playing row in view by scrolling the list only. */
  function revealRow() {
    const row = rows[index];
    if (!row || isPhone() || !list.isConnected || !row.offsetParent) return;
    const box = list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom) list.scrollTop += r.top - box.top - (box.height - r.height) / 2;
  }

  prevBtn.addEventListener("click", () => show(index - 1, true));
  nextBtn.addEventListener("click", () => show(index + 1, true));
  watchedBtn.addEventListener("click", () => {
    const it = items[index];
    saveWatched(it.videoId, !isWatched(readProgress()[it.videoId]), it.durationSeconds || 0);
    paintProgress(); // also when storage is blocked and no event arrives
    if (playlist) applyFilter();
  });
  const syncAuto = () => autoBtn.setAttribute("aria-checked", String(autoplay));
  autoBtn.addEventListener("click", () => {
    autoplay = !autoplay;
    writeAutoplay(autoplay);
    syncAuto();
    if (!autoplay) cancelUpNext();
  });
  syncAuto();

  // ── Side column: hide / show (the iframe is never touched, playback goes on) ──
  // On a phone the column sits under the video in the normal flow, so it starts visible.
  let sideHidden = isPhone() ? false : readListHidden();
  const split = attachSplit(pane, main, side);
  function setSideHidden(hide, persist = true) {
    sideHidden = hide;
    if (hide) split.hide();
    else split.show();
    panelBtn.setAttribute("aria-expanded", String(!hide));
    panelBtn.classList.toggle("is-on", !hide);
    if (persist) writeListHidden(hide);
  }
  panelBtn.addEventListener("click", () => setSideHidden(!sideHidden));
  function writeNote() {
    if (sideHidden) setSideHidden(false);
    tabs.select("notes");
    notes.focus();
  }
  noteBtn.addEventListener("click", writeNote);

  const onKey = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof Element && e.target.closest("input, textarea, select")) return;
    const action = {
      KeyL: () => setSideHidden(!sideHidden),
      KeyM: writeNote,
      KeyN: playlist && !nextBtn.disabled ? () => show(index + 1, true) : null,
      KeyP: playlist && !prevBtn.disabled ? () => show(index - 1, true) : null,
    }[e.code];
    if (!action) return;
    e.preventDefault();
    action();
  };

  // ── Keeping the list in step with YouTube ─────────────────────────────────
  function markFresh() {
    if (!playlistId) return;
    const seen = updateSeen(readSeen(), playlistId, items.map((it) => it.videoId));
    writeSeen(seen.store);
    fresh = seen.fresh;
  }

  /** Swaps in a newer list without restarting the video that is playing. */
  function setItems(next) {
    const playing = items[index].videoId;
    items = next;
    markFresh();
    buildRows();
    const at = items.findIndex((it) => it.videoId === playing);
    if (at < 0) return show(Math.min(index, items.length - 1));
    index = at;
    prevBtn.disabled = index === 0;
    nextBtn.disabled = index === items.length - 1;
    applyFilter();
    paintDetails();
    paintProgress();
  }

  async function runSync(force) {
    if (!sync || syncBtn.disabled) return;
    syncBtn.disabled = true;
    syncRow.classList.add("is-busy");
    syncText.textContent = "يتحقق من يوتيوب…";
    try {
      const result = await sync(force);
      if (disposed) return;
      const next = (result.items || []).filter((it) => it?.videoId);
      const signature = (l) => l.map((it) => `${it.videoId}:${it.title}`).join("|");
      const before = new Set(items.map((it) => it.videoId));
      const added = next.filter((it) => !before.has(it.videoId)).length;
      if (next.length && signature(next) !== signature(items)) {
        setItems(next);
        onSync?.({ itemCount: next.length, totalCount: result.totalCount, partial: result.partial });
      }
      syncText.textContent = added
        ? `أُضيفت ${lectures(added)} من يوتيوب`
        : result.syncedAt ? `القائمة محدّثة، آخر تحقق ${ago(result.syncedAt)}` : "القائمة محدّثة";
    } catch {
      if (!disposed) syncText.textContent = "تعذّر التحقق من يوتيوب الآن";
    } finally {
      syncBtn.disabled = false;
      syncRow.classList.remove("is-busy");
    }
  }
  syncBtn.addEventListener("click", () => { void runSync(true); });

  // ── Start ─────────────────────────────────────────────────────────────────
  const onProgress = () => paintProgress();
  window.addEventListener(PROGRESS_EVENT, onProgress);
  pane.append(main);
  setSideHidden(sideHidden, false);
  if (playlist) {
    markFresh();
    buildRows();
    applyFilter();
  }
  show(playlist ? Math.max(0, lastPlayedIndex(readProgress(), playlistId, items)) : 0);

  let windowEl = null;
  /** Called once the window exists: keyboard shortcuts, first scroll, first sync. */
  pane.attach = (win) => {
    if (windowEl) return;
    windowEl = win;
    win.addEventListener("keydown", onKey);
    requestAnimationFrame(revealRow);
    void runSync(false);
  };
  pane.dispose = () => {
    disposed = true;
    clearTimeout(detailsTimer);
    cancelUpNext();
    windowEl?.removeEventListener("keydown", onKey);
    window.removeEventListener(PROGRESS_EVENT, onProgress);
    tracker.dispose();
  };
  return pane;
}
