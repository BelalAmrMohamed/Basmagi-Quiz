// AI essay grading, OCR and the offline fallback shared by /quiz/, /lesson/ and /result/.
import { apiUrl } from "./api-base.js";
import { gradeEssay } from "./rate-answers.js";

const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
export const FALLBACK_NOTICE = "تعذّر التصحيح بالذكاء الاصطناعي — تم التصحيح التلقائي العادي";

const read = (key, fallback = "") => {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
};

/** The reader's own AI Agent key (same storage as ai-agent-settings.js), signed in or guest. */
export function getUserApiConfig() {
  const provider = read("ai_agent_provider", "google");
  const ownKey = read(`ai_agent_key__${provider}`);
  if (!ownKey || read(`ai_agent_key_source__${provider}`, "own") === "platform") return { useOwnKey: false };
  return { useOwnKey: true, ownKey, provider, model: read(`ai_agent_model__${provider}`) || undefined };
}

async function post(body) {
  const res = await fetch(apiUrl("/api/grade-essay"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout?.(150_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { code: data.code || "UPSTREAM_FAILED" });
  return data;
}

export async function gradeEssaysWithAI(items, { getUserApiConfig: config = getUserApiConfig } = {}) {
  const data = await post({
    action: "grade",
    ...config(),
    items: items.map(({ id, question, modelAnswer, explanation, studentAnswer, images = [] }) => ({
      id, question, modelAnswer, explanation, studentAnswer,
      images: images.map(({ mimeType, base64 }) => ({ mimeType, base64 })),
    })),
  });
  const out = {};
  for (const item of items) {
    const r = data.results?.find((x) => x.id === item.id);
    if (!Number.isInteger(r?.rating) || r.rating < 0 || r.rating > 5) {
      throw Object.assign(new Error("invalid response"), { code: "INVALID_RESPONSE" });
    }
    out[item.id] = {
      rating: r.rating,
      explanation: String(r.explanation || ""),
      gradedBy: "ai",
      ...(data.keySource ? { keySource: data.keySource } : {}),
      ...(data.fallbackFrom ? { fallbackFrom: data.fallbackFrom } : {}),
      ...(data.ownKeyError ? { ownKeyError: String(data.ownKeyError) } : {}),
    };
  }
  return out;
}

let tesseractLoading = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  tesseractLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TESSERACT_URL;
    script.onload = () => resolve(window.Tesseract);
    script.onerror = () => { tesseractLoading = null; script.remove(); reject(new Error("tesseract unavailable")); };
    document.head.appendChild(script);
  });
  return tesseractLoading;
}

export async function runEssayOcr(images, { onProgress } = {}) {
  if (!images?.length) return "";
  if (navigator.onLine !== false) {
    try {
      const data = await post({ action: "ocr", language: "ara+eng", images: images.map(({ mimeType, base64 }) => ({ mimeType, base64 })) });
      if (data.text?.trim()) return data.text.trim();
    } catch { /* client OCR below */ }
  }
  const Tesseract = await loadTesseract();
  const worker = await Tesseract.createWorker(["ara", "eng"], 1, {
    logger: (m) => m.status === "recognizing text" && onProgress?.(m.progress),
  });
  try {
    const texts = [];
    for (const image of images) texts.push((await worker.recognize(image.previewUrl)).data.text.trim());
    return texts.filter(Boolean).join("\n\n");
  } finally {
    await worker.terminate();
  }
}

export const mergeText = (typed, extracted) => [String(typed || "").trim(), extracted].filter(Boolean).join("\n\n");

const describeFallbackError = (error) => {
  if (navigator.onLine === false) return "لا يوجد اتصال بالإنترنت";
  if (error?.name === "TimeoutError" || error?.name === "AbortError" || error?.code === "TIMEOUT") {
    return "انتهت مهلة الاتصال بالخادم";
  }
  const code = error?.code || "";
  if (code === "PAYLOAD_TOO_LARGE" || code === "RATE_LIMIT" || code === "NO_KEYS" || code === "OWN_KEY_FAILED") {
    return error.message || "الخدمة غير متاحة حالياً";
  }
  if (code === "INVALID_RESPONSE") return "رد الذكاء الاصطناعي غير صالح";
  if (code === "UPSTREAM_FAILED") return error.message || "فشل الاتصال بمزود الذكاء الاصطناعي";
  if (error?.message && !/^HTTP \d+$/.test(error.message)) return error.message;
  return "الخدمة غير متاحة حالياً";
};

/** AI grade for every item; on any failure, OCR attached photos and use gradeEssay(). Never throws. */
export async function gradeWithFallback(items) {
  try {
    return await gradeEssaysWithAI(items);
  } catch (error) {
    console.warn("[essay-grader] AI grading failed:", error.code || error.message);
    const reason = describeFallbackError(error);
    const out = {};
    for (const item of items) {
      let studentAnswer = item.studentAnswer || "";
      if (item.images?.length) {
        try { studentAnswer = mergeText(studentAnswer, await runEssayOcr(item.images)); } catch { /* keep typed text */ }
      }
      out[item.id] = {
        rating: gradeEssay(studentAnswer, item.modelAnswer),
        explanation: "",
        gradedBy: "fallback",
        studentAnswer,
        error: reason,
      };
    }
    return out;
  }
}
