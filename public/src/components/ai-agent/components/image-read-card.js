// "Reading image" status, then a row with a thumbnail and the image's source. Click the thumbnail to enlarge.
import { pick } from "../core/ui-strings.js";

const SOURCES = {
  lesson: { ar: "درس", en: "Lesson" },
  quiz: { ar: "امتحان", en: "Quiz" },
  notebook_markdown: { ar: "خلية ماركداون", en: "Notebook markdown cell" },
  pdf: { ar: "صفحة PDF", en: "PDF page" },
  notebook_output: { ar: "مخرجات خلية", en: "Notebook cell output" },
};

export function describeImageSource(view) {
  const name = pick(SOURCES[view?.source] || { ar: "صورة", en: "Image" });
  const count = view?.total > 1 ? ` (${view.index}/${view.total})` : "";
  return `${name}${view?.label ? ` · ${view.label}` : ""}${count}`;
}

// Full-screen viewer over every image read in this chat: arrows/buttons to move, click to zoom, download.
function openLightbox(document, src, alt, opener) {
  const node = (tag, className, text) => {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  };
  const found = [...(document.querySelectorAll?.(".ai-agent-image-read__thumb img") || [])];
  const items = found.length ? found.map((i) => ({ src: i.src, alt: i.alt })) : [{ src, alt }];
  let at = Math.max(0, found.findIndex((i) => i.parentElement === opener));
  const dialog = node("dialog", "ai-agent-lightbox");
  const bar = node("div", "ai-agent-lightbox__bar");
  const caption = node("span", "ai-agent-lightbox__caption");
  caption.dir = "auto";
  const stage = node("div", "ai-agent-lightbox__stage");
  const img = node("img", "");
  stage.append(img);
  const show = (next) => {
    at = (next + items.length) % items.length;
    img.src = items[at].src;
    img.alt = items[at].alt;
    caption.textContent = `${items[at].alt}${items.length > 1 ? ` — ${at + 1}/${items.length}` : ""}`;
    stage.classList?.remove("is-zoomed");
  };
  const action = (text, label, run) => {
    const b = node("button", "ai-agent-lightbox__btn", text);
    b.type = "button";
    b.setAttribute("aria-label", pick(label));
    b.addEventListener("click", run);
    bar.append(b);
  };
  const close = () => { dialog.remove(); opener.focus?.(); };
  bar.append(caption);
  if (items.length > 1) {
    action("‹", { ar: "السابقة", en: "Previous" }, () => show(at - 1));
    action("›", { ar: "التالية", en: "Next" }, () => show(at + 1));
  }
  action("⤓", { ar: "تنزيل", en: "Download" }, () => {
    const link = node("a", "");
    link.href = items[at].src;
    link.download = `image-${at + 1}.jpg`;
    link.click();
  });
  action("✕", { ar: "إغلاق", en: "Close" }, close);
  img.addEventListener("click", () => stage.classList.toggle("is-zoomed"));
  stage.addEventListener("click", (e) => { if (e.target === stage) close(); });
  dialog.addEventListener("close", close);
  dialog.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") show(at - 1);
    else if (e.key === "ArrowRight") show(at + 1);
  });
  dialog.append(bar, stage);
  show(at);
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
