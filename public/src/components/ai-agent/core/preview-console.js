// The error list under an HTML preview. Messages come from an untrusted page: textContent only.
const MAX_ENTRIES = 50;

export function createPreviewConsole(doc = document, clipboard = globalThis.navigator?.clipboard) {
  const element = doc.createElement("details");
  element.className = "ai-preview-console";
  element.hidden = true;
  const summary = doc.createElement("summary");
  const title = doc.createElement("span");
  title.setAttribute("role", "status");
  const copy = doc.createElement("button");
  copy.type = "button";
  copy.textContent = "نسخ الأخطاء";
  summary.append(title, copy);
  const list = doc.createElement("ul");
  element.append(summary, list);

  const entries = new Map(); // text -> { item, count }
  let total = 0;
  copy.addEventListener("click", (event) => {
    event.preventDefault(); // inside <summary>
    clipboard?.writeText([...entries.keys()].join("\n"))
      .then(() => { copy.textContent = "تم النسخ"; })
      .catch((error) => console.warn("[ai-agent] copy failed:", error));
  });

  return {
    element,
    add({ kind, message, line }) {
      const text = `[${kind}] ${message}${line ? ` (line ${line})` : ""}`;
      let entry = entries.get(text);
      if (!entry) {
        if (entries.size >= MAX_ENTRIES) return;
        entry = { item: doc.createElement("li"), count: 0 };
        entries.set(text, entry);
        list.appendChild(entry.item);
      }
      entry.count += 1;
      total += 1;
      entry.item.textContent = entry.count > 1 ? `${text} ×${entry.count}` : text;
      title.textContent = `⚠ أخطاء التشغيل (${total})`;
      copy.textContent = "نسخ الأخطاء";
      if (element.hidden) element.open = true;
      element.hidden = false;
    },
    clear() {
      entries.clear();
      total = 0;
      list.textContent = "";
      element.hidden = true;
    },
  };
}
