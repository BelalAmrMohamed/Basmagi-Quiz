// Compact read-only record of an `ask_user` card, live and from history.
import { pick } from "../core/ui-strings.js";
import { cardIcon, contentDir } from "./card-parts.js";

export function buildAskRecord(input, answers = [], status = "answered") {
  const questions = (Array.isArray(input?.questions) ? input.questions : []).slice(0, 5);
  return {
    status,
    title: String(input?.title || ""),
    items: questions.map((q, i) => ({
      question: String(q?.question || ""),
      options: q?.type === "text" ? [] : (Array.isArray(q?.options) ? q.options.map(String).filter(Boolean) : []),
      chosen: (status === "answered" && (answers[i]?.chosen || (answers[i]?.answer ? [answers[i].answer] : []))) || [],
      custom: (status === "answered" && answers[i]?.custom) || "",
    })),
  };
}

/** Keeps only the latest answered-question card open. */
export function collapseOlderAskSummaries(container) {
  const cards = [...(container?.querySelectorAll?.(".ai-agent-ask-summary") || [])];
  cards.slice(0, -1).forEach((card) => { card.open = false; });
}

export function createAskSummary(record, { document = globalThis.document, setRich = (el, text) => { el.textContent = text; } } = {}) {
  const node = (tag, className, text) => {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const rich = (tag, className, text) => {
    const el = node(tag, className);
    el.dir = "auto";
    setRich(el, text);
    return el;
  };
  const status = {
    answered: pick({ ar: "تمت الإجابة", en: "Answered" }),
    skipped: pick({ ar: "تم التخطي", en: "Skipped" }),
    cancelled: pick({ ar: "تم الإلغاء", en: "Cancelled" }),
  }[record.status] || "";
  // Open by default: every option stays visible, the chosen ones highlighted. The header collapses it.
  const root = node("details", `ai-agent-x-card ai-agent-ask-summary is-${record.status}`);
  root.open = true;
  root.dir = contentDir(record.title || record.items[0]?.question);
  const head = node("summary", "ai-agent-x-card__head");
  const list = node("ol", "ai-agent-ask-summary__list");
  record.items.forEach((item, i) => {
    const row = node("li", "ai-agent-ask-summary__row");
    const question = node("div", "ai-agent-ask-summary__question");
    question.append(node("span", "ai-agent-ask-summary__num", String(i + 1)), rich("div", "ai-agent-ask-summary__q", item.question));
    row.append(question);
    if (item.options.length) {
      const all = node("ul", "ai-agent-ask-summary__options");
      const addOption = (text, chosen, custom) => {
        const li = node("li", `ai-agent-ask-summary__option${chosen ? " is-chosen" : ""}${custom ? " is-custom" : ""}`);
        const mark = node("span", "ai-agent-ask-summary__mark", chosen ? "✓" : "");
        mark.setAttribute("aria-hidden", "true");
        li.append(mark, rich("span", "", text));
        if (chosen) li.setAttribute("aria-current", "true");
        if (custom) li.append(node("span", "ai-agent-ask-summary__tag", pick({ ar: "إجابتك", en: "Your answer" })));
        all.append(li);
      };
      for (const option of item.options) addOption(option, item.chosen.includes(option), false);
      if (item.custom) addOption(item.custom, true, true);
      row.append(all);
    } else if (item.chosen.length) {
      row.append(rich("div", "ai-agent-ask-summary__text", item.chosen.join("\n")));
    }
    if (record.status !== "answered" || !item.chosen.length) {
      row.append(node("div", "ai-agent-ask-summary__none", record.status === "answered" ? pick({ ar: "بدون إجابة", en: "No answer" }) : status));
    }
    list.append(row);
  });
  head.append(
    cardIcon(document, "question", "ai-agent-x-card__icon"),
    node("span", "ai-agent-x-card__title", record.title || pick({ ar: "أسئلة", en: "Questions" })),
    node("span", "ai-agent-x-card__pill", status),
    cardIcon(document, "chevron", "ai-agent-x-card__chevron"),
  );
  root.append(head, list);
  return root;
}
