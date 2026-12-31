// public/src/features/home/lesson-download.js
import { LIBRARY_KEY } from "../../shared/library-key.js";
import { showNotification } from "../../components/notifications/notifications.js";
import { isLessonProtected, requestLessonPassword, verifyLocalLessonPassword, unlockRemoteLesson } from "../lesson/lesson-access.js";
import { renderBlock } from "../lesson/lesson-blocks.js";
import { normalizeLessonContent } from "../lesson/lesson-schema.js";
import { escapeHtml } from "./escape-html.js";
import { gradeEssay } from "../../shared/rate-answers.js";
import { essayOcrTags } from "../../shared/essay-ocr-standalone.js";
import { gradeComplete } from "../../shared/complete-question.js";
import { ensureSharedSupabaseClient } from "../../shared/supabaseClientRegistry.js";
import { buildExportCard, buildSourceActions, copyTextWithFallback } from "../../components/download-quiz-modal/export-card.js";
import { JSON_FILE_ICON_SVG, HTML5_ICON_SVG, PDF_ICON_SVG, COPY_TEXT_ICON_SVG, DOWNLOAD_TXT_ICON_SVG, svgDataUrl } from "./icons.js";

const FORCE_ALIGNMENT_NOTEBOOK_URL = "/assets/ElevenLabs_Forced_Alignment.ipynb";
const FORCE_ALIGNMENT_NOTEBOOK_FILENAME = "ElevenLabs_Forced_Alignment.ipynb";

const HTML_ICON_DATA_URL = svgDataUrl(HTML5_ICON_SVG);
const PDF_ICON_DATA_URL = svgDataUrl(PDF_ICON_SVG);
const JSON_ICON_DATA_URL = svgDataUrl(JSON_FILE_ICON_SVG);

