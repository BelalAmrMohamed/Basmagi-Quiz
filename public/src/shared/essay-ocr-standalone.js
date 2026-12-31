// Photo → text for downloaded .html files that contain essay questions. Client-side
// OCR only (tesseract.js from the CDN); grading stays gradeEssay().
function essayOcrRuntime() {
  const OFFLINE = "تعذّر استخراج النص (تحتاج إلى اتصال بالإنترنت) — اكتب إجابتك يدوياً";
  const attach = () => {
    document.querySelectorAll("textarea.essay-input, textarea.lesson-question__essay-input").forEach((field) => {
      if (field.dataset.ocr || field.readOnly || field.disabled) return;
      field.dataset.ocr = "1";
      const label = document.createElement("label");
      label.style.cssText = "display:block;margin:8px 0;cursor:pointer;font-size:.9rem";
      const text = document.createElement("span");
      text.textContent = "📷 استخراج الإجابة من صورة";
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.multiple = true;
      input.hidden = true;
      label.append(text, input);
      field.after(label);
      input.onchange = async () => {
        const files = [...input.files];
        input.value = "";
        if (!files.length) return;
        try {
          if (!window.Tesseract) throw new Error("offline");
          text.textContent = "جاري استخراج النص…";
          const worker = await window.Tesseract.createWorker(["ara", "eng"]);
          const parts = [];
          try {
            for (const file of files) parts.push((await worker.recognize(file)).data.text.trim());
          } finally {
            await worker.terminate();
          }
          if (field.readOnly || field.disabled) return;
          field.value = [field.value.trim(), ...parts].filter(Boolean).join("\n\n");
          field.dispatchEvent(new Event("input", { bubbles: true }));
          text.textContent = "📷 راجع النص المستخرج قبل التصحيح";
        } catch {
          text.textContent = OFFLINE;
        }
      };
    });
  };
  attach();
  new MutationObserver(attach).observe(document.body, { childList: true, subtree: true });
}

export const essayOcrTags = (hasEssay) => hasEssay
  ? `<script src="https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js" defer></script>\n<script>addEventListener("DOMContentLoaded", ${essayOcrRuntime.toString()});</script>`
  : "";
