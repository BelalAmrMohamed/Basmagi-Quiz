// Admin dialog "Add YouTube Video to lesson" (action=set-lesson-video).
// Reuses the .item-metadata-* shell from description-source-modal.js.
import { showNotification } from "../../components/notifications/notifications.js";
import { parseYoutubeInput } from "../../shared/youtube-rules.js";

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

/** Rejects only a video YouTube reports as missing or not embeddable; API failures do not block. */
async function checkVideo(videoId) {
  try {
    const res = await fetch(`/api/youtube?action=video&ids=${videoId}`, { headers: { Accept: "application/json" } });
    if (!res.ok) return "";
    const video = (await res.json()).items?.find((v) => v.videoId === videoId);
    if (!video) return "لم يتم العثور على الفيديو على يوتيوب (تأكد أنه ليس خاصاً).";
    return video.embeddable === false ? "هذا الفيديو لا يسمح بالتضمين." : "";
  } catch {
    return "";
  }
}

/**
 * @param {{lessonId: string, title?: string, postAdminAction: Function, onSaved?: Function}} options
 */
export async function openLessonVideoModal({ lessonId, title = "", postAdminAction, onSaved }) {
  const data = await postAdminAction("get-lesson", { id: lessonId });
  if (!data?.lesson) return;
  const state = lessonVideoState(data.lesson);

  const box = (name, label) =>
    `<label class="lesson-video-check"><input type="checkbox" name="${name}"><span>${label}</span></label>`;
  const dialog = document.createElement("dialog");
  dialog.className = "lesson-video-dialog";
  dialog.dir = "rtl";
  dialog.setAttribute("aria-labelledby", "lesson-video-title");
  dialog.innerHTML = `
    <form class="item-metadata-modal" novalidate>
      <header class="item-metadata-modal__header">
        <div class="item-metadata-modal__heading">
          <h2 id="lesson-video-title">فيديو يوتيوب للدرس</h2>
          <p class="item-metadata-modal__item-title"></p>
        </div>
        <button type="button" class="item-metadata-modal__close" data-close aria-label="إغلاق">×</button>
      </header>
      <div class="item-metadata-modal__body">
        <label class="item-metadata-field">
          <span><strong>رابط الفيديو</strong></span>
          <input name="url" type="url" dir="ltr" placeholder="https://youtu.be/…">
        </label>
        ${box("info", "إضافته إلى معلومات الدرس")}
        ${box("top", "إضافته أعلى الدرس")}
        ${box("bottom", "إضافته أسفل الدرس")}
        <p class="item-metadata-error" role="alert" hidden></p>
      </div>
      <footer class="item-metadata-modal__footer">
        <div class="item-metadata-modal__actions">
          <button type="button" class="item-metadata-cancel" data-remove>حذف الفيديو</button>
          <button type="button" class="item-metadata-cancel" data-close>إلغاء</button>
          <button type="submit" class="item-metadata-save"><span>حفظ</span></button>
        </div>
      </footer>
    </form>`;
  const form = dialog.querySelector("form");
  const field = (name) => form.elements.namedItem(name);
  dialog.querySelector(".item-metadata-modal__item-title").textContent = title || data.lesson.title || "";
  field("url").value = state.url;
  for (const name of ["info", "top", "bottom"]) field(name).checked = state[name];
  const removeButton = dialog.querySelector("[data-remove]");
  removeButton.hidden = !state.url;
  const errorBox = dialog.querySelector(".item-metadata-error");
  const fail = (message) => { errorBox.textContent = message; errorBox.hidden = false; };
  const buttons = [removeButton, dialog.querySelector(".item-metadata-save")];

  const send = async (body) => {
    buttons.forEach((b) => { b.disabled = true; });
    const result = await postAdminAction("set-lesson-video", { id: lessonId, ...body });
    buttons.forEach((b) => { b.disabled = false; });
    if (!result) return;
    showNotification("تم", "تم تحديث فيديو الدرس.", "success");
    dialog.close();
    await onSaved?.();
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const parsed = parseYoutubeInput(field("url").value);
    const flags = { info: field("info").checked, top: field("top").checked, bottom: field("bottom").checked };
    if (parsed.kind !== "video") return fail("رابط فيديو يوتيوب غير صالح.");
    if (!flags.info && !flags.top && !flags.bottom) return fail("اختر مكاناً واحداً على الأقل.");
    buttons.forEach((b) => { b.disabled = true; });
    const problem = await checkVideo(parsed.videoId);
    buttons.forEach((b) => { b.disabled = false; });
    if (problem) return fail(problem);
    await send({ url: field("url").value.trim(), ...flags });
  });
  removeButton.addEventListener("click", () => send({ remove: true }));
  dialog.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("close", () => dialog.remove());
  document.body.appendChild(dialog);
  dialog.showModal();
}
