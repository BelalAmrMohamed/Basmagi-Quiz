import { LIBRARY_KEY } from "../../shared/library-key.js";
import { getFromStorage, setInStorage } from "../../shared/storage-helpers.js";
import { showNotification } from "../../components/notifications/notifications.js";
import { hasSameLevelCollision, currentFolderId } from "./user-content-folders.js";
import { renderUserContentView } from "./user-content-view.js";
import { wireModalDismiss, fadeOutAndRemove } from "./modal-utils.js";
import { normalizeLessonJson } from "../lesson/lesson-json.js";

const LESSON_CREATION_PROMPT = `Create a complete lesson as valid JSON. Write the lesson in the language requested by the user or the language of the requested lesson; if no language is specified, use the language of the request.

Use this exact structure:
\`\`\`json
{
  "title": "Lesson title",
  "description": "Short optional description",
  "source": "https://... (Direct URL or link to the source lecture/drive/book; must be a link whenever available)",
  "sections": [
    {
      "title": "Section title",
      "blocks": [
        { "type": "markdown", "body": "Lesson content in Markdown..." },
        {
          "type": "question",
          "questionKind": "mcq",
          "prompt": "Question text",
          "options": ["Option A", "Option B", "Option C"],
          "correctIndex": 1,
          "multiSelect": false,
          "explanation": "Why the answer is correct"
        },
        {
          "type": "question",
          "questionKind": "essay",
          "prompt": "Essay question",
          "modelAnswer": "A complete model answer",
          "explanation": "Optional guidance"
        },
        {
          "type": "question",
          "questionKind": "complete",
          "prompt": "Fill-in-the-blank: the capital of Egypt is {{Cairo|القاهرة}}.",
          "strictMatch": false,
          "explanation": "Optional guidance"
        }
      ]
    }
  ]
}
\`\`\`
Create multiple logically ordered sections as needed. Each section may contain multiple Markdown blocks and embedded interactive questions. For single-answer MCQs use one zero-based correctIndex; for multiple-answer MCQs use "multiSelect": true and a zero-based "correctIndexes" array instead. Every MCQ must have 2-8 options, a correct answer, and a useful explanation. Every essay question must include a complete modelAnswer (Students Answers will be rated based on it using keyword matching). The "source" MUST be a direct link/URL (e.g. Google Drive link to lecture slides or PDF). Math: Every formula, variable, exponent, fraction, root, Greek letter or math symbol anywhere in the lesson (Markdown bodies, prompts, options, modelAnswer, explanation) must be LaTeX: $...$ inline, $$...$$ display. Never plain text (x^2, sqrt(x), 1/2, x², √, ≤). Escape backslashes in JSON (\\\\frac). Never put a sentence or note in "source" (only a link, or an empty string). A section may contain at most 40 blocks; split longer sections. lesson-reference blocks need the UUID of a published lesson. Keep the lesson accurate, clear, appropriately detailed, and useful for studying. Return valid JSON.`;

