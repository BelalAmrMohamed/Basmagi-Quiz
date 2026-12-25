// Settings section "Memory": on/off, entry list with inline edit and delete, add, clear all.
import { pick } from "../core/ui-strings.js";
import { MEMORY_KINDS, MEMORY_MAX_TEXT, isMemoryEnabled, setMemoryEnabled, listMemories, saveMemory, deleteMemory, clearMemories } from "../core/learner-memory.js";

const KIND_LABELS = {
  goal: { ar: "هدف", en: "Goal" },
  preference: { ar: "تفضيل", en: "Preference" },
  exam: { ar: "امتحان", en: "Exam" },
  weak_topic: { ar: "نقطة ضعف", en: "Weak topic" },
  note: { ar: "ملاحظة", en: "Note" },
};

export function createMemorySettings(doc = document) {
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const button = (className, text, onClick) => {
    const b = el("button", className, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  };

  const card = el("div", "ai-set-card");
  const toggle = el("label", "ai-set-memory__toggle");
  const box = el("input");
  box.type = "checkbox";
  box.checked = isMemoryEnabled();
  box.addEventListener("change", () => setMemoryEnabled(box.checked));
  toggle.appendChild(box);
  toggle.appendChild(el("span", "", pick({ ar: "استخدام الذاكرة", en: "Use memory" })));

  const list = el("ul", "ai-set-memory__list");
  const render = () => {
    list.textContent = "";
    const entries = listMemories();
    if (!entries.length) list.appendChild(el("li", "ai-set-memory__empty", pick({ ar: "لا توجد معلومات محفوظة.", en: "Nothing saved yet." })));
    for (const entry of entries) {
      const item = el("li", "ai-set-memory__item");
      item.appendChild(el("span", "ai-set-memory__kind", `${pick(KIND_LABELS[entry.kind] || KIND_LABELS.note)}${entry.date ? ` · ${entry.date}` : ""}`));
      const input = el("input", "ai-set-input");
      input.value = entry.text;
      input.dir = "auto";
      input.maxLength = MEMORY_MAX_TEXT;
      input.setAttribute("aria-label", pick({ ar: "نص المعلومة", en: "Memory text" }));
      input.addEventListener("change", () => { saveMemory({ ...entry, text: input.value, replaceId: entry.id }); render(); });
      item.appendChild(input);
      item.appendChild(button("ai-set-btn ai-set-btn--danger", pick({ ar: "حذف", en: "Delete" }), () => { deleteMemory(entry.id); render(); }));
      list.appendChild(item);
    }
  };

  const form = el("div", "ai-set-memory__add");
  const kind = el("select", "ai-set-input");
  kind.setAttribute("aria-label", pick({ ar: "النوع", en: "Kind" }));
  for (const value of MEMORY_KINDS) {
    const option = el("option", "", pick(KIND_LABELS[value]));
    option.value = value;
    kind.appendChild(option);
  }
  const text = el("input", "ai-set-input");
  text.maxLength = MEMORY_MAX_TEXT;
  text.dir = "auto";
  text.placeholder = pick({ ar: "مثال: امتحان الفيزياء", en: "e.g. Physics exam" });
  const date = el("input", "ai-set-input");
  date.type = "date";
  date.setAttribute("aria-label", pick({ ar: "التاريخ (اختياري)", en: "Date (optional)" }));
  const add = button("ai-set-btn ai-set-btn--primary", pick({ ar: "إضافة", en: "Add" }), () => {
    if (saveMemory({ kind: kind.value, text: text.value, date: date.value })) {
      text.value = "";
      date.value = "";
      render();
    }
  });
  for (const node of [kind, text, date, add]) form.appendChild(node);

  const clear = button("ai-set-btn ai-set-btn--danger", pick({ ar: "مسح الكل", en: "Clear all" }), async () => {
    const { _confirm } = await import("../../notifications/notifications.js");
    if (await _confirm(pick({ ar: "مسح كل الذاكرة؟", en: "Clear all memory?" }))) { clearMemories(); render(); }
  });

  for (const node of [toggle, list, form, clear]) card.appendChild(node);
  render();
  return card;
}
