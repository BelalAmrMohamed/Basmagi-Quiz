// =============================================================================
// public/src/features/result/result-video.js
// A themed video card on the result page, chosen by the final score (see
// supabase/migrations/20261206120000_result_videos.sql, managed from /control).
//
// Rules: nothing is downloaded until the user taps play (poster only); the pick is stable per
// attempt; any failure (offline, no rows, blocked) renders nothing and never affects the page.
// =============================================================================
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { RESULT_VIDEO_BUCKET, readPrefs, pickResultVideo, attemptSeed, themeLabel } from "../../shared/result-video-pick.js";

const CACHE_KEY = "result_videos_cache_v1";
const CACHE_MS = 10 * 60 * 1000;
const COLUMNS = "id,theme,title,credit,video_path,poster_path,duration_sec,min_pct,max_pct";

async function fetchVideos() {
  try {
    const cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
    if (cached && Date.now() - cached.at < CACHE_MS && Array.isArray(cached.rows)) return cached.rows;
  } catch { /* storage unavailable: just fetch */ }
  const sb = await ensureSharedSupabaseClient();
  if (!sb) return [];
  const { data, error } = await sb.from("result_videos").select(COLUMNS).eq("enabled", true);
  if (error || !Array.isArray(data)) return [];
  const url = (path) => (path ? sb.storage.from(RESULT_VIDEO_BUCKET).getPublicUrl(path).data.publicUrl : "");
  const rows = data.map((v) => ({ ...v, video_url: url(v.video_path), poster_url: url(v.poster_path) }));
  try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), rows })); } catch { /* ignore */ }
  return rows;
}

const clock = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildCard(video) {
  const card = el("section", "result-video");
  card.dataset.theme = video.theme;
  card.setAttribute("aria-label", "فيديو لك");

  const head = el("div", "result-video__head");
  head.append(el("span", "result-video__chip", themeLabel(video.theme)), el("h3", "result-video__title", video.title));

  const stage = el("div", "result-video__stage");
  const play = el("button", "result-video__play");
  play.type = "button";
  play.setAttribute("aria-label", `تشغيل الفيديو: ${video.title}`);
  if (video.poster_url) {
    const img = el("img", "result-video__poster");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = video.poster_url;
    play.append(img);
  }
  const icon = el("span", "result-video__icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
  play.append(icon);
  if (video.duration_sec) play.append(el("span", "result-video__dur", clock(video.duration_sec)));
  stage.append(play);

  play.addEventListener("click", () => {
    const v = document.createElement("video");
    v.className = "result-video__player";
    v.controls = true;
    v.playsInline = true;
    v.autoplay = true; // allowed: it follows the user's tap
    v.preload = "auto";
    if (video.poster_url) v.poster = video.poster_url;
    v.addEventListener("error", () => {
      stage.replaceChildren(el("p", "result-video__error", "تعذر تشغيل الفيديو الآن."));
    }, { once: true });
    v.src = video.video_url;
    stage.replaceChildren(v);
  }, { once: true });

  card.append(head, stage);
  if (video.credit) card.append(el("p", "result-video__credit", `المصدر: ${video.credit}`));
  const off = el("a", "result-video__off", "إيقاف هذه الفيديوهات من الإعدادات");
  off.href = "/settings";
  card.append(off);
  return card;
}

/**
 * @param {{ anchor: Element|null, pct: number, result: object }} o  the card is inserted right after `anchor`
 * @returns {Promise<Element|null>} the card, or null when nothing is shown
 */
export async function mountResultVideo({ anchor, pct, result }) {
  if (!anchor || document.documentElement.classList.contains("embed-mode")) return null;
  const prefs = readPrefs();
  if (!prefs.enabled) return null; // opted out: not even a network request
  const video = pickResultVideo(await fetchVideos(), pct, prefs, attemptSeed(result));
  if (!video?.video_url) return null;
  const card = buildCard(video);
  anchor.after(card);
  return card;
}
