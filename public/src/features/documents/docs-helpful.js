// public/src/features/documents/docs-helpful.js
// Like / dislike at the end of each how-to guide. Only a daily count per guide is
// stored (window.basmagiEvent, analytics-beacon.js); the browser remembers its own vote.
const KEY = "bq_helpful_votes";
// Lucide "thumbs-up" (ISC); the dislike button is the same drawing turned 180°.
const THUMB = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/><path d="M7 10v12"/></svg>';

function read() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}

export function mountDocsHelpful(path = location.pathname) {
  const slug = path.replace(/^\/|(\.html)?\/?$/g, "");
  if (!slug.startsWith("how-to-") || document.querySelector(".doc-helpful")) return;
  const last = [...document.querySelectorAll("main section.section")].pop();
  if (!last) return;
  const id = `${slug}:page`;
  const row = document.createElement("div");
  row.className = "doc-helpful";
  const label = document.createElement("span");
  label.setAttribute("aria-live", "polite");
  const pill = document.createElement("div");
  pill.className = "doc-helpful__pill";
  pill.setAttribute("role", "group");
  pill.setAttribute("aria-label", "تقييم هذه الصفحة");
  const buttons = [["yes", "أعجبني"], ["no", "لم يعجبني"]].map(([vote, name]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.vote = vote;
    button.title = name;
    button.setAttribute("aria-label", name);
    button.innerHTML = THUMB;
    button.addEventListener("click", () => {
      window.basmagiEvent?.(`helpful_${vote}:${id}`);
      try { localStorage.setItem(KEY, JSON.stringify({ ...read(), [id]: vote })); } catch { /* storage blocked */ }
      voted(vote);
    });
    return button;
  });
  // The server only counts up, so a vote cannot be changed: both buttons lock.
  function voted(choice) {
    label.textContent = "شكرًا على رأيك.";
    for (const b of buttons) {
      b.disabled = true;
      b.setAttribute("aria-pressed", String(b.dataset.vote === choice));
    }
  }
  if (read()[id]) voted(read()[id]);
  else label.textContent = "هل أفادتك هذه الصفحة؟";
  pill.append(...buttons);
  row.append(label, pill);
  last.after(row);
}
