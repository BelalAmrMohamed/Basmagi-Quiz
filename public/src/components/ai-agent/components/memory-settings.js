// Settings section "Memory", laid out like Claude.ai's: a switch, the topics, a topic page (back, title, delete,
// last updated, summary, details) and a pill at the bottom to tell the assistant what to change.
// All saved text is set as textContent.
import { pick } from "../core/ui-strings.js";
import { isMemoryEnabled, setMemoryEnabled, listTopics, getTopic, deleteTopic, clearMemories, editMemoryWithInstruction } from "../core/learner-memory.js";

const ICONS = {
  back: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  send: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const formatDate = (ms) => (ms ? new Date(ms).toLocaleDateString(pick({ ar: "ar-EG", en: "en-US" }), { year: "numeric", month: "short", day: "numeric" }) : "");
/** One direction for the whole topic page, from its text, so the columns line up. */
const directionOf = (topic) => (/[\u0600-\u06FF]/.test(`${topic.title} ${topic.summary} ${topic.details.join(" ")}`) ? "rtl" : "ltr");

/** @param {{ask?: (systemPrompt: string, text: string) => Promise<string|null>, doc?: Document}} [opts] */
export function createMemorySettings({ ask, doc = document } = {}) {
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
  const iconButton = (className, name, label, onClick) => {
    const b = button(className, null, onClick);
    b.innerHTML = icon(name);
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  };
  // Deleting takes two presses, in place.
  const deleteButton = (label, onConfirm) => {
    const b = button("ai-mem-delete", label, () => {
      if (b.dataset.armed) return onConfirm();
      b.dataset.armed = "1";
      b.textContent = pick({ ar: "تأكيد الحذف؟", en: "Confirm delete?" });
      setTimeout(() => { delete b.dataset.armed; b.textContent = label; }, 4000);
    });
    return b;
  };

  let openId = null;
  const card = el("div", "ai-set-card ai-mem");

  const toggle = el("label", "ai-set-memory__toggle");
  const box = el("input");
  box.type = "checkbox";
  box.checked = isMemoryEnabled();
  box.addEventListener("change", () => setMemoryEnabled(box.checked));
  toggle.append(box, el("span", "", pick({ ar: "استخدام الذاكرة", en: "Use memory" })));

  const back = iconButton("ai-mem-icon ai-mem-back", "back", pick({ ar: "رجوع", en: "Back" }), () => { openId = null; status.textContent = ""; render(); });
  back.dir = pick({ ar: "rtl", en: "ltr" });
  const view = el("div", "ai-mem-body");

  const footer = el("div", "ai-mem-footer");
  const status = el("p", "ai-mem-status");
  status.setAttribute("role", "status");
  const form = el("form", "ai-mem-tell");
  const input = el("input");
  input.dir = "auto";
  input.maxLength = 1000;
  const send = el("button", "ai-mem-send");
  send.type = "submit";
  send.innerHTML = icon("send");
  send.setAttribute("aria-label", pick({ ar: "إرسال", en: "Send" }));
  form.append(input, send);
  footer.append(status, form);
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
  card.append(toggle, back, view, ...(ask ? [footer] : []));

  function renderList() {
    const topics = listTopics();
    if (!topics.length) view.appendChild(el("p", "ai-mem-empty", pick({ ar: "لا توجد معلومات محفوظة.", en: "Nothing saved yet." })));
    for (const topic of topics) {
      const row = button("ai-mem-row", null, () => { openId = topic.id; status.textContent = ""; render(); });
      row.dir = directionOf(topic);
      row.append(el("span", "ai-mem-row__title", topic.title), el("span", "ai-mem-row__date", formatDate(topic.updatedAt)), el("span", "ai-mem-row__summary", topic.summary));
      view.appendChild(row);
    }
    if (topics.length) view.appendChild(deleteButton(pick({ ar: "مسح كل الذاكرة", en: "Delete all memory" }), () => { clearMemories(); render(); }));
  }

  function renderTopic(topic) {
    const page = el("article", "ai-mem-page");
    page.dir = directionOf(topic);
    const head = el("div", "ai-mem-page__head");
    head.append(
      el("h4", "ai-mem-page__title", topic.title),
      deleteButton(pick({ ar: "حذف", en: "Delete" }), () => { deleteTopic(topic.id); openId = null; render(); }),
    );
    const list = el("ul", "ai-mem-page__details");
    for (const detail of topic.details) list.appendChild(el("li", "", detail));
    const label = (text) => el("span", "ai-mem-label", text);
    page.append(
      head,
      label(pick({ ar: "آخر تحديث", en: "Last updated" })), el("p", "", formatDate(topic.updatedAt)),
      label(pick({ ar: "الملخص", en: "Summary" })), el("p", "", topic.summary),
      label(pick({ ar: "التفاصيل", en: "Details" })), list,
    );
    view.appendChild(page);
  }

  function render() {
    view.textContent = "";
    const topic = openId && getTopic(openId);
    if (topic) renderTopic(topic);
    else { openId = null; renderList(); }
    back.hidden = !openId;
    input.placeholder = openId
      ? pick({ ar: "قل للمساعد ما الذي تريد تغييره", en: "Tell the assistant what to change" })
      : pick({ ar: "قل للمساعد ما الذي يتذكره أو ينساه", en: "Tell the assistant what to remember or forget" });
    input.setAttribute("aria-label", input.placeholder);
  }

  render();
  return card;
}
