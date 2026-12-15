// Pure content helpers for action=set-lesson-video (see api/admin.js).
import { parseYoutubeInput } from "../scripts/lib/youtube-rules.js";

/** `alt` of the video blocks this feature adds; only blocks carrying it are ever removed. */
export const LESSON_VIDEO_ALT = "فيديو شرح الدرس";

const videoIdOf = (block) => {
  if (block?.type !== "media" || block.kind !== "video") return null;
  const parsed = parseYoutubeInput(block.url);
  return parsed.kind === "video" ? parsed.videoId : null;
};

/**
 * Returns a new content object whose first/last video blocks match the wanted
 * state. Declarative and idempotent: our old blocks are removed, then one is
 * added at the top/bottom unless that video is already there. Hand-written
 * blocks are never touched. Hidden (defaultHidden) sections are skipped when
 * a visible one exists.
 * @param {{sections: object[]}} content
 * @param {{url?: string, top?: boolean, bottom?: boolean}} wanted
 */
export function applyLessonVideoBlocks(content, { url = "", top = false, bottom = false } = {}) {
  const sections = (content?.sections || []).map((section) => ({
    ...section,
    blocks: (section.blocks || []).filter((b) => !(b?.type === "media" && b.alt === LESSON_VIDEO_ALT)),
  }));
  if (!sections.length || !url) return { ...content, sections };
  const visible = sections.filter((s) => !s.defaultHidden);
  const pool = visible.length ? visible : sections;
  const block = { type: "media", kind: "video", url, alt: LESSON_VIDEO_ALT };
  const id = videoIdOf(block);
  const first = pool[0];
  const last = pool[pool.length - 1];
  if (top && videoIdOf(first.blocks[0]) !== id) first.blocks.unshift({ ...block });
  if (bottom && videoIdOf(last.blocks[last.blocks.length - 1]) !== id) last.blocks.push({ ...block });
  return { ...content, sections };
}
