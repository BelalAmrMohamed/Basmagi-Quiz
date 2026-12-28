// =============================================================================
// public/src/components/ai-agent/core/tool-meta.js
// Pure (DOM-free) single source of truth for tool labels, badges, icons,
// running status labels, and primary target extraction for tool-call cards.
// =============================================================================

export const TOOL_METADATA = {
  run_python: { label: "تشغيل Python", statusLabel: "تشغيل Python…", badge: "Python", icon: "tool" },
  run_matlab: { label: "تشغيل MATLAB", statusLabel: "تشغيل MATLAB…", badge: "MATLAB", icon: "tool" },
  run_rust: { label: "تشغيل Rust", statusLabel: "تشغيل Rust…", badge: "Rust", icon: "tool" },
  run_sql: { label: "تشغيل SQL", statusLabel: "تشغيل SQL…", badge: "SQL", icon: "tool" },
  run_cpp: { label: "تشغيل C++", statusLabel: "تشغيل C++…", badge: "C++", icon: "tool" },
  suggest_plugin: { label: "اقتراح إضافة", statusLabel: "اقتراح إضافة…", badge: "Plugin", icon: "tool" },
  activate_tools: { label: "تحميل أدوات", statusLabel: "تحميل الأدوات…", badge: "Tools", icon: "tool" },
  update_plan: { label: "تحديث الخطة", statusLabel: "تحديث الخطة…", badge: "Plan", icon: "activity" },
  save_memory: { label: "حفظ في الذاكرة", statusLabel: "حفظ في الذاكرة…", badge: "Memory", icon: "info" },
  delete_memory: { label: "حذف من الذاكرة", statusLabel: "حذف من الذاكرة…", badge: "Memory", icon: "trash" },
  get_quiz_history: { label: "سجل الامتحانات", statusLabel: "قراءة سجل الامتحانات…", badge: "History", icon: "activity" },
  digest_source: { label: "قراءة وتلخيص مصدر", statusLabel: "قراءة المصدر…", badge: "Read", icon: "info" },
  create_quiz: { label: "إنشاء امتحان", statusLabel: "إنشاء الامتحان…", badge: "Quiz", icon: "quiz" },
  create_lesson: { label: "إنشاء درس", statusLabel: "إنشاء الدرس…", badge: "Lesson", icon: "lesson" },
  create_notebook: { label: "إنشاء دفتر", statusLabel: "إنشاء الدفتر…", badge: "Notebook", icon: "notebook" },
  create_file: { label: "إنشاء ملف", statusLabel: "إنشاء الملف…", badge: "File", icon: "file" },
  load_skill: { label: "تفعيل مهارة", statusLabel: "قراءة تعليمات المهارة…", badge: "Skill", icon: "guide" },
  read_skill_resource: { label: "قراءة مرجع مهارة", statusLabel: "قراءة ملف مرجعي…", badge: "Skill", icon: "info" },
  create_skill: { label: "إنشاء مهارة", statusLabel: "إنشاء المهارة وحفظها…", badge: "Skill", icon: "guide" },
  edit_skill: { label: "تعديل مهارة", statusLabel: "تحديث المهارة…", badge: "Skill", icon: "edit" },
  ask_user: { label: "أسئلة سريعة", statusLabel: "بانتظار إجاباتك…", badge: "Ask", icon: "info" },
  edit_pdf: { label: "تعديل PDF", statusLabel: "تعديل ملف PDF…", badge: "PDF", icon: "pdf" },
  create_pdf: { label: "إنشاء PDF", statusLabel: "إنشاء ملف PDF…", badge: "PDF", icon: "pdf" },
  edit_quiz: { label: "تعديل الامتحان", statusLabel: "تعديل الامتحان…", badge: "Edit", icon: "edit" },
  edit_current_quiz: { label: "تعديل النموذج", statusLabel: "تعديل النموذج…", badge: "Edit", icon: "edit" },
  edit_item: { label: "تعديل المحتوى", statusLabel: "تطبيق التعديلات…", badge: "Edit", icon: "edit" },
  delete_quiz: { label: "حذف الامتحان", statusLabel: "حذف الامتحان…", badge: "Delete", icon: "trash" },
  create_folder: { label: "إنشاء مجلد", statusLabel: "إنشاء المجلد…", badge: "Folder", icon: "folder" },
  create_course: { label: "إنشاء مادة", statusLabel: "إنشاء المادة…", badge: "Course", icon: "course" },
  move_item: { label: "نقل عنصر", statusLabel: "نقل العنصر…", badge: "Move", icon: "move" },
  search_library: { label: "بحث في المكتبة", statusLabel: "البحث في المكتبة…", badge: "Search", icon: "search" },
  search_youtube: { label: "بحث في يوتيوب", statusLabel: "البحث في يوتيوب…", badge: "YouTube", icon: "search" },
  list_youtube: { label: "محتوى يوتيوب", statusLabel: "عرض محتوى يوتيوب…", badge: "YouTube", icon: "search" },
  add_youtube: { label: "حفظ من يوتيوب", statusLabel: "حفظ من يوتيوب…", badge: "YouTube", icon: "folder" },
  summarize_youtube: { label: "قراءة فيديو يوتيوب", statusLabel: "قراءة فيديو يوتيوب…", badge: "YouTube", icon: "info" },
  remove_youtube: { label: "حذف من يوتيوب", statusLabel: "حذف من يوتيوب…", badge: "YouTube", icon: "trash" },
  parse_item_info: { label: "فحص العنصر", statusLabel: "فحص العنصر…", badge: "Inspect", icon: "info" },
  get_user_activity: { label: "سجل النشاط", statusLabel: "قراءة سجل النشاط…", badge: "Activity", icon: "activity" },
  check_usage: { label: "استهلاك المنصة", statusLabel: "فحص الحصة والاستهلاك…", badge: "Usage", icon: "activity" },
  list_trash: { label: "سلة المهملات", statusLabel: "عرض سلة المهملات…", badge: "Trash", icon: "trash" },
  restore_trash_item: { label: "استعادة من السلة", statusLabel: "استعادة العنصر من السلة…", badge: "Restore", icon: "move" },
  get_authoring_guide: { label: "دليل الإنشاء", statusLabel: "قراءة دليل الإنشاء…", badge: "Guide", icon: "guide" },
  get_creator_info: { label: "معلومات المطوّر", statusLabel: "جلب معلومات المطوّر…", badge: "Creator", icon: "creator" },
  display_creator_card: { label: "بطاقة المطوّر", statusLabel: "عرض بطاقة المطوّر…", badge: "Card", icon: "card" },
  create_flashcards: { label: "بطاقات استذكار", statusLabel: "إنشاء بطاقات الاستذكار…", badge: "Flashcards", icon: "flashcards" },
  add_lesson_question: { label: "إضافة سؤال للدرس", statusLabel: "إضافة سؤال للدرس…", badge: "Lesson", icon: "lesson" },
  add_lesson_section: { label: "إضافة قسم للدرس", statusLabel: "إضافة قسم للدرس…", badge: "Lesson", icon: "lesson" },
  notebook_add_cell: { label: "إضافة خلية", statusLabel: "إضافة خلية…", badge: "Cell", icon: "notebook" },
  notebook_edit_cell: { label: "تعديل خلية", statusLabel: "تعديل خلية…", badge: "Cell", icon: "notebook" },
  notebook_delete_cell: { label: "حذف خلية", statusLabel: "حذف خلية…", badge: "Cell", icon: "trash" },
  notebook_run_cell: { label: "تشغيل خلية", statusLabel: "تشغيل خلية…", badge: "Run", icon: "run" },
  notebook_set_cells: { label: "تحديث الدفتر بالكامل", statusLabel: "تحديث خلايا الدفتر…", badge: "Notebook", icon: "notebook" },
  notebook_run_all: { label: "تشغيل كل الخلايا", statusLabel: "تشغيل كل الخلايا…", badge: "Run All", icon: "run" },
  notebook_clear_outputs: { label: "مسح المخرجات", statusLabel: "مسح المخرجات…", badge: "Clear", icon: "trash" },
  notebook_list_files: { label: "عرض ملفات الدفتر", statusLabel: "عرض ملفات الدفتر…", badge: "Files", icon: "info" },
  notebook_read_file: { label: "قراءة ملف", statusLabel: "قراءة الملف…", badge: "Read", icon: "info" },
  notebook_write_file: { label: "كتابة ملف", statusLabel: "كتابة الملف…", badge: "File", icon: "edit" },
  notebook_delete_file: { label: "حذف ملف", statusLabel: "حذف الملف…", badge: "File", icon: "trash" },
  notebook_rename_file: { label: "إعادة تسمية ملف", statusLabel: "إعادة تسمية الملف…", badge: "File", icon: "edit" },
  notebook_list_samples: { label: "عرض الصور الجاهزة", statusLabel: "عرض الصور الجاهزة…", badge: "Samples", icon: "info" },
  notebook_add_from_samples: { label: "إضافة من الصور الجاهزة", statusLabel: "إضافة من الصور الجاهزة…", badge: "Samples", icon: "folder" },
  notebook_search_cells: { label: "بحث في الخلايا", statusLabel: "البحث في الخلايا…", badge: "Search", icon: "search" },
  reset_quiz_page: { label: "إعادة ضبط", statusLabel: "إعادة ضبط النموذج…", badge: "Reset", icon: "trash" },
  fetch_attached_quiz: { label: "قراءة امتحان مرفق", statusLabel: "قراءة الامتحان المرفق…", badge: "Read", icon: "info" },
  fetch_attached_lesson: { label: "قراءة درس مرفق", statusLabel: "قراءة الدرس المرفق…", badge: "Read", icon: "info" },
  search_attached_content: { label: "بحث في المرفقات", statusLabel: "البحث في المرفقات…", badge: "Search", icon: "search" },
};

