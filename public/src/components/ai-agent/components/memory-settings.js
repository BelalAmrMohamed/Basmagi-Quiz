// Settings section "Memory", Claude.ai style: a list of topics, a topic page (summary, details, delete) and a
// "tell the assistant what to change" box. All saved text is set as textContent.
import { pick } from "../core/ui-strings.js";
import { isMemoryEnabled, setMemoryEnabled, listTopics, getTopic, deleteTopic, clearMemories, editMemoryWithInstruction } from "../core/learner-memory.js";

const formatDate = (ms) => (ms ? new Date(ms).toLocaleDateString(pick({ ar: "ar-EG", en: "en-US" }), { year: "numeric", month: "short", day: "numeric" }) : "");
const confirmAction = async (message) => (await import("../../notifications/notifications.js"))._confirm(message);

/** @param {{ask?: (systemPrompt: string, text: string) => Promise<string|null>, doc?: Document}} [opts] */
export function createMemorySettings({ ask, doc = document, confirm = confirmAction } = {}) {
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

  const card = el("div", "ai-set-card ai-mem");
  const view = el("div", "ai-mem__view");
  let openId = null;

  const toggle = el("label", "ai-set-memory__toggle");
  const box = el("input");
  box.type = "checkbox";
  box.checked = isMemoryEnabled();
  box.addEventListener("change", () => setMemoryEnabled(box.checked));
  toggle.append(box, el("span", "", pick({ ar: "استخدام الذاكرة", en: "Use memory" })));

  const form = el("form", "ai-mem__tell");
  const input = el("input", "ai-set-input");
  input.dir = "auto";
  input.maxLength = 1000;
  const send = el("button", "ai-set-btn ai-set-btn--primary", pick({ ar: "إرسال", en: "Send" }));
  send.type = "submit";
  const status = el("p", "ai-mem__status");
  status.setAttribute("role", "status");
  form.append(input, send);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!ask || !input.value.trim() || send.disabled) return;
    send.disabled = true;
    status.textContent = pick({ ar: "جارٍ تعديل الذاكرة…", en: "Updating memory…" });
    const changed = await editMemoryWithInstruction(input.value, ask, { topicId: openId || undefined });
    send.disabled = false;
    status.textContent = changed ? "" : pick({ ar: "لم يتغير شيء. تحقق من اتصالك أو حدّ الاستخدام ثم حاول مرة أخرى.", en: "Nothing changed. Check your connection or usage limit and try again." });
    if (changed) input.value = "";
    render();
  });

  function renderList() {
    const topics = listTopics();
    if (!topics.length) view.appendChild(el("p", "ai-set-memory__empty", pick({ ar: "لا توجد معلومات محفوظة.", en: "Nothing saved yet." })));
    for (const topic of topics) {
      const row = button("ai-mem__row", null, () => { openId = topic.id; status.textContent = ""; render(); });
      const title = el("span", "ai-mem__title", topic.title);
      const summary = el("span", "ai-mem__summary", topic.summary);
      title.dir = summary.dir = "auto";
      row.append(title, summary, el("span", "ai-mem__date", formatDate(topic.updatedAt)));
      view.appendChild(row);
    }
    if (topics.length) {
      view.appendChild(button("ai-set-btn ai-set-btn--danger", pick({ ar: "مسح كل الذاكرة", en: "Delete all memory" }), async () => {
        if (await confirm(pick({ ar: "مسح كل الذاكرة؟", en: "Delete all memory?" }))) { clearMemories(); render(); }
      }));
    }
  }

  function renderTopic(topic) {
    const head = el("div", "ai-mem__head");
    head.appendChild(button("ai-set-btn ai-mem__back", pick({ ar: "→ الذاكرة", en: "← Memory" }), () => { openId = null; status.textContent = ""; render(); }));
    head.appendChild(button("ai-set-btn ai-set-btn--danger ai-mem__delete", pick({ ar: "حذف", en: "Delete" }), async () => {
      if (await confirm(pick({ ar: `حذف «${topic.title}» من الذاكرة؟`, en: `Delete "${topic.title}" from memory?` }))) { deleteTopic(topic.id); openId = null; render(); }
    }));
    const label = (text) => el("span", "ai-mem__label", text);
    const title = el("h4", "ai-mem__title", topic.title);
    const summary = el("p", "", topic.summary);
    const list = el("ul", "ai-mem__details");
    title.dir = summary.dir = "auto";
    for (const detail of topic.details) {
      const item = el("li", "", detail);
      item.dir = "auto";
      list.appendChild(item);
    }
    view.append(
      head, title,
      label(pick({ ar: "آخر تحديث", en: "Last updated" })), el("p", "", formatDate(topic.updatedAt)),
      label(pick({ ar: "الملخص", en: "Summary" })), summary,
      label(pick({ ar: "التفاصيل", en: "Details" })), list,
    );
  }

  function render() {
    view.textContent = "";
    const topic = openId && getTopic(openId);
    if (topic) renderTopic(topic);
    else { openId = null; renderList(); }
    input.placeholder = openId
      ? pick({ ar: "قل للمساعد ما الذي تريد تغييره", en: "Tell the assistant what to change" })
      : pick({ ar: "قل للمساعد ما الذي يتذكره أو ينساه", en: "Tell the assistant what to remember or forget" });
    input.setAttribute("aria-label", input.placeholder);
  }

  card.append(toggle, view, ...(ask ? [form, status] : []));
  render();
  return card;
}
