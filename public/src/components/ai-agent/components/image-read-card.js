// "Reading image" status, then a row with a thumbnail and the image's source. Click the thumbnail to enlarge.
import { pick } from "../core/ui-strings.js";

const SOURCES = {
  lesson: { ar: "درس", en: "Lesson" },
  quiz: { ar: "امتحان", en: "Quiz" },
  notebook_markdown: { ar: "خلية ماركداون", en: "Notebook markdown cell" },
  notebook_output: { ar: "مخرجات خلية", en: "Notebook cell output" },
};

export function describeImageSource(view) {
  const name = pick(SOURCES[view?.source] || { ar: "صورة", en: "Image" });
  const count = view?.total > 1 ? ` (${view.index}/${view.total})` : "";
  return `${name}${view?.label ? ` · ${view.label}` : ""}${count}`;
}

function openLightbox(document, src, alt, opener) {
  const dialog = document.createElement("dialog");
  dialog.className = "ai-agent-lightbox";
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt;
  dialog.append(img);
  const close = () => { dialog.remove(); opener.focus?.(); };
  dialog.addEventListener("click", close);
  dialog.addEventListener("close", close);
  document.body.append(dialog);
  dialog.showModal?.();
}

export function createImageReadCard(view = null, { document = globalThis.document } = {}) {
  const root = document.createElement("div");
  root.className = "ai-agent-x-card ai-agent-image-read";
  const text = document.createElement("span");
  text.className = "ai-agent-image-read__text";
  text.dir = "auto";

  root.setView = (next) => {
    const label = describeImageSource(next);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ai-agent-image-read__thumb";
    button.setAttribute("aria-label", pick({ ar: "تكبير الصورة", en: "Enlarge image" }));
    const img = document.createElement("img");
    img.src = next.src;
    img.alt = label;
    button.append(img);
    button.addEventListener("click", () => openLightbox(document, next.src, label, button));
    root.dataset.status = "done";
    text.textContent = label;
    root.replaceChildren(button, text);
  };
  root.updateStatus = (status, info = {}) => {
    if (status === "running" || root.dataset.status === "done") return;
    if (status !== "success") {
      root.dataset.status = "failed";
      text.textContent = `${pick({ ar: "تعذرت قراءة الصورة", en: "Could not read the image" })}${info.error ? ` — ${info.error}` : ""}`;
    }
  };
  root.dataset.status = "running";
  text.textContent = pick({ ar: "جاري قراءة الصورة…", en: "Reading image…" });
  root.append(text);
  if (view) root.setView(view);
  return root;
}