export function getToolMeta(toolName) {
  if (TOOL_METADATA[toolName]) return TOOL_METADATA[toolName];
  if (typeof toolName === "string" && toolName.startsWith("mcp__")) {
    const parts = toolName.split("__");
    const server = parts[1] || "mcp";
    const name = parts.slice(2).join("__") || toolName;
    return {
      label: `${name} (${server})`,
      statusLabel: `تشغيل ${name}…`,
      badge: "MCP",
      icon: "tool",
    };
  }
  return {
    label: toolName,
    statusLabel: "جاري تنفيذ الأداة…",
    badge: "Tool",
    icon: "tool",
  };
}

export function getToolStatusLabel(toolName) {
  return TOOL_METADATA[toolName]?.statusLabel || "جاري تنفيذ الأداة…";
}

// Tools that permanently delete or wipe user data — gated behind inline
// human-in-the-loop approval when the UI supplies confirmToolCall.
export const DESTRUCTIVE_TOOLS = new Set([
  "delete_quiz",
  "remove_youtube",
  "reset_quiz_page",
  "notebook_delete_cell",
  "notebook_delete_file",
]);

export function getToolPrimaryInput(input = {}) {
  if (!input || typeof input !== "object") return "";
  if (input.from && input.to) return `${input.from} → ${input.to}`;
  if (input.cell != null) return `#${input.cell}`;
  return (
    input.title ||
    input.name ||
    input.targetTitle ||
    input.currentTitle ||
    input.itemName ||
    input.item ||
    input.label ||
    input.batchId ||
    input.filename ||
    input.path ||
    input.video ||
    input.query ||
    input.url ||
    input.id ||
    input.lessonId ||
    input.quizId ||
    input.folder ||
    input.topic ||
    ""
  );
}
