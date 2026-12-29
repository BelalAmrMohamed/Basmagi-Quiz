// =============================================================================
// public/src/components/ai-agent/ai-agent-suggested-prompts.js
// Default "quick prompt" chips shown above the chat input before the user
// sends their first message — one tap fills + sends that exact text.
// Modernized for multi-tool agentic workflows: chaining search, creation,
// in-place editing, folder organization, interactive notebooks, and lessons.
// =============================================================================

/**
 * A panel's `suggestedPrompts` is either a flat list of strings or a list of groups
 * `{ label, prompts: string[] }` (shown as tabs, a few prompts under each). This turns both
 * into groups; a flat list becomes ONE unlabeled group (rendered as plain chips, as before).
 * @param {Array<string|{label?:string, prompts:string[]}>} input
 * @returns {Array<{label:string, prompts:string[]}>}
 */
export function normalizeSuggestions(input) {
  if (!Array.isArray(input)) return [];
  const loose = input.filter((x) => typeof x === "string" && x.trim());
  const groups = input
    .filter((x) => x && typeof x === "object" && Array.isArray(x.prompts))
    .map((g) => ({ label: String(g.label || "").trim(), prompts: g.prompts.filter((p) => typeof p === "string" && p.trim()) }))
    .filter((g) => g.prompts.length);
  return loose.length ? [{ label: "", prompts: loose }, ...groups] : groups;
}

// «محتواي» home: one tab per capability so the range of tools is visible at a glance.
export const HOME_PAGE_SUGGESTED_PROMPTS = [
  {
    label: "مراجعة",
    prompts: [
      "راجع سجل امتحاناتي وأخطائي، وحدد أضعف 3 مواضيع، ثم أنشئ لي امتحانًا علاجيًا عليها.",
      "ضع لي خطة مذاكرة للامتحان القادم من محتواي، واسألني أولًا عن المادة والموعد.",
      "تذكّر طريقة المذاكرة التي أفضلها: اسألني سؤالين ثم احفظها في الذاكرة.",
    ],
  },
  {
    label: "امتحانات",
    prompts: [
      "أنشئ امتحانًا من الملف المرفق يجمع اختيار من متعدد وأكمل ومقالي بنموذج إجابة.",
      "افحص آخر امتحان أنشأته: راجع الإجابات وحسّن المشتتات وأضف الشروحات الناقصة.",
      "اسألني بضعة أسئلة سريعة عن المطلوب، ثم أنشئ لي امتحانًا على مقاسي.",
    ],
  },
  {
    label: "دروس وبطاقات",
    prompts: [
      "حوّل ملف الـ PDF المرفق إلى درس مقسّم بأسئلة فهم بين الأقسام.",
      "اصنع بطاقات استذكار من آخر درس عندي.",
      "ابحث في المنصة عن دروس وامتحانات في هياكل البيانات ورشّح لي ترتيبًا لمذاكرتها.",
    ],
  },
  {
    label: "أكواد وبيانات",
    prompts: [
      "حلّل ملف CSV المرفق بـ Python وارسم أهم العلاقات مع تفسيرها.",
      "حل الاستعلامات المطلوبة على قاعدة البيانات المرفقة بـ SQL وشغّلها للتأكد.",
      "أنشئ دفتر أكواد تفاعلي بلغة C++ يشرح خوارزميات الترتيب مع تحديات تُصحَّح تلقائيًا.",
      "طبّق Histogram Equalization على الصورة المرفقة بـ MATLAB واعرض قبل وبعد.",
    ],
  },
  {
    label: "يوتيوب",
    prompts: [
      "ابحث عن فيديو يوتيوب يشرح Simplex Method في Operations Research وأضفه إلى محتواي.",
      "لخّص أحدث فيديو محفوظ عندي بالطوابع الزمنية، ثم حوّله إلى درس.",
      "أنشئ امتحانًا تدريبيًا على قائمة تشغيل محفوظة عندي.",
    ],
  },
  {
    label: "تنظيم",
    prompts: [
      "رتّب محتواي في مجلدات ومواد حسب الموضوع، واعرض عليّ الخطة قبل التنفيذ.",
      "اعرض ما في سلة المهملات وساعدني في استعادة ما أحتاجه.",
      "أنشئ مهارة جديدة تلخّص المحاضرات بالطريقة التي أحبها.",
    ],
  },
];

// Create-quiz page («إنشاء امتحان») — works on the single quiz being written.
export const CREATE_QUIZ_PAGE_SUGGESTED_PROMPTS = [
  "حوّل الملف المرفق إلى امتحان كامل: اختيار من متعدد وأكمل ومقالي بنموذج إجابة.",
  "راجع الامتحان: إجابات خاطئة، أسئلة مكررة، مشتتات ضعيفة، وشروحات ناقصة، ثم أصلحها.",
  "أضف 5 أسئلة تغطي المواضيع الناقصة، بمستوى تطبيق وتحليل.",
  "أضف أسئلة أكمل الفراغ مع الصيغ المقبولة لكل فراغ.",
];

