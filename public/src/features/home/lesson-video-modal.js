// Admin dialog "إضافة فيديو يوتيوب" (action=set-lesson-video).
// Opens at once (nothing is awaited before it shows), lists the latest uploads of the
// platform channel and also accepts any pasted YouTube link. Styles: youtube-video-modal.css.
import { showNotification } from "../../components/notifications/notifications.js";
import { parseYoutubeInput, isAllowedThumbnailUrl } from "../../shared/youtube-rules.js";
import { BASMAGI_CHANNEL } from "../../shared/youtube-channel.js";
import { ytApi } from "./youtube-library.js";
import { suggestVideoForLesson } from "../../shared/lesson-video-match.js";

const ALT = "فيديو شرح الدرس"; // keep equal to LESSON_VIDEO_ALT in api/_lessonVideo.js

/** Checkbox state of a stored lesson row. Exported for tests. */
export function lessonVideoState(lesson) {
  const sections = lesson?.content?.sections || [];
  const visible = sections.filter((s) => !s.defaultHidden);
  const pool = visible.length ? visible : sections;
  const first = pool[0]?.blocks?.[0];
  const lastBlocks = pool[pool.length - 1]?.blocks || [];
  const last = lastBlocks[lastBlocks.length - 1];
  const ours = (b) => b?.type === "media" && b.alt === ALT;
  const url = lesson?.youtube_url || (ours(first) && first.url) || (ours(last) && last.url) || "";
  return { url, info: Boolean(lesson?.youtube_url) || !url, top: ours(first), bottom: ours(last) };
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

function thumb(url) {
  const wrap = el("div", "yt-row__thumb");
  if (isAllowedThumbnailUrl(url)) {
    const img = el("img");
    Object.assign(img, { src: url, alt: "", width: 160, height: 90, loading: "lazy", decoding: "async", referrerPolicy: "no-referrer" });
    wrap.append(img);
  } else wrap.append(el("span", "yt-thumb-fallback", "▶"));
  return wrap;
}

const formatDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("ar-EG", { dateStyle: "medium" });
};

let active = null;

/**
 * @param {{lessonId: string, title?: string, postAdminAction: Function, onSaved?: Function}} options
 */
