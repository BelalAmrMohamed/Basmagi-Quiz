// Inline player for the lesson's linked YouTube video (lessons.youtube_url): a thumbnail that
// loads the privacy-enhanced embed only when clicked. Skipped when the content already has that video.
import { parseYoutubeInput, embedUrl } from "../../shared/youtube-rules.js";
import { escapeHtml } from "../home/escape-html.js";

const videoIdOf = (block) => {
  if (block?.type !== "media" || block.kind !== "video") return null;
  const parsed = parseYoutubeInput(block.url);
  return parsed.kind === "video" ? parsed.videoId : null;
};

/** @returns {string} markup, or "" when there is no video or the content already shows it */
export function renderLessonVideoCard(lesson) {
  const parsed = parseYoutubeInput(lesson?.youtube_url);
  if (parsed.kind !== "video") return "";
  const sections = lesson?.content?.sections || [];
  if (sections.some((s) => (s.blocks || []).some((b) => videoIdOf(b) === parsed.videoId))) return "";
  const id = escapeHtml(parsed.videoId);
  return (
    `<section class="lesson-video-card" aria-label="فيديو شرح الدرس">` +
    `<button type="button" class="lesson-video-card__play" data-lesson-video-play="${id}">` +
    `<img src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="" loading="lazy">` +
    `<span class="lesson-video-card__label"><span aria-hidden="true">▶</span> شاهد فيديو شرح الدرس</span></button></section>`
  );
}

export function bindLessonVideoCard(root) {
  const button = root.querySelector("[data-lesson-video-play]");
  if (!button) return;
  button.addEventListener("click", () => {
    const frame = document.createElement("iframe");
    frame.src = `${embedUrl(button.dataset.lessonVideoPlay)}?autoplay=1&rel=0`;
    frame.title = "فيديو شرح الدرس";
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.allowFullscreen = true;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    button.replaceWith(frame);
    frame.focus();
  }, { once: true });
}
