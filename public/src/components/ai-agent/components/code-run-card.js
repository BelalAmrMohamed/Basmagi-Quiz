// The chat card of one code run: code, output, images and created files. All text is set as textContent.
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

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
  const card = el("div", "ai-agent-code-run");
  card.dir = "rtl";
  const title = el("strong", "", `${record.icon || "🐍"} `);
  const name = el("bdi", "", record.label || "Python"); // keeps “C++” left-to-right in an Arabic line
  name.dir = "ltr";
  title.append(name, ` · ${record.ok ? "تم التشغيل" : "حدث خطأ"}`);
  card.append(title);
  if (record.note) card.append(el("small", "", record.note));
  const details = el("details");
  const code = el("pre", "", record.code);
  code.dir = "ltr";
  details.append(el("summary", "", "عرض الكود"), code);
  card.append(details);
  if (record.output) {
    const out = el("pre", record.ok ? "" : "is-error", record.output);
    out.dir = "ltr";
    card.append(out);
  }
  (record.images || []).forEach((src, i) => {
    if (/^data:image\/(png|jpeg);base64,/.test(src)) card.append(download(src, `figure-${i + 1}.${src.startsWith("data:image/png") ? "png" : "jpg"}`, image(src, `نتيجة ${i + 1}`)));
  });
  for (const file of record.files || []) {
    const type = MIME[String(file.name).split(".").pop().toLowerCase()];
    if (!file.base64) card.append(el("span", "", `📄 ${file.name} (كبير جداً للعرض هنا)`));
    else if (type) card.append(download(`data:${type};base64,${file.base64}`, file.name, image(`data:${type};base64,${file.base64}`, file.name)));
    // Never a renderable type: the content comes from model-written code.
    else card.append(download(`data:application/octet-stream;base64,${file.base64}`, file.name, document.createTextNode(`📄 ${file.name}`)));
  }
  return card;
}
