import { BASMAGI_CHANNEL } from "../../shared/youtube-channel.js";
import { parseYoutubeInput } from "../../shared/youtube-rules.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";

const LATEST_COUNT = 4;

/** Channel link plus the latest lessons with a video (database only: no YouTube API quota). */
export async function mountAboutYoutube(doc = document) {
  doc.querySelectorAll("[data-yt-channel]").forEach((a) => { a.href = BASMAGI_CHANNEL.url; });
  const set = (sel, fn) => { const el = doc.querySelector(sel); if (el) fn(el); };
  set("[data-yt-name]", (el) => { el.textContent = BASMAGI_CHANNEL.name; });
  set("[data-yt-handle]", (el) => { el.textContent = BASMAGI_CHANNEL.handle; });
  set("[data-yt-avatar]", (el) => { el.src = BASMAGI_CHANNEL.avatar; });
  if (BASMAGI_CHANNEL.banner) set("[data-yt-banner]", (el) => { el.style.backgroundImage = `url("${BASMAGI_CHANNEL.banner}")`; el.hidden = false; });
  fetch(`/api/youtube?action=channel&handle=${encodeURIComponent(BASMAGI_CHANNEL.handle)}`, { headers: { Accept: "application/json" } })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      const c = d?.channel;
      if (!c) return;
      if (c.title) set("[data-yt-name]", (el) => { el.textContent = c.title; });
      if (c.avatarUrl) set("[data-yt-avatar]", (el) => { el.src = c.avatarUrl; });
      if (c.bannerUrl) set("[data-yt-banner]", (el) => { el.style.backgroundImage = `url("${c.bannerUrl}")`; el.hidden = false; });
    })
    .catch(() => {});
  const list = doc.getElementById("abYtLatest");
  if (!list) return;
  const supabase = await ensureSharedSupabaseClient();
  if (!supabase) return;
  // Protected lessons have youtube_url = NULL in lesson_public.
  const { data, error } = await supabase
    .from("lesson_public")
    .select("id, slug, title, youtube_url")
    .not("youtube_url", "is", null)
    .order("updated_at", { ascending: false })
    .limit(LATEST_COUNT);
  if (error) return;
  for (const lesson of data || []) {
    const video = parseYoutubeInput(lesson.youtube_url);
    if (video.kind !== "video") continue;
    const item = doc.createElement("li");
    const link = doc.createElement("a");
    link.href = `/lesson/${encodeURIComponent(lesson.slug || lesson.id)}`;
    const image = doc.createElement("img");
    image.src = `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`;
    image.alt = "";
    image.loading = "lazy";
    const title = doc.createElement("span");
    title.dir = "auto";
    title.textContent = lesson.title;
    link.append(image, title);
    item.append(link);
    list.append(item);
  }
  list.hidden = !list.children.length;
}