// Notebook page («دفتر الأكواد»).
export const NOTEBOOK_PAGE_SUGGESTED_PROMPTS = [
  "شغّل كل الخلايا وأصلح أي خطأ يظهر، ثم لخّص ما غيّرته.",
  "اشرح هذا الدفتر خلية خلية وأضف خلايا Markdown توضيحية بينها.",
  "حوّل آخر خلية كود إلى تحدٍ يُصحَّح تلقائيًا مع تلميحات متدرجة.",
  "حل المسألة في الصورة المرفقة داخل خلايا جديدة وشغّلها للتأكد.",
];

// Lesson page («عرض الدرس»).
export const LESSON_PAGE_SUGGESTED_PROMPTS = [
  "اشرح أصعب جزء في هذا الدرس بمثال، ثم اسألني للتأكد من فهمي.",
  "لخّص الدرس واصنع بطاقات استذكار لأهم المفاهيم.",
  "اختبرني في هذا الدرس سؤالًا بسؤال وصحّح لي كل إجابة.",
  "أنشئ امتحانًا متدرج الصعوبة من هذا الدرس.",
];

// Create-lesson page («إنشاء / تحرير درس»).
export const CREATE_LESSON_PAGE_SUGGESTED_PROMPTS = [
  "حوّل الملف المرفق إلى درس مقسّم إلى أقسام متدرجة مع أسئلة بينها.",
  "أضف قسمًا جديدًا بشرح ومثال تطبيقي وسؤال فهم.",
  "أضف أسئلة اختيار من متعدد وأكمل الفراغ بعد الأقسام التي لا تحتوي أسئلة.",
  "راجع ترابط الأقسام ووضوح الشرح واقترح التحسينات قبل تعديلها.",
];

/**
 * Builds dynamic suggested prompts based on the user's exam performance.
 * Employs multi-tool reasoning: error diagnostics, remedial tests, and flashcards.
 * @param {object} summary - same shape as resultSummaryForAI in result.js
 * @returns {string[]}
 */
export function buildResultSuggestedPrompts(summary) {
  const percentage = typeof summary?.percentage === "number" ? summary.percentage : 100;
  const hasErrors = Array.isArray(summary?.questions) && summary.questions.some((q) => q.isCorrect === false);

  if (hasErrors && percentage < 60) {
    return [
      "حلل جميع الأسئلة التي أخطأت فيها واشرح لي سبب الخطأ والمفهوم الصحيح بالتفصيل.",
      "أنشئ لي امتحانًا تعويضيًا يركز تحديدًا على المفاهيم التي تعثرت فيها فقط لإتقانها.",
      "اصنع لي بطاقات استذكار (Flashcards) للنقاط والقوانين التي خسرت فيها درجات.",
      "ارسم لي خطة مذاكرة مكثفة لعلاج نقاط الضعف التي ظهرت في هذا الامتحان.",
    ];
  }

  if (hasErrors) {
    return [
      "اشرح لي الأسئلة غير الصحيحة، وكيف أميز بين الإجابة الصحيحة وأقرب مشتت ذكي.",
      "أنشئ لي 3 أسئلة تدريبية بديلة عن نفس الجزئيات التي أخطأت فيها للتأكد من فهمي.",
      "لخّص لي الفروق الجوهرية في المفاهيم التي التبست عليّ في هذا الاختبار.",
    ];
  }

  // High score / Perfect score
  return [
    "حللت الامتحان بنجاح كبير! أنشئ لي امتحان تحدي متقدم بأسئلة تفكير عليا في نفس المادة.",
    "اصنع لي درساً أو دفتر أكواد متقدماً يوسع معرفتي بمستوى أعلى من هذا الامتحان.",
    "لخّص لي أهم الأفكار المتقدمة وتطبيقاتها العملية في سوق العمل المرتبطة بهذا الموضوع.",
  ];
}

/**
 * Re-shows the empty state after the history was found empty (e.g. closing Settings).
 * renderEmptyState() REPLACES the messages area, so the suggestion chips must be rebuilt
 * AFTER it, never before; calling them in this order is the whole contract.
 * @returns {boolean} true when the empty state was re-rendered
 */
export function refreshEmptyState({ historyLength, renderEmptyState, renderSuggestions }) {
  if (historyLength > 0) return false;
  renderEmptyState();
  renderSuggestions();
  return true;
}

/** Shown when a folder or course is attached (its «اسأل الباشـمبصمج» button): ready-made questions about it. */
export const CONTAINER_ATTACHMENT_SUGGESTED_PROMPTS = [
  "لخّص لي محتويات هذا المجلد: ما الذي يغطيه كل درس ودفتر وفيديو؟",
  "اقترح خطة مذاكرة مرتبة لمحتوى هذا المجلد مع تقدير الوقت لكل جزء.",
  "في أي درس أو دفتر يُشرح (اكتب هنا الموضوع)؟ ابحث في محتواها وأخبرني بالموضع.",
  "أنشئ امتحانًا من اختيار متعدد من دروس ودفاتر هذا المجلد.",
];