export function openLessonVideoModal({ lessonId, title = "", postAdminAction, onSaved }) {
  if (active) return;
  const returnFocus = document.activeElement;
  const overlay = el("div", "yt-modal-overlay");
  const dialog = el("div", "yt-modal lesson-video-modal");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "lesson-video-title");
  overlay.append(dialog);

  const heading = el("div", "yt-modal__heading");
  const titles = el("div");
  const h2 = el("h2", "yt-modal__title", "فيديو يوتيوب للدرس");
  h2.id = "lesson-video-title";
  titles.append(h2, el("p", "yt-row__meta", title));
  heading.append(titles);
  const closeBtn = el("button", "yt-modal__close", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "إغلاق");
  const header = el("header", "yt-modal__header");
  header.append(heading, closeBtn);

  const current = el("div", "lesson-video-current");
  current.hidden = true;
  const tabs = el("div", "yt-modal__tabs");
  tabs.setAttribute("role", "tablist");
  const tabChannel = el("button", "yt-tab is-active", "أحدث فيديوهات القناة");
  const tabUrl = el("button", "yt-tab", "لصق رابط");
  for (const t of [tabChannel, tabUrl]) { t.type = "button"; t.setAttribute("role", "tab"); }
  tabs.append(tabChannel, tabUrl);
  const status = el("div", "yt-modal__status");
  status.setAttribute("role", "status");
  const body = el("div", "yt-modal__body");

  const places = el("fieldset", "lesson-video-places");
  places.append(el("legend", "", "مكان ظهور الفيديو"));
  const placesGrid = el("div", "lesson-video-places__grid");
  const boxes = {};
  for (const [key, label] of [["info", "في معلومات الدرس"], ["top", "أعلى الدرس"], ["bottom", "أسفل الدرس"]]) {
    const row = el("label", "lesson-video-check");
    const input = el("input");
    input.type = "checkbox";
    input.checked = key === "info";
    boxes[key] = input;
    row.append(input, el("span", "", label));
    placesGrid.append(row);
  }
  places.append(placesGrid);
  const actions = el("div", "yt-actions lesson-video-actions");
  const saveBtn = el("button", "yt-btn yt-btn--primary", "حفظ");
  const cancelBtn = el("button", "yt-btn yt-btn--ghost", "إلغاء");
  const removeBtn = el("button", "yt-btn yt-btn--ghost lesson-video-remove", "إزالة الفيديو");
  for (const b of [saveBtn, cancelBtn, removeBtn]) b.type = "button";
  removeBtn.hidden = true;
  actions.append(saveBtn, cancelBtn, removeBtn);
  dialog.append(header, current, tabs, status, body, places, actions);
  document.body.append(overlay);
  active = overlay;

  let mode = "channel";
  let selected = null; // { videoId, title, thumbnailUrl }
  let ready = false;   // the lesson's current state has loaded
  let settled = false; // the load finished, successfully or not
  let loadError = "";  // stays visible: without the current state Save is off
  let busy = false;
  let channelState = null; // { items, next, uploads, error }
  let suggested = null;    // upload whose title matches the lesson title
  let hasCurrent = false;

  const setStatus = (msg, kind = "info") => {
    status.textContent = msg || loadError;
    status.dataset.kind = !msg && loadError ? "error" : kind;
  };
  const syncCheckedStyles = () => {
    Object.values(boxes).forEach((b) => b.closest(".lesson-video-check")?.classList.toggle("is-checked", b.checked));
  };
  const sync = () => {
    const anyBox = Object.values(boxes).some((b) => b.checked);
    saveBtn.disabled = busy || !ready || !selected || !anyBox;
    saveBtn.textContent = busy ? "جارٍ الحفظ…" : settled ? "حفظ" : "جارٍ التحميل…";
    saveBtn.classList.toggle("is-busy", busy);
    removeBtn.disabled = busy;
    syncCheckedStyles();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    active = null;
    if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
  };
  const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
  document.addEventListener("keydown", onKey, true);
  closeBtn.addEventListener("click", close);
  cancelBtn.addEventListener("click", close);
  overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) close(); });
  Object.values(boxes).forEach((b) => b.addEventListener("change", sync));

  const select = (video) => { selected = video; setStatus(""); render(); sync(); };

  function row(video, { pickable }) {
    const li = el("li", "yt-row");
    const info = el("div", "yt-row__info");
    info.append(el("span", "yt-row__title", video.title), el("span", "yt-row__meta", formatDate(video.publishedAt)));
    li.append(thumb(video.thumbnailUrl), info);
    if (pickable) {
      const on = selected?.videoId === video.videoId;
      li.classList.toggle("is-selected", on);
      li.tabIndex = 0;
      li.setAttribute("role", "button");
      li.setAttribute("aria-pressed", String(on));
      const pick = () => select(video);
      li.addEventListener("click", pick);
      li.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
      if (video === suggested) li.append(el("span", "lesson-video-suggest", "مطابق لعنوان الدرس"));
      li.append(el("span", "lesson-video-pick", on ? "✓ محدد" : "اختيار"));
    }
    return li;
  }

  function buildChannelSkeleton(count = 4) {
    const list = el("ul", "yt-list lesson-video-skel-list");
    list.setAttribute("role", "status");
    list.setAttribute("aria-label", "جارٍ تحميل فيديوهات القناة");
    for (let i = 0; i < count; i++) {
      const li = el("li", "yt-row lesson-video-skel-row");
      li.setAttribute("aria-hidden", "true");
      const th = el("div", "lesson-video-skel lesson-video-skel--thumb");
      const info = el("div", "yt-row__info lesson-video-skel-info");
      info.append(
        el("span", "lesson-video-skel lesson-video-skel--title"),
        el("span", "lesson-video-skel lesson-video-skel--meta"),
      );
      const pill = el("span", "lesson-video-skel lesson-video-skel--pill");
      li.append(th, info, pill);
      list.append(li);
    }
    return list;
  }

  function renderChannel() {
    const st = channelState;
    if (!st) { body.append(buildChannelSkeleton(4)); return; }
    if (st.error && !st.items.length) {
      body.append(el("p", "yt-empty", st.error));
      return;
    }
    if (!st.items.length) { body.append(el("p", "yt-empty", "لا توجد فيديوهات على القناة بعد.")); return; }
    const list = el("ul", "yt-list");
    st.items.forEach((v) => list.append(row(v, { pickable: true })));
    body.append(list);
    if (st.next) {
      const more = el("button", "yt-btn yt-btn--ghost yt-more", st.loading ? "جاري التحميل…" : "تحميل المزيد");
      more.type = "button";
      more.disabled = st.loading;
      more.addEventListener("click", () => loadChannel(true));
      body.append(more);
    }
  }

  function renderUrl() {
    const input = el("input", "yt-input");
    input.type = "url";
    input.dir = "ltr";
    input.placeholder = "https://youtu.be/…  (من أي قناة)";
    input.setAttribute("aria-label", "رابط فيديو يوتيوب");
    const hint = el("p", "yt-hint lesson-video-url-hint", "يقبل روابط youtube.com/watch?v=… أو youtu.be/… أو Shorts.");
    const preview = el("ul", "yt-list");
    let seq = 0;
    input.addEventListener("input", async () => {
      const mine = ++seq;
      preview.replaceChildren();
      const text = input.value.trim();
      if (!text) { setStatus(""); return; }
      const parsed = parseYoutubeInput(text);
      if (parsed.kind !== "video") { setStatus("رابط فيديو يوتيوب غير صالح (قوائم التشغيل غير مدعومة هنا).", "error"); return; }
      setStatus("جارٍ التحقق من الفيديو…");
      try {
        const data = await ytApi({ action: "video", ids: parsed.videoId });
        if (mine !== seq) return;
        const v = data.items?.find((x) => x.videoId === parsed.videoId);
        if (!v) return setStatus("لم يتم العثور على الفيديو على يوتيوب (تأكد أنه ليس خاصاً).", "error");
        if (v.embeddable === false) return setStatus("هذا الفيديو لا يسمح بالتضمين.", "error");
        setStatus("");
        selected = v;
        preview.replaceChildren(row(v, { pickable: false }));
        sync();
      } catch (err) {
        if (mine === seq) setStatus(err.message, "error"); // API down: the link is still accepted below
        if (mine === seq) { selected = { videoId: parsed.videoId, title: text, thumbnailUrl: "" }; sync(); }
      }
    });
    body.append(input, hint, preview);
    if (selected && !channelState?.items.some((v) => v.videoId === selected.videoId)) preview.append(row(selected, { pickable: false }));
    queueMicrotask(() => input.focus());
  }

  function render() {
    body.replaceChildren();
    tabChannel.classList.toggle("is-active", mode === "channel");
    tabUrl.classList.toggle("is-active", mode === "url");
    tabChannel.setAttribute("aria-selected", String(mode === "channel"));
    tabUrl.setAttribute("aria-selected", String(mode === "url"));
    if (mode === "channel") renderChannel(); else renderUrl();
  }
  tabChannel.addEventListener("click", () => { mode = "channel"; setStatus(""); render(); });
  tabUrl.addEventListener("click", () => { mode = "url"; setStatus(""); render(); });

  async function loadChannel(more = false) {
    channelState = channelState || { items: [], next: null, uploads: "", error: "", loading: false };
    const st = channelState;
    st.loading = true;
    if (more) render();
    try {
      if (!st.uploads) st.uploads = (await ytApi({ action: "channel", handle: BASMAGI_CHANNEL.handle })).channel.uploadsPlaylistId;
      const data = await ytApi({ action: "playlist", id: st.uploads, ...(more && st.next ? { pageToken: st.next } : {}) });
      st.items = [...st.items, ...data.items.filter((v) => v.videoId)];
      st.next = data.nextPageToken || null;
      st.error = "";
    } catch (err) {
      st.error = `${err.message} يمكنك لصق الرابط يدوياً.`;
    }
    st.loading = false;
    suggested = suggestVideoForLesson(title, st.items);
    applySuggestion();
    if (mode === "channel") render();
  }

  // Only once the lesson is known to have no video: the channel list can arrive first,
  // and a preselected suggestion would let Save replace the current one.
  function applySuggestion() {
    if (!ready || hasCurrent || selected || !suggested) return;
    selected = suggested;
    sync();
  }

  function showCurrent(url) {
    const parsed = parseYoutubeInput(url);
    const videoId = parsed.kind === "video" ? parsed.videoId : "";
    const list = el("ul", "yt-list");
    const thumbnailUrl = videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : "";
    const card = row({ videoId, title: url, thumbnailUrl }, { pickable: false });
    list.append(card);
    current.replaceChildren(el("p", "yt-row__meta lesson-video-current__label", "الفيديو الحالي"), list);
    current.hidden = false;
    if (!videoId) return;
    ytApi({ action: "video", ids: videoId }).then((d) => {
      const v = d.items?.[0];
      if (!v) return;
      const titleEl = current.querySelector(".yt-row__title");
      const metaEl = current.querySelector(".yt-row__meta");
      if (titleEl) titleEl.textContent = v.title;
      const sub = [v.channelTitle, formatDate(v.publishedAt)].filter(Boolean).join(" · ");
      if (sub && card.querySelector(".yt-row__meta")) card.querySelector(".yt-row__meta").textContent = sub;
      if (metaEl && !metaEl.classList.contains("lesson-video-current__label")) metaEl.textContent = sub;
      if (selected?.videoId === videoId) selected = { ...selected, ...v };
    }).catch(() => {});
  }

  async function loadLesson() {
    const failed = "تعذّر تحميل بيانات الدرس";
    try {
      const data = await postAdminAction("get-lesson", { id: lessonId });
      if (!data?.lesson) {
        loadError = data
          ? `${failed}: ردّ الخادم لا يحتوي على الدرس.`
          : `${failed}: رفض الخادم الطلب أو انقطع الاتصال. أغلق النافذة وحاول مجدداً.`;
        return;
      }
      const state = lessonVideoState(data.lesson);
      boxes.info.checked = state.info;
      boxes.top.checked = state.top;
      boxes.bottom.checked = state.bottom;
      hasCurrent = Boolean(state.url);
      removeBtn.hidden = !hasCurrent;
      ready = true;
      if (hasCurrent) {
        // Keep the existing video selected so toggling placement checkboxes can be saved directly without re-picking.
        const parsed = parseYoutubeInput(state.url);
        if (parsed.kind === "video" && !selected) {
          selected = { videoId: parsed.videoId, title: state.url, thumbnailUrl: `https://i.ytimg.com/vi/${parsed.videoId}/hqdefault.jpg` };
        }
        // Cosmetic only: a failure here must not block saving.
        try { showCurrent(state.url); } catch (err) { console.warn("[lesson-video] current video:", err); }
        if (mode === "channel") render();
      } else {
        applySuggestion();
        if (mode === "channel") render();
      }
    } catch (err) {
      console.error("[lesson-video] load:", err);
      loadError = `${failed}: ${err?.message || err}`;
    } finally {
      settled = true;
      if (loadError) setStatus(loadError, "error");
      sync();
    }
  }

  const send = async (payload) => {
    busy = true; sync();
    const result = await postAdminAction("set-lesson-video", { id: lessonId, ...payload });
    busy = false; sync();
    if (!result) return;
    showNotification("تم", "تم تحديث فيديو الدرس.", "success");
    close();
    await onSaved?.();
  };
  saveBtn.addEventListener("click", () => {
    if (!selected) return;
    send({ url: `https://www.youtube.com/watch?v=${selected.videoId}`, info: boxes.info.checked, top: boxes.top.checked, bottom: boxes.bottom.checked });
  });
  removeBtn.addEventListener("click", () => send({ remove: true }));

  render();
  sync();
  tabChannel.focus();
  loadChannel();
  loadLesson();
}