export function openInlineCreateLessonModal() {
  if (!document.getElementById("modal-pop-in-style")) {
    const style = document.createElement("style");
    style.id = "modal-pop-in-style";
    style.textContent = `
      @keyframes modalPopIn {
        to { transform: translateY(0); opacity: 1; }
      }
    `;
    document.head.appendChild(style);
  }

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "inlineCreateLessonTitle");
  overlay.style.cssText = `
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    background: rgba(0, 0, 0, 0.6);
  `;

  const modalCard = document.createElement("div");
  modalCard.className = "modal-card create-quiz-inline-modal";
  modalCard.innerHTML = `
    <div class="create-quiz-modal__header">
      <h2 id="inlineCreateLessonTitle" class="create-quiz-modal__title">
        <svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5Z"/><path d="M8 7h8M8 11h8M8 15h5"/></svg>
        إنشاء درس جديد
      </h2>
      <button type="button" id="inlineLessonPrompt" class="create-quiz-modal__copy-prompt-btn" aria-label="نسخ برومبت إنشاء درس">Prompt</button>
      <button type="button" id="inlineLessonClose" class="create-quiz-modal__close-btn" aria-label="إغلاق">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
      </button>
    </div>
    <p class="create-quiz-modal__subtitle">الصق JSON للدرس كاملاً، بما يشمل العنوان والأقسام والأسئلة المدمجة.</p>
    <div class="create-quiz-modal__form-group create-quiz-modal__form-group--content">
      <label for="inlineLessonJson" class="create-quiz-modal__label">JSON الدرس</label>
      <textarea id="inlineLessonJson" class="create-quiz-modal__textarea" rows="11" spellcheck="false" dir="ltr" placeholder='{"title":"...","description":"...","source":"https://...","sections":[{"title":"...","blocks":[{"type":"markdown","body":"..."}]}]}'></textarea>
    </div>
    <div class="create-quiz-modal__actions">
      <div class="create-quiz-modal__main-actions">
        <button type="button" id="inlineLessonCreate" class="inline-quiz-btn create-quiz-modal__btn create-quiz-modal__btn--create">إنشاء الدرس ✨</button>
      </div>
    </div>
  `;
  overlay.appendChild(modalCard);
  document.body.appendChild(overlay);

  const lessonJsonInput = modalCard.querySelector("#inlineLessonJson");
  const close = wireModalDismiss(overlay, () => fadeOutAndRemove(overlay, modalCard), { dismissOnBackdrop: false });
  modalCard.querySelector("#inlineLessonClose").addEventListener("click", close);

  modalCard.querySelector("#inlineLessonPrompt").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(LESSON_CREATION_PROMPT);
      showNotification("تم نسخ البرومبت", "الصقه في أداة الذكاء الاصطناعي لكتابة محتوى الدرس.", "success");
    } catch (error) {
      console.error("[create-lesson-modal] clipboard copy failed:", error);
      showNotification("تعذّر نسخ البرومبت", "انسخ البرومبت يدوياً أو اسمح للمتصفح باستخدام الحافظة.", "error");
    }
  });

  const createLesson = () => {
    let lesson;
    try {
      lesson = normalizeLessonJson(JSON.parse(lessonJsonInput.value));
    } catch (error) {
      const isJsonError = error instanceof SyntaxError;
      if (!isJsonError) console.error("[create-lesson-modal] invalid lesson JSON:", error);
      showNotification(
        isJsonError ? "JSON غير صالح" : "بيانات الدرس غير صالحة",
        isJsonError ? "تحقق من صياغة JSON ثم حاول مرة أخرى." : error.userMessage || error.message,
        "warning",
      );
      lessonJsonInput.focus();
      return;
    }
    const { title, description, source, sections, questionCount } = lesson;

    let userItems;
    try {
      const stored = JSON.parse(getFromStorage(LIBRARY_KEY, "[]"));
      if (!Array.isArray(stored)) throw new Error("بيانات محتواي ليست قائمة صالحة.");
      userItems = stored;
    } catch (error) {
      console.error("[create-lesson-modal] workspace read failed:", error);
      showNotification("تعذّرت قراءة محتواي", "تعذّر تحميل العناصر المحفوظة. أصلح البيانات ثم حاول مجدداً.", "error");
      return;
    }

    const targetParentId = currentFolderId || null;
    if (hasSameLevelCollision(userItems, { type: "lesson", title, parentId: targetParentId })) {
      showNotification(
        "تعذّر إنشاء الدرس",
        targetParentId
          ? "يوجد درس بنفس الاسم في هذا المجلد بالفعل. اختر اسماً مختلفاً."
          : "يوجد درس بالاسم نفسه في المستوى الرئيسي من محتواي.",
        "warning",
      );
      return;
    }

    const id = `user_lesson_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    userItems.push({
      id,
      meta: {
        type: "lesson",
        title,
        parentId: targetParentId,
        createdAt: new Date().toLocaleString("en-US"),
        updatedAt: now,
        readerPrefs: { fontId: "default" },
        description,
        source,
        passwordProtected: false,
      },
      stats: { questionCount, sectionCount: sections.length },
      lesson: { sections },
      passwordHash: null,
      questions: [],
    });

    if (!setInStorage(LIBRARY_KEY, JSON.stringify(userItems))) {
      showNotification("تعذّر حفظ الدرس", "تعذّر حفظ الدرس محلياً. قد تكون مساحة التخزين ممتلئة.", "error");
      return;
    }
    close();
    renderUserContentView();
    showNotification(
      "تم إنشاء الدرس",
      targetParentId
        ? "تم إنشاء الدرس وإضافته إلى هذا المجلد بنجاح."
        : 'يمكنك العثور عليه في "محتواي".',
      "success",
    );
  };

  modalCard.querySelector("#inlineLessonCreate").addEventListener("click", createLesson);
  setTimeout(() => lessonJsonInput.focus(), 50);
}
