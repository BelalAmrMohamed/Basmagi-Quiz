import { BASMAGI_CHANNEL_URL } from "../../shared/youtube-channel.js";
import { parseYoutubeInput } from "../../shared/youtube-rules.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";

const LATEST_COUNT = 4;

/** Channel link plus the latest lessons with a video (database only: no YouTube API quota). */
export async function mountAboutYoutube(doc = document) {
  doc.querySelectorAll("[data-yt-channel]").forEach((a) => { a.href = BASMAGI_CHANNEL_URL; });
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
