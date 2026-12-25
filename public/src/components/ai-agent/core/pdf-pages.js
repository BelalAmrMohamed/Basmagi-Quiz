// view_image source=pdf: renders one page of a PDF attached to the chat. pdf.js is loaded only when first used.
import { pickImage } from "./image-view.js";

const BASE = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/";
const MAX_SIDE = 1600; // larger than other images so scanned text stays readable
let library;

async function loadPdfJs() {
  library ||= import(`${BASE}build/pdf.min.mjs`).then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}build/pdf.worker.min.mjs`;
    return pdfjs;
  }).catch((error) => { library = null; throw error; });
  return library;
}

const userError = (message) => Object.assign(new Error(message), { agentMessage: message, nonRetryable: true });

/** The PDF named `name` (part of the file name is enough), else the most recently attached one. */
export function findPdf(attachments, name = "") {
  const pdfs = attachments.filter((a) => a?.mimeType === "application/pdf" && a.base64);
  const wanted = String(name).trim().toLowerCase();
  const found = wanted ? pdfs.findLast((a) => String(a.name).toLowerCase().includes(wanted)) : pdfs.at(-1);
  if (found) return found;
  if (!pdfs.length) throw userError("No attached PDF is available in this chat. Ask the user to attach it again.");
  throw userError(`No attached PDF matches "${name}". Attached: ${pdfs.map((a) => a.name).join(", ")}.`);
}

export async function pickPdfPage(input, attachments, { load = loadPdfJs, doc = globalThis.document } = {}) {
  const file = findPdf(attachments, input.name);
  const pdfjs = await load();
  const task = pdfjs.getDocument({
    data: Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0)),
    cMapUrl: `${BASE}cmaps/`, cMapPacked: true, standardFontDataUrl: `${BASE}standard_fonts/`,
  });
  try {
    const pdf = await task.promise;
    const pages = Array.from({ length: pdf.numPages }, (_, i) => ({ src: i + 1, label: file.name }));
    return await pickImage(input, pages, {
      convert: async (number) => {
        const page = await pdf.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(3, MAX_SIDE / Math.max(base.width, base.height)) });
        const canvas = doc.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
        return canvas.toDataURL("image/jpeg", 0.85);
      },
    });
  } finally {
    await task.destroy();
  }
}
