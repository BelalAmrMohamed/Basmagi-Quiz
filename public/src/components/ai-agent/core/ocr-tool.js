// =============================================================================
// public/src/components/ai-agent/core/ocr-tool.js
// Client-side OCR using lazy-loaded Tesseract.js (Arabic + English).
// Lets text-only models (like DeepSeek) extract text from images in chat,
// lessons, quizzes, notebooks, and PDF pages with zero upfront bundle bloat.
// =============================================================================

const TESSERACT_CDN = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";

let _loadPromise = null;

function loadTesseract() {
  if (globalThis.Tesseract?.recognize) return Promise.resolve(globalThis.Tesseract);
  if (_loadPromise) return _loadPromise;
  _loadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TESSERACT_CDN;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      if (globalThis.Tesseract?.recognize) resolve(globalThis.Tesseract);
      else reject(new Error("تعذّر تحميل محرك استخراج النص (OCR)."));
    };
    script.onerror = () => {
      _loadPromise = null;
      reject(new Error("فشل تحميل محرك OCR من الشبكة. تحقق من الاتصال وحاول مرة أخرى."));
    };
    document.head.appendChild(script);
  });
  return _loadPromise;
}

/**
 * Extracts text from an image URL, data URL, or Blob using Tesseract.js.
 * @param {string|Blob} imageSource
 * @param {{ lang?: string, onProgress?: (pct: number) => void }} [opts]
 * @returns {Promise<{ text: string, confidence: number }>}
 */
export async function extractTextFromImage(imageSource, { lang = "ara+eng", onProgress } = {}) {
  const Tesseract = await loadTesseract();
  const safeLang = typeof lang === "string" && /^[a-z_+]+$/i.test(lang.trim()) ? lang.trim() : "ara+eng";
  const result = await Tesseract.recognize(imageSource, safeLang, {
    logger: (m) => {
      if (m?.status === "recognizing text" && typeof m.progress === "number") {
        onProgress?.(Math.round(m.progress * 100));
      }
    },
  });
  const text = String(result?.data?.text || "").trim();
  const confidence = Number(result?.data?.confidence || 0);
  return { text, confidence };
}

/**
 * Finds the most recent image attachment in `history` (optionally matching `name`).
 * @param {Array<object>} history
 * @param {string} [name]
 * @returns {{ src: string, label: string } | null}
 */
export function findChatImageAttachment(history, name = "") {
  const wanted = String(name || "").trim().toLowerCase();
  const list = Array.isArray(history) ? history : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const atts = list[i]?.attachments;
    if (!Array.isArray(atts)) continue;
    for (let j = atts.length - 1; j >= 0; j--) {
      const a = atts[j];
      const mime = String(a?.mimeType || "");
      if (!mime.startsWith("image/") || !a?.base64) continue;
      const label = String(a.name || `image_${j + 1}`);
      if (wanted && !label.toLowerCase().includes(wanted)) continue;
      return { src: `data:${mime};base64,${a.base64}`, label };
    }
  }
  return null;
}
