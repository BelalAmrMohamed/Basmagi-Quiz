// DOM pieces of essay grading: photo attachments, the thinking brain and the AI feedback note.
import { compressImagesToWebP, payloadBytes, MAX_TOTAL_PAYLOAD_BYTES } from "./essay-image-utils.js";
import { runEssayOcr, FALLBACK_NOTICE } from "./essay-grader.js";
import { createTypingBrain } from "../components/ai-agent/core/typing-brain.js";
import { renderMarkdown } from "./markdown.js";
import { showNotification } from "../components/notifications/notifications.js";

const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
};

const notify = (title, message, type = "info") => {
  try { showNotification(title, message, type); } catch { /* silent outside DOM */ }
};

function openImagePreview(image) {
  document.querySelector(".essay-img-preview")?.remove();
  const dialog = el("dialog", "essay-img-preview");
  const img = el("img", "essay-img-preview__img");
  img.src = image.previewUrl;
  img.alt = image.name || "معاينة الصورة";
  const meta = el("div", "essay-img-preview__meta");
  const name = el("span", "essay-img-preview__name", image.name || "image");
  const sizeBytes = image.decodedBytes || Math.round(((image.byteLength || 0) * 3) / 4);
  const sizeText = image.originalBytes > 0
    ? `${formatBytes(sizeBytes)} (الأصل: ${formatBytes(image.originalBytes)})`
    : formatBytes(sizeBytes);
  const dims = image.width && image.height ? ` · ${image.width}×${image.height}` : "";
  const info = el("span", "", `${image.mimeType || "image"} · ${sizeText}${dims}`);
  const close = el("button", "essay-img-preview__close", "إغلاق");
  close.type = "button";
  close.onclick = () => dialog.close();
  meta.append(name, info, close);
  dialog.append(img, meta);
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

const quizIcon = () => {
  const img = el("img", "essay-ai-note__icon essay-quiz-icon");
  img.src = "/assets/images/quiz-icon.svg";
  img.alt = "";
  img.width = 19;
  img.height = 19;
  img.setAttribute("aria-hidden", "true");
  return img;
};

// Photos live in memory only (too big for localStorage).
const store = new Map();
export const getImages = (key) => store.get(key) || [];
export const clearImages = (key) => (key === undefined ? store.clear() : store.delete(key));

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

export const aiIcon = () => {
  const img = el("img", "essay-ai-note__icon");
  img.src = "/assets/images/ai-agent.png";
  img.alt = "";
  img.width = 16;
  img.height = 16;
  img.setAttribute("aria-hidden", "true");
  return img;
};

/**
 * Adds (or refreshes) the photo control right after `anchor`.
 * `ai()` true = photos go to the AI as they are; false = OCR into the answer through `onText`.
 */
const ATTACH_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="3" ry="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>';

export function mountEssayAttachments({ anchor, key, ai, locked, onToggleAi, onText, onChange, pasteTarget }) {
  if (!anchor) return;
  const editorShell = anchor.querySelector(".rmci-root--essay .rmci-editor");
  const barStart = anchor.querySelector(".rmci-root--essay .rmci-bar-start");
  const barEnd = anchor.querySelector(".rmci-root--essay .rmci-bar-end");
  const inBar = Boolean(editorShell && barStart && barEnd);
  let box = anchor.nextElementSibling;
  if (!box?.classList.contains("essay-attach") || box.dataset.key !== key) {
    if (box?.classList.contains("essay-attach")) box.remove();
    box = el("div", `essay-attach${inBar ? " essay-attach--in-bar" : ""}`);
    box.dataset.key = key;
    const input = el("input");
    input.type = "file";
    input.accept = "image/*";
    input.multiple = true;
    input.hidden = true;
    const button = el("button", "essay-attach__btn");
    button.type = "button";
    button.setAttribute("aria-label", "إرفاق صور الإجابة");
    button.title = "إرفاق صور الإجابة";
    if (inBar) button.innerHTML = ATTACH_ICON_SVG;
    else button.textContent = "📷 إرفاق صور الإجابة";
    const modePill = el(onToggleAi ? "button" : "span", "essay-mode-pill");
    if (onToggleAi) modePill.type = "button";
    const thumbs = el("div", "essay-attach__thumbs");
    box.append(input);
    if (inBar) {
      editorShell.prepend(thumbs);
      barStart.appendChild(button);
      barEnd.insertBefore(modePill, barEnd.firstChild);
    } else {
      box.append(button, modePill, thumbs);
    }
    anchor.after(box);
    box._attachBtn = button;
    box._modePill = modePill;
    box._thumbs = thumbs;

    const draw = () => {
      const isLocked = box.dataset.locked === "true";
      thumbs.replaceChildren(...getImages(key).map((image, i) => {
        const wrap = el("span", "essay-attach__thumb");
        const img = el("img");
        img.src = image.previewUrl;
        img.alt = image.name || `صورة ${i + 1}`;
        img.title = "اضغط لمعاينة الصورة وتفاصيلها";
        img.onclick = () => openImagePreview(image);
        const remove = el("button", "", "×");
        remove.type = "button";
        remove.setAttribute("aria-label", "حذف الصورة");
        remove.hidden = isLocked;
        remove.disabled = isLocked;
        remove.onclick = () => {
          store.set(key, getImages(key).filter((x) => x !== image));
          draw();
          onChange?.();
        };
        wrap.append(img, remove);
        return wrap;
      }));
      editorShell?.dispatchEvent(new CustomEvent("essay-thumbs-change"));
    };
    const extractToField = async (images) => {
      if (!images.length) return;
      images.forEach((img) => { img._ocrDone = true; });
      notify("جاري استخراج النص", "يتم قراءة النص من الصور المرفقة…", "info");
      try {
        const text = await runEssayOcr(images);
        if (box.dataset.locked === "true") return;
        if (text) {
          onText?.(text);
          notify("تم استخراج النص", "راجع النص المستخرج قبل التصحيح.", "success");
        } else {
          notify("لم يُستخرج نص", "يمكنك كتابة إجابتك يدوياً.", "warning");
        }
      } catch {
        notify("تعذّر استخراج النص", "تأكد من الاتصال أو اكتب إجابتك يدوياً.", "error");
      }
    };
    const add = async (files) => {
      if (box.dataset.locked === "true" || !files.length) return;
      let images;
      try { images = await compressImagesToWebP(files); }
      catch { notify("تعذّر قراءة الصورة", "تأكد أن الملف صورة صالحة وحاول مجدداً.", "error"); return; }
      if (!images.length) return;
      if (payloadBytes([...getImages(key), ...images]) > MAX_TOTAL_PAYLOAD_BYTES) {
        notify("حجم الصور كبير", "حجم الصور أكبر من المسموح (20 ميجا) — احذف بعضها.", "warning");
        return;
      }
      store.set(key, [...getImages(key), ...images]);
      draw();
      onChange?.();
      if (ai() && navigator.onLine !== false) return;
      await extractToField(images);
    };
    button.onclick = () => input.click();
    input.onchange = () => { add([...input.files]); input.value = ""; };
    box.addEventListener("dragover", (e) => e.preventDefault());
    box.addEventListener("drop", (e) => { e.preventDefault(); add([...e.dataTransfer.files]); });
    box.addFiles = add;
    box.extractToField = extractToField;
    box.draw = draw;
  }
  // One paste listener per answer field, kept current across re-renders.
  if (pasteTarget) {
    pasteTarget.essayBox = box;
    if (!pasteTarget.essayPaste) {
      pasteTarget.essayPaste = true;
      pasteTarget.addEventListener("paste", (e) => {
        const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
        if (!files.length) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        pasteTarget.essayBox.addFiles(files);
      }, true);
    }
  }
  box.dataset.locked = String(!!locked);
  const attachBtn = box._attachBtn || box.querySelector(".essay-attach__btn");
  if (inBar && attachBtn && !attachBtn.isConnected) {
    attachBtn.innerHTML = ATTACH_ICON_SVG;
    barStart.appendChild(attachBtn);
    box.classList.add("essay-attach--in-bar");
  }
  if (attachBtn) {
    attachBtn.hidden = false;
    attachBtn.disabled = !!locked;
  }
  const thumbsEl = box._thumbs;
  if (inBar && thumbsEl && !thumbsEl.isConnected) {
    editorShell.prepend(thumbsEl);
  }
  const modePill = box._modePill || box.querySelector(".essay-mode-pill");
  if (inBar && modePill && !modePill.isConnected) {
    barEnd.insertBefore(modePill, barEnd.firstChild);
  }
  if (modePill) {
    const usesAi = Boolean(ai?.());
    const toggleable = typeof onToggleAi === "function" && !locked;
    modePill.hidden = false;
    modePill.disabled = !!locked;
    modePill.className = `essay-mode-pill${toggleable ? " essay-mode-pill--toggle" : ""}${usesAi ? " essay-mode-pill--ai" : ""}`;
    if (toggleable) {
      modePill.setAttribute("aria-pressed", String(usesAi));
      modePill.onclick = () => {
        if (box.dataset.locked === "true") return;
        const wasAi = Boolean(ai?.());
        onToggleAi();
        // Images uploaded in AI mode skipped OCR; extract them now when switching to auto mode.
        if (wasAi && !ai?.()) {
          const pending = getImages(key).filter((img) => !img._ocrDone);
          if (pending.length) {
            pending.forEach((img) => { img._ocrDone = true; });
            box.extractToField?.(pending);
          }
        }
      };
    } else {
      modePill.onclick = null;
    }
    if (usesAi) {
      modePill.replaceChildren(aiIcon(), inBar ? "الباشــمبصمج" : "سيُصحّح بالباشــمبصمج (AI)");
      modePill.title = toggleable
        ? "إجابتك (نص أو صور) ستُصحّح بالذكاء الاصطناعي — اضغط للتبديل إلى التصحيح العادي"
        : "إجابتك (نص أو صور) ستُصحّح بالذكاء الاصطناعي";
    } else {
      modePill.replaceChildren(...(inBar ? [quizIcon(), "تلقائي"] : ["تصحيح تلقائي عادي"]));
      modePill.title = toggleable
        ? "مقارنة نصية تلقائية مع الإجابة النموذجية — اضغط للتبديل إلى التصحيح بالباشــمبصمج (AI)"
        : "مقارنة نصية تلقائية مع الإجابة النموذجية (الصور تُقرأ عبر OCR)";
    }
  }
  box.draw();
}

let brain = null;
/** Shows the thinking indicator in `slot`; returns a function that ends it. */
export function showThinking(slot, label = "الباشــمبصمج يصحّح إجابتك…") {
  brain ||= createTypingBrain();
  const holder = el("span", "essay-thinking__brain");
  const fallbackIcon = el("img", "essay-thinking__fallback");
  fallbackIcon.src = "/assets/images/ai-agent.svg";
  fallbackIcon.alt = "";
  fallbackIcon.width = 24;
  fallbackIcon.height = 24;
  fallbackIcon.setAttribute("aria-hidden", "true");
  holder.append(fallbackIcon);
  const wrap = el("span", "essay-thinking");
  wrap.append(holder, el("span", "", label));
  slot.replaceChildren(wrap);
  brain.attach(holder, "thinking");
  return (container, ok = true) => {
    wrap.remove();
    if (container?.isConnected) brain.finish(container, ok ? "done" : "error");
  };
}

/** AI explanation or the fallback notice (with Retry) at the end of `container`. */
export function renderGradeNote(container, grade, { onRetry, mediaBaseUrl } = {}) {
  if (!container) return;
  container.querySelector(":scope > .essay-ai-note")?.remove();
  if (!grade) return;
  const note = el("div", `essay-ai-note essay-ai-note--${grade.gradedBy}`);
  const pill = el("span", "essay-ai-note__pill");
  if (grade.gradedBy === "ai") {
    pill.append(aiIcon(), "الباشــمبصمج");
  } else {
    pill.textContent = "تصحيح تلقائي";
  }
  note.append(pill);
  if (grade.gradedBy === "ai") {
    if (grade.fallbackFrom === "own") {
      const metaText = grade.ownKeyError
        ? `تعذّر استخدام مفتاح API الخاص بك (${grade.ownKeyError}) — تم التصحيح بمفتاح المنصة.`
        : "تعذّر استخدام مفتاح API الخاص بك — تم التصحيح بمفتاح المنصة.";
      note.append(el("div", "essay-ai-note__meta", metaText));
    }
    const body = el("div", "essay-ai-note__text md-content");
    body.innerHTML = renderMarkdown(grade.explanation, { mediaBaseUrl });
    note.append(body);
  } else {
    note.append(el("div", "essay-ai-note__text", grade.error ? `${FALLBACK_NOTICE} (${grade.error})` : FALLBACK_NOTICE));
    if (onRetry) {
      const retry = el("button", "essay-ai-note__retry", "إعادة المحاولة");
      retry.type = "button";
      retry.onclick = () => { retry.disabled = true; onRetry(); };
      note.append(retry);
    }
  }
  container.append(note);
}

export function showGradingOverlay() {
  const overlay = el("div", "essay-grading-overlay");
  overlay.setAttribute("role", "alert");
  const card = el("div", "essay-grading-overlay__card");
  overlay.append(card);
  document.body.append(overlay);
  const stop = showThinking(card, "جاري تصحيح الأسئلة المقالية…");
  return () => { stop(); overlay.remove(); };
}
