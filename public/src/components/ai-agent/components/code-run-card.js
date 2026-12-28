// The chat card of one code run, laid out like a Claude Code tool call: a status line, then IN (code) and OUT.
import { renderCodeBlock } from "../../../shared/markdown.js";

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const LANGS = { python: "python", matlab: "matlab", "c++": "cpp", rust: "rust", sql: "sql" };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function download(href, name, child) {
  const a = el("a");
  a.href = href;
  a.download = name;
  a.title = `تنزيل ${name}`;
  a.append(child);
  return a;
}
const image = (src, alt) => {
  const img = el("img");
  img.src = src;
  img.alt = alt;
  return img;
};

export function createCodeRunCard(record) {
  const label = record.label || "Python";
  const card = el("div", `ai-agent-code-run ${record.ok ? "is-ok" : "is-failed"}`);

  const details = el("details", "ai-agent-code-run__details");
  details.open = !record.ok || Boolean(record.output);
  const summary = el("summary", "ai-agent-code-run__head");
  const dot = el("span", "ai-agent-code-run__dot");
  dot.setAttribute("aria-hidden", "true");
  const name = el("strong", "", label);
  name.dir = "ltr";
  const preview = el("code", "ai-agent-code-run__preview", String(record.code || "").trim().split("\n")[0].slice(0, 80));
  preview.dir = "ltr";
  summary.append(dot, name, preview, el("span", "ai-agent-code-run__state", record.ok ? "تم التشغيل" : "حدث خطأ"));
  details.append(summary);

  const row = (title, content) => {
    const node = el("div", "ai-agent-code-run__row");
    node.append(el("span", "ai-agent-code-run__tag", title), content);
    return node;
  };
  const code = el("div", "ai-agent-code-run__code");
  code.dir = "ltr";
  code.innerHTML = renderCodeBlock(record.code, LANGS[label.toLowerCase()] || "");
  details.append(row("IN", code));
  if (record.output) {
    const out = el("pre", record.ok ? "ai-agent-code-run__out" : "ai-agent-code-run__out is-error", record.output);
    out.dir = "ltr";
    details.append(row("OUT", out));
  }
  card.append(details);
  if (record.note) card.append(el("small", "", record.note));

  const results = el("div", "ai-agent-code-run__results");
  (record.images || []).forEach((src, i) => {
    if (/^data:image\/(png|jpeg);base64,/.test(src)) results.append(download(src, `figure-${i + 1}.${src.startsWith("data:image/png") ? "png" : "jpg"}`, image(src, `نتيجة ${i + 1}`)));
  });
  for (const file of record.files || []) {
    const type = MIME[String(file.name).split(".").pop().toLowerCase()];
    if (!file.base64) results.append(el("span", "", `📄 ${file.name} (كبير جداً للعرض هنا)`));
    else if (type) results.append(download(`data:${type};base64,${file.base64}`, file.name, image(`data:${type};base64,${file.base64}`, file.name)));
    // Never a renderable type: the content comes from model-written code.
    else results.append(download(`data:application/octet-stream;base64,${file.base64}`, file.name, document.createTextNode(`📄 ${file.name}`)));
  }
  if (results.childNodes.length) card.append(results);
  return card;
}