const VOICE_SCRIPT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`;

function isLocalLesson(lesson) {
  return Boolean(lesson?.localRow || lesson?.lesson || lesson?.meta?.type === "lesson" || /^user_lesson_/i.test(String(lesson?.id || "")));
}

/**
 * Parses the output of `create_lesson_video(voice_script=true, all_parts=true, voice_script_format="txt")`
 * so the website still works before the updated `/voice-scripts/:lessonId` MCP route is deployed.
 */
export function parseVoiceScriptFallback(rawText, { lessonId = "", title = "", mathLang = "en" } = {}) {
  const full = String(rawText || "").trim();
  if (!full) throw new Error("لا توجد أجزاء نصية متاحة لهذا الدرس.");
  const chunks = full.split(/\n\n---\n\n/).map((c) => c.trim()).filter(Boolean);
  const parts = [];
  let parsedTitle = title;
  for (const chunk of chunks) {
    const match = chunk.match(/\nBEGIN\n([\s\S]*?)\nEND\s*$/);
    if (!match) continue;
    const head = chunk.match(/^#\s*Voice script \(plain text\):\s*(.*?)\s*—\s*part\s+(\d+)\s+of\s+(\d+)/m);
    const meta = chunk.match(/(\d+)\s+segments?,\s*about\s+([\d.]+)\s+min/i);
    if (head?.[1] && !parsedTitle) parsedTitle = head[1].trim();
    const partNum = head ? Number(head[2]) : parts.length + 1;
    parts.push({
      part: partNum,
      filename: `part${partNum}.txt`,
      segmentCount: meta ? Number(meta[1]) : 0,
      estimatedMinutes: meta ? Number(meta[2]) : 0,
      text: match[1].trim(),
      raw: chunk,
    });
  }
  if (!parts.length) {
    // Server returned a plain-text refusal (e.g. protected/empty/not found lesson).
    throw new Error(full.replace(/^#[^\n]*\n+/, "").trim().slice(0, 240) || "لا توجد أجزاء نصية متاحة لهذا الدرس.");
  }
  const totalMinutes = Math.round(parts.reduce((a, p) => a + p.estimatedMinutes, 0) * 10) / 10;
  return { lessonId, title: parsedTitle, language: "", mathLang, partCount: parts.length, totalMinutes, parts };
}

function normalizeVoiceScriptError(message, fallback = "تعذّر تجهيز سكريبت الفيديو لهذا الدرس.") {
  const msg = String(message || "").trim();
  if (/not having enough compute resources|WORKER_RESOURCE_LIMIT|out of memory|cpu time/i.test(msg)) {
    return "الدرس طويل جداً وتجاوز موارد الخادم المؤقتة أثناء تجهيز السكريبت. حاول تقسيم الدرس أو إعادة المحاولة بعد قليل.";
  }
  return msg || fallback;
}

/**
 * Fetches ElevenLabs-ready voice scripts (`part1.txt`, `part2.txt`, ...) from the MCP server
 * so the downloaded files match `create_lesson_video(voice="external")` verbatim.
 * - For user/local lessons: sends the lesson JSON via `POST /api/mcp/voice-scripts`.
 * - For published lessons: uses `GET /api/mcp/voice-scripts/:lessonId` and falls back to the
 *   existing `POST /api/mcp` `create_lesson_video(voice_script=true)` RPC if the edge function hasn't been deployed yet.
 */
export async function fetchLessonVoiceScripts(lesson, { mathLang = "en", signal } = {}) {
  const resolvedMathLang = mathLang === "ar" ? "ar" : "en";
  if (isLocalLesson(lesson)) {
    const row = localRowFromLesson(lesson);
    const payload = lessonPayload(row);
    if (!payload.content?.sections?.length) {
      throw new Error("لا توجد أقسام في هذا الدرس لاستخراج سكريبت فيديو.");
    }
    const res = await fetch("/api/mcp/voice-scripts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        id: payload.id || "user-lesson",
        title: payload.title,
        description: payload.description,
        content: payload.content,
        mathLang: resolvedMathLang,
        format: "txt",
      }),
      signal,
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      throw new Error(normalizeVoiceScriptError(data?.message || data?.error));
    }
    if (data?.parts?.length) return data;
    throw new Error("تعذّر تجهيز سكريبت الفيديو لهذا الدرس المحلي. تأكد من نشر تحديث دالة الخادم (mcp).");
  }

  const idOrSlug = String(lesson?.id || lesson?.dbId || lesson?.slug || "").trim();
  if (!idOrSlug) throw new Error("تعذّر تحديد معرف الدرس.");
  if (isLessonProtected(lesson)) {
    throw new Error("هذا الدرس محمي بكلمة مرور ولا يمكن استخراج سكريبت فيديو منه.");
  }
  const params = new URLSearchParams({ mathLang: resolvedMathLang, format: "txt" });
  const res = await fetch(`/api/mcp/voice-scripts/${encodeURIComponent(idOrSlug)}?${params.toString()}`, { signal });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    throw new Error(normalizeVoiceScriptError(data?.message || data?.error));
  }
  if (data?.parts?.length) return data;

  // The deployed MCP server does not yet expose GET /voice-scripts/:lessonId and returned its server-info JSON.
  if (data?.protocol === "mcp-jsonrpc-2.0") {
    const rpcRes = await fetch("/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "create_lesson_video",
          arguments: {
            lessonId: idOrSlug,
            voice_script: true,
            all_parts: true,
            voice_script_format: "txt",
            mathLang: resolvedMathLang,
          },
        },
      }),
      signal,
    });
    const rpcData = await rpcRes.json().catch(() => null);
    if (!rpcRes.ok || rpcData?.error) {
      throw new Error(normalizeVoiceScriptError(rpcData?.error?.message));
    }
    const text = rpcData?.result?.content?.[0]?.text || "";
    if (rpcData?.result?.isError) {
      throw new Error(normalizeVoiceScriptError(text));
    }
    return parseVoiceScriptFallback(text, { lessonId: idOrSlug, title: lesson?.title || "", mathLang: resolvedMathLang });
  }

  throw new Error("لا توجد أجزاء نصية متاحة لهذا الدرس.");
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException("The export was cancelled.", "AbortError");
}

function updateProgress(callback, percent, label) {
  callback?.(percent, label);
}

const LESSON_INTERACTION_SCRIPT = `
(function(){var d=document.querySelector(".lesson-export-info");if(!d)return;document.addEventListener("click",function(e){if(e.target.closest("[data-lesson-info-open]"))d.showModal();else if(e.target.closest("[data-lesson-info-close]")||e.target===d)d.close();});})();
const gradeEssay = (${gradeEssay.toString()});
const gradeComplete = (${gradeComplete.toString()});
const revealAdaptiveSection = (question, wasCorrect) => {
  const rules = JSON.parse(question.dataset.revealRule || "{}");
  const target = rules[wasCorrect ? "onCorrect" : "onWrong"]?.revealSection;
  if (!target) return;
  [...document.querySelectorAll("[data-section-id]")].find((section) => section.dataset.sectionId === String(target))?.removeAttribute("hidden");
};
document.querySelectorAll(".lesson-question[data-question-kind='mcq']").forEach((question) => {
  const correct = JSON.parse(question.dataset.correctIndexes || "[0]");
  const selectedIndexes = () => [...question.querySelectorAll(".lesson-question__option input:checked")].map((input) => Number(input.value));
  const reveal = (chosen) => {
    question.dataset.answered = "true";
    question.querySelectorAll(".lesson-question__option").forEach((row) => {
      const index = Number(row.dataset.optionIndex);
      const input = row.querySelector("input");
      if (input) input.disabled = true;
      row.classList.toggle("is-selected", chosen.includes(index));
      row.classList.add("is-locked");
      if (correct.includes(index)) row.classList.add("is-correct");
      if (chosen.includes(index) && !correct.includes(index)) row.classList.add("is-wrong");
    });
    const right = correct.length === chosen.length && correct.every((index) => chosen.includes(index));
    const feedback = question.querySelector(".lesson-question__feedback");
    if (feedback && feedback.querySelector(".feedback-body")) {
      feedback.classList.add(right ? "correct" : "wrong");
      feedback.hidden = false;
    }
    const check = question.querySelector("[data-question-check]");
    check.disabled = true;
    check.hidden = true;
    revealAdaptiveSection(question, right);
  };
  question.querySelectorAll(".lesson-question__option input").forEach((input) => input.addEventListener("change", () => {
    if (question.dataset.answered === "true") return;
    question.querySelectorAll(".lesson-question__option").forEach((row) => {
      row.classList.toggle("is-selected", Boolean(row.querySelector("input")?.checked));
    });
    question.querySelector("[data-question-check]").disabled = selectedIndexes().length === 0;
  }));
  question.querySelector("[data-question-check]")?.addEventListener("click", () => {
    if (question.dataset.answered === "true") return;
    const selected = selectedIndexes();
    if (selected.length) reveal(selected);
  });
});
document.querySelectorAll(".lesson-question[data-question-kind='complete']").forEach((question) => {
  const button = question.querySelector("[data-complete-check]");
  const inputs = () => [...question.querySelectorAll(".complete-blank")];
  const blanks = JSON.parse(question.dataset.completeBlanks || "[]");
  question.addEventListener("input", () => {
    if (question.dataset.answered !== "true" && button) button.disabled = !inputs().some((el) => el.value.trim());
  });
  button?.addEventListener("click", () => {
    if (question.dataset.answered === "true") return;
    const g = gradeComplete(blanks, inputs().map((el) => el.value), question.dataset.strict === "true");
    if (!g.answered) return;
    question.dataset.answered = "true";
    inputs().forEach((el) => {
      const st = g.perBlank[Number(el.dataset.blank)];
      el.disabled = true;
      el.classList.toggle("is-correct", !!st && st.ok);
      el.classList.toggle("is-wrong", !!st && !st.ok);
    });
    const score = question.querySelector(".complete-score");
    if (score) { score.textContent = "(" + g.correct + "/" + g.total + ")"; score.classList.add("show"); }
    button.disabled = true;
    button.hidden = true;
    const feedback = question.querySelector(".lesson-question__feedback");
    if (feedback && feedback.querySelector(".feedback-body")) {
      feedback.classList.add(g.allCorrect ? "correct" : "wrong");
      feedback.hidden = false;
    }
    revealAdaptiveSection(question, g.allCorrect);
  });
});
document.querySelectorAll(".lesson-question[data-question-kind='essay']").forEach((question) => {
  const button = question.querySelector(".lesson-question__essay-check-btn");
  const input = question.querySelector(".lesson-question__essay-input");
  input?.addEventListener("input", () => {
    if (question.dataset.answered !== "true") button.disabled = !input.value.trim();
  });
  button?.addEventListener("click", () => {
    const answer = input?.value.trim() || "";
    if (!answer || question.dataset.answered === "true") return;
    question.dataset.answered = "true";
    input.disabled = true;
    button.disabled = true;
    button.hidden = true;
    const modelAnswer = question.dataset.modelAnswer || "";
    const score = gradeEssay(answer, modelAnswer);
    const wasClose = score >= 3;
    const formal = question.querySelector(".lesson-question__formal-answer");
    if (formal) {
      formal.querySelector(".lesson-question__formal-score").textContent = "(" + score + "/5) " + "★".repeat(score) + "☆".repeat(5 - score);
      formal.hidden = false;
    }
    const feedback = question.querySelector(".lesson-question__feedback");
    if (feedback && feedback.querySelector(".feedback-body")) feedback.hidden = false;
    revealAdaptiveSection(question, wasClose);
  });
});
`;

function localRowFromLesson(lesson) {
  if (lesson?.lesson) return lesson;
  try {
    const rows = JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]");
    return Array.isArray(rows) ? rows.find((row) => (row.id || row.meta?.id) === lesson?.id) || lesson : lesson;
  } catch {
    return lesson;
  }
}

export async function downloadLesson(lesson, triggerBtn = null, { format = null, skipProtection = false, signal, onProgress } = {}) {
  if (!lesson) return false;
  if (!format) {
    openLessonDownloadOptions(lesson, triggerBtn);
    return false;
  }
  const originalMarkup = triggerBtn?.innerHTML || "";
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.setAttribute("aria-busy", "true");
  }
  try {
    const payload = await prepareLessonPayload(lesson, { skipProtection, signal, onProgress });
    if (!payload) return false;
    throwIfAborted(signal);

    if (format === "pdf") {
      updateProgress(onProgress, 50, "إنشاء نسخة الطباعة…");
      await printLessonAsPdf(payload, {
        signal,
        onProgress,
        onPrintReady: () => updateProgress(onProgress, 92, "استخدم نافذة الطباعة لحفظ الدرس كـ PDF."),
      });
      throwIfAborted(signal);
      updateProgress(onProgress, 100, "اكتمل تجهيز الدرس.");
      showNotification("جاهز للطباعة", "اختر «حفظ بتنسيق PDF» من نافذة الطباعة لتحميل الدرس.", "success");
      return true;
    }
    let content;
    let mime;
    let extension;
    let description;
    if (format === "html") {
      updateProgress(onProgress, 52, "إنشاء صفحة HTML التفاعلية…");
      content = await buildStandaloneLessonHtml(payload, { signal, onProgress });
      mime = "text/html;charset=utf-8";
      extension = "html";
      description = "تم تصدير الدرس كملف HTML تفاعلي.";
    } else if (format === "json") {
      updateProgress(onProgress, 72, "تجهيز بيانات JSON…");
      content = JSON.stringify(payload, null, 2);
      mime = "application/json;charset=utf-8";
      extension = "json";
      description = "تم تصدير الدرس كملف JSON.";
    } else {
      throw new Error(`Unsupported lesson format: ${format}`);
    }
    throwIfAborted(signal);
    updateProgress(onProgress, 92, "حفظ الملف…");
    downloadBlob(content, mime, `${sanitizeFilename(payload.title)}.${extension}`);
    updateProgress(onProgress, 100, "اكتمل التنزيل.");
    showNotification("تم التنزيل", description, "success");
    return true;
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") {
      showNotification("تم الإلغاء", "أُلغيت عملية تحميل الدرس.", "info");
      return false;
    }
    console.error("[lesson-download] export failed:", error);
    showNotification("تعذّر التنزيل", error?.message || "تعذّر تصدير الدرس.", "error");
    return false;
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.removeAttribute("aria-busy");
      triggerBtn.innerHTML = originalMarkup || "تنزيل";
    }
  }
}

async function prepareLessonPayload(lesson, { skipProtection = false, signal, onProgress } = {}) {
  throwIfAborted(signal);
  let payload = lessonPayload(lesson);
  updateProgress(onProgress, 12, "التحقق من صلاحية تحميل الدرس…");
  if (!skipProtection && isLessonProtected(lesson)) {
    const isLocal = Boolean(lesson.lesson || lesson.meta?.type === "lesson" || /^user_lesson_/i.test(String(lesson.id || "")));
    if (isLocal) {
      const row = localRowFromLesson(lesson);
      const password = await requestLessonPassword({
        title: lesson.title || lesson.meta?.title || "هذا الدرس",
        verify: (candidate) => verifyLocalLessonPassword(row, candidate),
        submitLabel: "تنزيل",
        signal,
      });
      throwIfAborted(signal);
      if (!password) return null;
    } else {
      let unlocked = null;
      const password = await requestLessonPassword({
        title: lesson.title || "هذا الدرس",
        verify: async (candidate) => {
          unlocked = await unlockRemoteLesson(lesson.id || lesson.slug, candidate, { signal });
          return Boolean(unlocked);
        },
        submitLabel: "تنزيل",
        signal,
      });
      throwIfAborted(signal);
      if (!password || !unlocked) return null;
      payload = lessonPayload(unlocked);
    }
  }

  // Catalog lesson cards carry summary metadata only. Resolve the published
  // content lazily when the visitor actually chooses an export format.
  if (!lesson.lesson && !payload.content?.sections?.length) {
    throwIfAborted(signal);
    updateProgress(onProgress, 34, "تحميل محتوى الدرس…");
    const supabase = await ensureSharedSupabaseClient();
    throwIfAborted(signal);
    if (!supabase) throw new Error("تعذّر الاتصال بقاعدة البيانات.");
    let query = supabase
      .from("lesson_public")
      .select("id, title, description, source, content, reader_prefs_default");
    query = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(lesson.id || ""))
      ? query.eq("id", lesson.id)
      : query.eq("slug", lesson.slug || lesson.id);
    if (signal && typeof query.abortSignal === "function") query = query.abortSignal(signal);
    const { data, error } = await query.maybeSingle();
    throwIfAborted(signal);
    if (error) throw error;
    if (!data?.content) throw new Error("تعذّر تحميل محتوى الدرس للتنزيل.");
    payload = lessonPayload({ ...lesson, ...data });
  }
  updateProgress(onProgress, 44, "تم تجهيز محتوى الدرس.");
  return payload;
}

export function lessonPayload(lesson) {
  const content = lesson?.content ?? lesson?.lesson ?? { sections: [] };
  return {
    id: lesson?.id || lesson?.dbId || "",
    title: lesson?.title || lesson?.meta?.title || "درس بدون عنوان",
    description: lesson?.description || lesson?.meta?.description || "",
    source: lesson?.source || lesson?.meta?.source || "",
    slug: lesson?.slug || "",
    createdAt: lesson?.created_at || lesson?.createdAt || lesson?.meta?.createdAt || "",
    reader_prefs_default: lesson?.reader_prefs_default || lesson?.readerPrefsDefault || {},
    content,
  };
}

export async function buildStandaloneLessonHtml(payload, { signal, onProgress } = {}) {
  throwIfAborted(signal);
  updateProgress(onProgress, 58, "تنسيق صفحة الدرس…");
  const normalized = normalizeLessonContent(payload.content);
  const questionLabels = new Map();
  const allQuestions = normalized.sections.flatMap((section) =>
    section.blocks.filter((block) => block?.type === "question" && block.id),
  );
  allQuestions.forEach((question, index) => {
    questionLabels.set(question.id, { index: index + 1, total: allQuestions.length });
  });
  const [lessonCss, markdownCss] = await Promise.all([
    fetch(new URL("../lesson/lesson.css", import.meta.url), { signal }).then(readStylesheet),
    fetch(new URL("../../styles/markdown.css", import.meta.url), { signal }).then(readStylesheet),
  ]);
  throwIfAborted(signal);
  updateProgress(onProgress, 78, "إضافة التفاعلات ومحتوى الدرس…");
  const ctx = { lessonId: "__lesson_export__", quizLookup: new Map(), lessonLookup: new Map(), questionLabels };
  // Embedded quiz/lesson references: the downloaded file can't resolve them
  // from the platform, so seed the lookups from the block itself (otherwise the
  // card renders as "unavailable" with a disabled start button) and turn the
  // start button into a plain link back to the platform.
  const siteOrigin = (typeof location !== "undefined" && /^https?:/.test(location.origin)) ? location.origin : "";
  normalized.sections.forEach((section) => section.blocks.forEach((block) => {
    if (block?.quizId) {
      const id = String(block.quizId || "").trim();
      if (id) ctx.quizLookup.set(id, { id, title: block.title || "امتحان" });
    } else if (block?.lessonId) {
      const id = String(block.lessonId).trim();
      if (id) ctx.lessonLookup.set(id, { id, title: block.title || "درس" });
    }
  }));
  const linkifyReferenceCard = (markup) => markup.replace(
    /<button type="button" class="lesson-ref-card__action lesson-ref-card__action--start" data-reference-kind="(quiz|lesson)"[^>]*data-reference-id="([^"]*)"[^>]*>([\s\S]*?)<\/button>/g,
    (_m, kind, id, inner) => `<a class="lesson-ref-card__action lesson-ref-card__action--start" href="${siteOrigin}/${kind}/${id}" target="_blank" rel="noopener">${inner}</a>`,
  ).replace(/<button type="button" class="lesson-ref-card__action lesson-ref-card__action--(?:download|info|ask)"[\s\S]*?<\/button>/g, "");
  const sections = normalized.sections.map((section, sectionIndex) => {
    const blocks = section.blocks.map((block) => {
      let markup = renderBlock(block, ctx);
      if (markup.includes("lesson-ref-card__action")) markup = linkifyReferenceCard(markup);
      if (block?.type === "question" && block.id) {
        const revealRule = escapeHtml(JSON.stringify({
          onCorrect: block.onCorrect || null,
          onWrong: block.onWrong || null,
        }));
        markup = markup.replace(`data-question-id="${escapeHtml(block.id)}"`, `data-question-id="${escapeHtml(block.id)}" data-reveal-rule="${revealRule}"`);
      }
      return markup;
    }).join("");
    const title = section.title || `قسم ${sectionIndex + 1}`;
    return `<section class="lesson-section" data-section-id="${escapeHtml(section.id)}"${section.defaultHidden ? " hidden" : ""}><div class="lesson-section__header"><h2 class="lesson-section__title">${escapeHtml(title)}</h2></div><div class="lesson-section__body">${blocks}</div></section>`;
  }).join("");
  const title = escapeHtml(payload.title || "درس بدون عنوان");
  const descriptionHtml = payload.description
    ? `<p class="lesson-view__description" dir="auto">${escapeHtml(payload.description)}</p>`
    : "";
  const questionTotal = allQuestions.length;
  const blockTotal = normalized.sections.reduce((n, section) => n + section.blocks.length, 0);
  let createdLabel = "";
  if (payload.createdAt) {
    const d = new Date(payload.createdAt);
    if (!Number.isNaN(d.getTime())) createdLabel = d.toLocaleDateString("en-GB");
  }
  const onlineUrl = siteOrigin && payload.id ? `${siteOrigin}/lesson/${encodeURIComponent(payload.slug || payload.id)}` : "";
  const infoRows = [
    ["الأقسام", String(normalized.sections.length)],
    ["الأسئلة المدمجة", questionTotal ? String(questionTotal) : ""],
    ["عدد العناصر", String(blockTotal)],
    ["التاريخ", createdLabel],
    ["المصدر", payload.source || ""],
  ].filter(([, v]) => v);
  const infoDialogHtml = `<dialog class="lesson-export-info" dir="rtl"><div class="lesson-export-info__head"><h2>معلومات الدرس</h2><button type="button" data-lesson-info-close aria-label="إغلاق">✕</button></div><h3 dir="auto">${title}</h3>${payload.description ? `<p dir="auto">${escapeHtml(payload.description)}</p>` : ""}<dl>${infoRows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd dir="auto">${escapeHtml(v)}</dd>`).join("")}</dl>${onlineUrl ? `<a class="lesson-export-info__link" href="${escapeHtml(onlineUrl)}" target="_blank" rel="noopener">فتح الدرس على المنصة</a>` : ""}</dialog>`;
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${markdownCss}\n${lessonCss}
:root{color-scheme:light;--color-primary:#2563eb;--color-primary-light:#dbeafe;--color-border:#d1d5db;--color-text-primary:#171717;--color-text-secondary:#52525b;--color-background:#fff;--color-background-secondary:#f4f4f5}
body{max-width:900px;margin:0 auto;padding:24px;font-family:Tahoma,Arial,sans-serif;color:#171717;background:#fff}
a.lesson-ref-card__action{text-decoration:none}
.lesson-view__description{margin:-.75rem 0 1rem;color:#52525b;line-height:1.7}
.lesson-export-info-btn{margin:0 0 1rem;padding:.4rem .9rem;border:1px solid #d1d5db;border-radius:8px;background:#fff;font:inherit;cursor:pointer}
.lesson-export-info{max-width:min(480px,92vw);border:0;border-radius:16px;padding:1.25rem;box-shadow:0 20px 50px rgba(0,0,0,.25)}
.lesson-export-info::backdrop{background:rgba(0,0,0,.5)}
.lesson-export-info__head{display:flex;justify-content:space-between;align-items:center}.lesson-export-info__head h2{margin:0;font-size:1.1rem}
.lesson-export-info__head button{border:0;background:none;font-size:1.1rem;cursor:pointer}
.lesson-export-info dl{display:grid;grid-template-columns:auto 1fr;gap:.4rem 1rem;margin:1rem 0}.lesson-export-info dt{color:#52525b;font-weight:700}.lesson-export-info dd{margin:0}
.lesson-export-info__link{color:#2563eb}.lesson-view__title{margin:0 0 1.5rem}.lesson-section[hidden]{display:none}
.lesson-question__actions{display:none}
:root{--color-success:#10b981;--color-success-light:#d1fae5;--color-error:#ef4444;--color-error-light:#fee2e2;--color-surface:#fff;--color-border-light:#e5e7eb;--gradient-accent:linear-gradient(118deg,#2563eb,#7c3aed);--shadow-sm:0 1px 2px rgba(0,0,0,.08);--shadow-md:0 4px 10px rgba(0,0,0,.1);--shadow-lg:0 8px 20px rgba(0,0,0,.12);--shadow-xl:0 10px 30px rgba(0,0,0,.08)}
@media(max-width:600px){body{padding:14px}}
@media print{body{max-width:none;padding:0}.lesson-section[hidden]{display:block!important}.lesson-question__option{color:#111}.lesson-question__check-btn,.lesson-question__essay-check-btn{display:none}.lesson-question__feedback[hidden]{display:block!important}.lesson-question__formal-answer[hidden]{display:flex!important}.lesson-question__formal-score:empty{display:none}}</style>
</head><body><main class="lesson-view"><header class="lesson-view__header"><h1 class="lesson-view__title">${title}</h1>${descriptionHtml}<button type="button" class="lesson-export-info-btn" data-lesson-info-open>معلومات الدرس</button></header><div class="lesson-view__body">${sections}</div></main>
${infoDialogHtml}
<script>${LESSON_INTERACTION_SCRIPT}</script>${essayOcrTags(normalized.sections.some((s) => s.blocks.some((b) => b.questionKind === "essay")))}</body></html>`;
}

function readStylesheet(response) {
  if (!response.ok) throw new Error(`Could not load lesson export styles (${response.status}).`);
  return response.text();
}

function openLessonDownloadOptions(lesson, triggerBtn) {
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay download-modal-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "lessonDownloadTitle");
  const modal = document.createElement("div");
  modal.className = "modal-card dl-modal-card lesson-dl-modal-card";
  const header = document.createElement("div");
  header.className = "modal-header";
  header.innerHTML = `
    <h2 id="lessonDownloadTitle"><svg xmlns="http://www.w3.org/2000/svg" class="page-data-lucide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/></svg> تحميل الدرس</h2>
    <button type="button" class="close-btn dl-close" aria-label="إغلاق"><svg xmlns="http://www.w3.org/2000/svg" class="page-data-lucide" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>`;
  const grid = document.createElement("div");
  grid.className = "mode-grid lesson-dl-grid";
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "خيارات تحميل الدرس");
  const progressPanel = document.createElement("div");
  progressPanel.className = "dl-progress-panel";
  progressPanel.style.display = "none";
  progressPanel.innerHTML = `
    <img class="dl-progress-icon" src="" alt="" aria-hidden="true">
    <div class="dl-progress-label" role="status" aria-live="polite"></div>
    <div class="dl-progress-track" role="progressbar" aria-label="تقدم تجهيز الدرس" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="dl-progress-fill"></div></div>
    <div class="dl-progress-pct">0%</div>
    <button type="button" class="dl-progress-cancel">إلغاء</button>`;
  const voicePanel = document.createElement("div");
  voicePanel.className = "lesson-dl-voice-panel";
  voicePanel.style.display = "none";
  const progressIcon = progressPanel.querySelector(".dl-progress-icon");
  const progressLabel = progressPanel.querySelector(".dl-progress-label");
  const progressTrack = progressPanel.querySelector(".dl-progress-track");
  const progressFill = progressPanel.querySelector(".dl-progress-fill");
  const progressPct = progressPanel.querySelector(".dl-progress-pct");
  const cancelButton = progressPanel.querySelector(".dl-progress-cancel");
  let printDialogActive = false;
  let activeController = null;

  const setProgress = (percent, label) => {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    progressFill.style.width = `${value}%`;
    progressPct.textContent = `${value}%`;
    progressTrack.setAttribute("aria-valuenow", String(value));
    if (label) progressLabel.textContent = label;
  };

  const close = () => {
    if (printDialogActive) return;
    activeController?.abort();
    document.removeEventListener("keydown", onKeyDown);
    overlay.remove();
  };
  const runDownload = async (format, iconUrl, label) => {
    const controller = new AbortController();
    activeController = controller;
    grid.style.display = "none";
    progressPanel.style.display = "flex";
    progressIcon.src = iconUrl;
    progressIcon.onerror = () => { progressIcon.style.visibility = "hidden"; };
    progressIcon.style.visibility = "";
    cancelButton.disabled = false;
    cancelButton.textContent = "إلغاء";
    cancelButton.removeAttribute("title");
    printDialogActive = false;
    cancelButton.classList.remove("dl-progress-cancelling");
    setProgress(0, `تجهيز ${label}…`);
    const cancel = () => {
      controller.abort();
      cancelButton.disabled = true;
      cancelButton.textContent = "جارٍ الإلغاء…";
      cancelButton.classList.add("dl-progress-cancelling");
    };
    cancelButton.addEventListener("click", cancel, { once: true });
    let completed = false;
    try {
      completed = await downloadLesson(lesson, triggerBtn, {
        format,
        signal: controller.signal,
        onProgress: (percent, message) => {
          setProgress(percent, message);
          if (message?.startsWith("استخدم نافذة الطباعة")) {
            printDialogActive = true;
            cancelButton.disabled = true;
            cancelButton.textContent = "في نافذة الطباعة";
            cancelButton.title = "أغلق نافذة الطباعة لإكمال أو إلغاء العملية.";
          }
        },
      });
    } finally {
      cancelButton.removeEventListener("click", cancel);
      activeController = null;
      printDialogActive = false;
      if (overlay.isConnected) {
        if (completed) close();
        else {
          progressPanel.style.display = "none";
          grid.style.display = "";
        }
      }
    }
  };

  const openVoiceScriptPanel = () => {
    let mathLang = "en";
    let fetchSeq = 0;

    const showGrid = () => {
      activeController?.abort();
      activeController = null;
      voicePanel.style.display = "none";
      grid.style.display = "";
    };

    const CHECK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
    const BACK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;
    const loadingMarkup = () => `
      <div class="lesson-dl-voice-loading" role="status" aria-live="polite" aria-label="جارٍ تجهيز سكريبتات الفيديو">
        <div class="lesson-dl-voice-loading__head">
          <span class="lesson-dl-voice-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
          <span>جارٍ تجهيز الأجزاء لـ ElevenLabs…</span>
        </div>
        <div class="lesson-dl-voice-skeleton-row" aria-hidden="true">
          <div class="lesson-dl-voice-skeleton-info">
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--name"></span>
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--sub"></span>
          </div>
          <div class="lesson-dl-voice-skeleton-btns">
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--btn"></span>
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--btn"></span>
          </div>
        </div>
        <div class="lesson-dl-voice-skeleton-row" aria-hidden="true">
          <div class="lesson-dl-voice-skeleton-info">
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--name"></span>
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--sub"></span>
          </div>
          <div class="lesson-dl-voice-skeleton-btns">
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--btn"></span>
            <span class="lesson-dl-voice-skel lesson-dl-voice-skel--btn"></span>
          </div>
        </div>
      </div>`;

    const renderShell = () => {
      voicePanel.innerHTML = `
        <div class="lesson-dl-voice-topbar">
          <button type="button" class="lesson-dl-voice-back" data-voice-back>${BACK_ICON_SVG}<span>رجوع</span></button>
          <label class="lesson-dl-voice-lang">
            <span>لغة نطق المعادلات:</span>
            <select data-voice-math-lang>
              <option value="en"${mathLang === "en" ? " selected" : ""}>English (موصى به)</option>
              <option value="ar"${mathLang === "ar" ? " selected" : ""}>العربية</option>
            </select>
          </label>
        </div>
        <ol class="lesson-dl-voice-steps">
          <li>نزّل ملفات السكريبت الجاهزة لتوليد الصوت بـ ElevenLabs.</li>
          <li>استخرج التوقيتات بـ Google Colab (Force Alignment).</li>
          <li>ارفع ملفات الصوت والتوقيتات لـ Claude</li>
          <li>استخدم برومبت <code>lesson_video_with_voice</code> من الـ MCP.</li>
        </ol>
        <div class="lesson-dl-voice-colab">
          <div class="lesson-dl-voice-colab__head">
            <div class="lesson-dl-voice-colab__title">نوتبوك Google Colab (Force Alignment)</div>
            <a class="lesson-dl-voice-btn" href="${FORCE_ALIGNMENT_NOTEBOOK_URL}" download="${FORCE_ALIGNMENT_NOTEBOOK_FILENAME}" data-voice-dl-colab>${DOWNLOAD_TXT_ICON_SVG}<span>تحميل النوتبوك</span></a>
          </div>
          <ul class="lesson-dl-voice-colab__notes">
            <li><strong>GPU:</strong> غير مطلوب — <strong>CPU يكفي</strong> (المعالجة تتم عبر ElevenLabs API).</li>
            <li><strong>مفتاح API:</strong> من ElevenLabs ← <code>API Keys</code> ← <code>Create API Key</code>. لا تحتاج لإضافته في Secrets؛ الخلية الرابعة تطلب المفتاح مباشرة عبر حقل مخفي (<code>ElevenLabs API key:</code>).</li>
            <li><strong>الاستخدام:</strong> افتح النوتبوك في Colab وشغّل الخلايا، ارفع ملفات الصوت (<code>.mp3/.wav/.mp4/.m4a</code>) مع ملفات السكريبت المطابقة (<code>part1.txt</code>...)، ثم ألصق مفتاح API — سيُنزَّل <code>timings.zip</code> ويحتوي على ملفات <code>.json</code> و<code>.srt</code>.</li>
          </ul>
        </div>
        <div class="lesson-dl-voice-content" data-voice-content>${loadingMarkup()}</div>`;
      voicePanel.querySelector("[data-voice-back]")?.addEventListener("click", showGrid);
      voicePanel.querySelector("[data-voice-math-lang]")?.addEventListener("change", (event) => {
        mathLang = event.target.value === "ar" ? "ar" : "en";
        void loadScripts();
      });
    };

    const loadScripts = async () => {
      const mine = ++fetchSeq;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      const content = voicePanel.querySelector("[data-voice-content]");
      if (content) content.innerHTML = loadingMarkup();
      try {
        const data = await fetchLessonVoiceScripts(lesson, { mathLang, signal: controller.signal });
        if (mine !== fetchSeq || !overlay.isConnected) return;
        const listHtml = data.parts.map((p) => `
          <li class="lesson-dl-voice-row" data-part="${p.part}">
            <div class="lesson-dl-voice-info">
              <span class="lesson-dl-voice-name">${escapeHtml(p.filename)}</span>
              <span class="lesson-dl-voice-sub">${p.segmentCount} مقطع • ~${p.estimatedMinutes} دقيقة</span>
            </div>
            <div class="lesson-dl-voice-actions">
              <button type="button" class="lesson-dl-voice-btn lesson-dl-voice-btn--icon" data-voice-copy="${p.part}" aria-label="نسخ ${escapeHtml(p.filename)}" title="نسخ">${COPY_TEXT_ICON_SVG}</button>
              <button type="button" class="lesson-dl-voice-btn lesson-dl-voice-btn--primary lesson-dl-voice-btn--icon" data-voice-dl="${p.part}" aria-label="تنزيل ${escapeHtml(p.filename)}" title="تنزيل">${DOWNLOAD_TXT_ICON_SVG}</button>
            </div>
          </li>`).join("");
        const partsCountLabel = data.partCount === 1 ? "جزء واحد" : data.partCount === 2 ? "جزآن" : `${data.partCount} أجزاء`;
        const langLabel = data.language ? ` • اللغة: ${data.language === "en" ? "EN" : "AR"}` : "";
        content.innerHTML = `
          <div class="lesson-dl-voice-meta">
            <span>${partsCountLabel} • الإجمالي ~${data.totalMinutes} دقيقة${langLabel}</span>
            ${data.partCount > 1 ? `<button type="button" class="lesson-dl-voice-btn lesson-dl-voice-btn--primary" data-voice-dl-all>${DOWNLOAD_TXT_ICON_SVG}<span>الكل</span></button>` : ""}
          </div>
          <ul class="lesson-dl-voice-list">${listHtml}</ul>`;

        content.querySelectorAll("[data-voice-copy]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const part = data.parts.find((p) => String(p.part) === btn.dataset.voiceCopy);
            if (!part) return;
            try {
              await copyTextWithFallback(part.text);
              btn.innerHTML = CHECK_ICON_SVG;
              btn.classList.add("is-copied");
              showNotification("تم النسخ", `تم نسخ محتوى ${part.filename} جاهزاً لـ ElevenLabs.`, "success");
              setTimeout(() => {
                if (!btn.isConnected) return;
                btn.innerHTML = COPY_TEXT_ICON_SVG;
                btn.classList.remove("is-copied");
              }, 1800);
            } catch {
              showNotification("تعذّر النسخ", "تعذّر نسخ السكريبت.", "error");
            }
          });
        });

        content.querySelectorAll("[data-voice-dl]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const part = data.parts.find((p) => String(p.part) === btn.dataset.voiceDl);
            if (!part) return;
            downloadBlob(part.text, "text/plain;charset=utf-8", part.filename);
            showNotification("تم التنزيل", `تم تنزيل ${part.filename}.`, "success");
          });
        });

        const dlAll = content.querySelector("[data-voice-dl-all]");
        dlAll?.addEventListener("click", async () => {
          dlAll.disabled = true;
          try {
            for (let i = 0; i < data.parts.length; i++) {
              const part = data.parts[i];
              downloadBlob(part.text, "text/plain;charset=utf-8", part.filename);
              if (i < data.parts.length - 1) await new Promise((r) => setTimeout(r, 250));
            }
            showNotification("تم التنزيل", `تم تنزيل ${data.parts.length} ملفات سكريبت.`, "success");
          } finally {
            dlAll.disabled = false;
          }
        });
      } catch (error) {
        if (controller.signal.aborted || error?.name === "AbortError") return;
        if (mine !== fetchSeq || !overlay.isConnected) return;
        content.innerHTML = `
          <div class="lesson-dl-voice-status" data-kind="error" role="alert">
            <p>${escapeHtml(error?.message || "تعذّر تجهيز سكريبت الفيديو.")}</p>
            <button type="button" class="lesson-dl-voice-btn" data-voice-retry>إعادة المحاولة</button>
          </div>`;
        content.querySelector("[data-voice-retry]")?.addEventListener("click", () => void loadScripts());
      } finally {
        if (activeController === controller) activeController = null;
      }
    };

    grid.style.display = "none";
    voicePanel.style.display = "flex";
    renderShell();
    void loadScripts();
  };

  const formats = [
    { format: "html", label: "HTML", extension: ".html", icon: HTML5_ICON_SVG, iconUrl: HTML_ICON_DATA_URL, copy: true },
    { format: "pdf", label: "PDF", extension: ".pdf", icon: PDF_ICON_SVG, iconUrl: PDF_ICON_DATA_URL, copy: false },
    { format: "json", label: "JSON", extension: ".json", icon: JSON_FILE_ICON_SVG, iconUrl: JSON_ICON_DATA_URL, copy: true },
  ];
  for (const option of formats) {
    grid.appendChild(buildExportCard({
      format: option.format,
      label: option.label,
      extension: option.extension,
      icon: option.icon,
      canCopy: option.copy,
      onDownload: () => runDownload(option.format, option.iconUrl, option.label),
      onCopy: async () => {
        const payload = await prepareLessonPayload(lesson);
        if (!payload) throw new Error("COPY_CANCELLED");
        return option.format === "json"
          ? JSON.stringify(payload, null, 2)
          : await buildStandaloneLessonHtml(payload);
      },
    }));
  }
  grid.appendChild(buildExportCard({
    format: "voice-script",
    label: "سكريبت فيديو",
    extension: ".txt",
    icon: VOICE_SCRIPT_ICON_SVG,
    canCopy: false,
    onDownload: async () => openVoiceScriptPanel(),
    onCopy: async () => {
      const data = await fetchLessonVoiceScripts(lesson);
      return data.parts.length === 1
        ? data.parts[0].text
        : data.parts.map((p) => `--- ${p.filename} ---\n${p.text}`).join("\n\n");
    },
  }));
  const sourceActions = buildSourceActions(lesson?.source || lesson?.meta?.source);
  if (sourceActions) grid.appendChild(sourceActions);

  modal.append(header, grid, voicePanel, progressPanel);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  const onKeyDown = (event) => {
    if (event.key === "Escape") close();
  };
  document.addEventListener("keydown", onKeyDown);
  modal.querySelector(".dl-close").addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
}

async function printLessonAsPdf(payload, { signal, onPrintReady, onProgress } = {}) {
  const html = await buildStandaloneLessonHtml(payload, { signal, onProgress });
  throwIfAborted(signal);
  const printable = html.replace("</head>", `<style>@media print{ @page{size:A4;margin:16mm} body{max-width:none;padding:0} .lesson-section[hidden]{display:block!important} .lesson-question__check-btn,.lesson-question__essay-check-btn{display:none!important} .lesson-question__feedback[hidden]{display:block!important} .lesson-question__formal-answer[hidden]{display:flex!important} .lesson-question__formal-score:empty{display:none} .lesson-question__actions{display:none!important} .lesson-section,.lesson-question{break-inside:avoid-page} }</style></head>`);
  await new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    document.body.appendChild(iframe);
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException("The export was cancelled.", "AbortError"));
    };
    const cleanup = () => setTimeout(() => iframe.remove(), 1000);
    signal?.addEventListener("abort", abort, { once: true });
    iframe.onerror = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      cleanup();
      reject(new Error("Failed to load the lesson PDF print view."));
    };
    iframe.onload = () => {
      try {
        const win = iframe.contentWindow;
        win.addEventListener("afterprint", cleanup, { once: true });
        win.focus();
        onPrintReady?.();
        win.print();
        settled = true;
        signal?.removeEventListener("abort", abort);
        resolve();
        setTimeout(cleanup, 60000);
      } catch (error) {
        if (!settled) {
          settled = true;
          signal?.removeEventListener("abort", abort);
          cleanup();
          reject(error);
        }
      }
    };
    iframe.srcdoc = printable;
  });
}

function downloadBlob(content, mime, filename) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilename(name) {
  return String(name || "lesson")
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100) || "lesson";
}
