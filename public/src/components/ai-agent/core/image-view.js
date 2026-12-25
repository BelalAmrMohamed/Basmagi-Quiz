// view_image: finds the images of a lesson, quiz or notebook, shrinks the requested one and hands it to the model.
// Tool results are text only, so the image travels as an attachment on a user message added to the wire copy.

export const IMAGE_SOURCES = ["lesson", "quiz", "notebook_markdown", "notebook_output", "pdf"];
export const IMAGE_MAX_SIDE = 1024;
const MAX_IMAGES_PER_STEP = 6;

const MD_IMAGE = /!\[(?!video\]|audio\])[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)/gi;
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
const DIRECT_IMAGE = /^(?:data:image\/|[^\s]+\.(?:png|jpe?g|gif|webp|svg|bmp)(?:\?[^\s]*)?$)/i;

/** Every image reference inside a string, array or object, in reading order, without duplicates. */
export function extractImageRefs(value, out = [], key = "") {
  if (typeof value === "string") {
    const found = [];
    for (const re of [MD_IMAGE, HTML_IMAGE]) for (const m of value.matchAll(re)) found.push([m.index, m[1]]);
    found.sort((a, b) => a[0] - b[0]);
    for (const [, src] of found) if (!out.includes(src)) out.push(src);
    const bare = value.trim();
    if (!found.length && /^(?:image|img|imageurl|src)$/i.test(key) && DIRECT_IMAGE.test(bare) && !out.includes(bare)) out.push(bare);
  } else if (Array.isArray(value)) {
    for (const item of value) extractImageRefs(item, out, key);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) extractImageRefs(v, out, k);
  }
  return out;
}

/** Blob or URL -> JPEG data URL no larger than IMAGE_MAX_SIDE (white behind transparency). */
export async function toModelImage(source, { doc = globalThis.document, maxSide = IMAGE_MAX_SIDE } = {}) {
  const isBlob = typeof source !== "string";
  const url = isBlob ? URL.createObjectURL(source) : source;
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error("The image could not be loaded."));
      img.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || maxSide, img.naturalHeight || maxSide));
    const canvas = doc.createElement("canvas");
    canvas.width = Math.max(1, Math.round((img.naturalWidth || maxSide) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || maxSide) * scale));
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    if (isBlob) URL.revokeObjectURL(url);
  }
}

const userError = (message) => Object.assign(new Error(message), { agentMessage: message, nonRetryable: true });

/**
 * Picks image number `input.index` (1-based) out of `candidates` and prepares it.
 * @param {Array<{src: string|Blob, label?: string}>} candidates
 * @returns {Promise<{text: string, view: {source: string, label: string, src: string, total: number, index: number}}>}
 */
export async function pickImage(input, candidates, { title = "", convert = toModelImage } = {}) {
  if (!candidates.length) throw userError(`No images were found in this ${input.source}.`);
  const index = Math.floor(Number(input.index) || 1);
  const chosen = candidates[index - 1];
  if (!chosen) throw userError(`Image ${index} does not exist; there are ${candidates.length}.`);
  const src = await convert(chosen.src);
  const label = chosen.label || title;
  return {
    text: `Image ${index} of ${candidates.length} from ${input.source}${label ? ` "${label}"` : ""} is attached below.`,
    view: { source: input.source, label, src, index, total: candidates.length },
  };
}

/**
 * Wire messages for `history`: after each run of tool results, one user message carries the images those results
 * read. Only images of the current turn are sent (older ones were already answered, and cost tokens).
 */
export function toWireWithImages(history, toWireMessage = (m) => m) {
  let lastUser = -1;
  history.forEach((m, i) => { if (m?.role === "user" && !m.hidden) lastUser = i; });
  const out = [];
  let pending = [];
  const flush = () => {
    if (!pending.length) return;
    out.push({
      role: "user",
      content: "Images returned by view_image (tool output, not a message from the user):",
      attachments: pending.slice(-MAX_IMAGES_PER_STEP),
    });
    pending = [];
  };
  history.forEach((m, i) => {
    if (m?.role !== "tool") flush();
    out.push(toWireMessage(m));
    const src = i > lastUser && m?.role === "tool" ? m.imageView?.src : "";
    const match = /^data:(image\/[a-z+]+);base64,(.+)$/i.exec(src || "");
    if (match) pending.push({ mimeType: match[1], base64: match[2], name: `view_image_${pending.length + 1}.jpg` });
  });
  flush();
  return out;
}
