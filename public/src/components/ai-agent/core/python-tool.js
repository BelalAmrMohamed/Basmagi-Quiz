// The run_python tool: chat files in, Python run, a result card for the user and a text result for the model.
import { createPythonRunner, safeName } from "./python-runner.js";
import { listChatPdfs } from "./file-tools.js";
import { GENERATED_FILE_CARD_PREFIX } from "../ai-agent-result-cards.js";
import { createCodeRunCard } from "../components/code-run-card.js";
import { createPluginSuggestionCard } from "../components/code-plugin-view.js";
import { PY_PACKS } from "../../../shared/python-packs.js";

const MODEL_TEXT = 6000;
let runner = null;

const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
export function toBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Every file of the chat: what the user attached and what the agent created. Later names win. */
export function chatFiles(history, extra = []) {
  const found = new Map();
  const add = (name, bytes) => found.set(safeName(name), bytes);
  for (const m of history) {
    if (typeof m?.content === "string" && m.content.startsWith(GENERATED_FILE_CARD_PREFIX)) {
      try {
        const file = JSON.parse(m.content.slice(GENERATED_FILE_CARD_PREFIX.length));
        if (!file.base64 && typeof file.content === "string") add(file.filename, new TextEncoder().encode(file.content));
      } catch { /* not a file card */ }
    }
  }
  for (const a of [...listChatPdfs(history), ...extra]) {
    if (!a?.base64 || !a.name) continue;
    try { add(a.name, fromBase64(a.base64)); } catch { /* broken data */ }
  }
  return [...found].map(([name, bytes]) => ({ name, bytes }));
}

export function imageUrl({ w, h, rgb }, doc = document) {
  const canvas = doc.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const data = new ImageData(w, h);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) data.data.set([rgb[i], rgb[i + 1], rgb[i + 2], 255], j);
  canvas.getContext("2d").putImageData(data, 0, 0);
  const scale = Math.min(1, 1280 / Math.max(w, h));
  let out = canvas;
  if (scale < 1) {
    out = doc.createElement("canvas");
    out.width = Math.round(w * scale);
    out.height = Math.round(h * scale);
    out.getContext("2d").drawImage(canvas, 0, 0, out.width, out.height);
  }
  const png = out.toDataURL("image/png");
  return png.length < 1_500_000 ? png : out.toDataURL("image/jpeg", 0.85);
}

export async function runPythonTool(toolCall, { conversation, history, attachments, signal, container, vision }) {
  const code = String(toolCall.input?.code || "");
  if (!code.trim()) return "No code was given.";
  runner ??= createPythonRunner();
  const result = await runner.run(code, { conversation, attachments: chatFiles(history, attachments), signal });
  const offer = (reason) => {
    const card = createPluginSuggestionCard({ plugin: "python", reason });
    if (card) container.appendChild(card);
  };
  if (result.notInstalled) {
    offer("نزّل Python من صفحة الإضافة لتشغيل الكود.");
    return "NOT RUN: Python is not downloaded on this device. A card was shown so the user can download it. Do not claim any result.";
  }
  if (result.missingPack) offer(`هذا الكود يحتاج إلى حزمة «${PY_PACKS[result.missingPack].labelAr}».`);

  const images = result.images.map((img) => imageUrl(img));
  let room = 6 * 1024 * 1024;
  const files = result.files.map(({ name, bytes }) => {
    if (bytes.length > room) return { name, size: bytes.length };
    room -= bytes.length;
    return { name, size: bytes.length, base64: toBase64(bytes) };
  });
  const record = { code, ok: result.ok, output: result.text.trim(), images, files };
  toolCall.resultMeta = {
    codeRun: record,
    ...(vision && images[0] ? { imageView: { source: "python", label: "Python output", src: images[0], index: 1, total: images.length } } : {}),
  };
  container.appendChild(createCodeRunCard(record));

  return [
    result.ok ? "Ran successfully." : "The code failed.",
    result.missingPack ? `It needs the "${PY_PACKS[result.missingPack].label}" pack, which the user has not downloaded (a card was shown).` : "",
    result.text.trim() ? `Output:\n${result.text.trim().slice(0, MODEL_TEXT)}` : "No text output.",
    images.length ? `${images.length} image(s) are already shown to the user.${vision ? " The first one is attached for you." : ""}` : "",
    files.length ? `Files created (shown to the user): ${files.map((f) => f.name).join(", ")}` : "",
    result.available?.length ? `Files in the working folder: ${result.available.slice(0, 30).join(", ")}` : "",
  ].filter(Boolean).join("\n");
}
