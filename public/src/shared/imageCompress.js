// =============================================================================
// public/src/shared/imageCompress.js
// Resizes and compresses an avatar / banner BEFORE it is uploaded to Supabase
// Storage (see api/_media.js, which enforces the same limits again on the server).
//
//   avatar: <= 512x512 px, <= 200 KB        banner: <= 1600x700 px, <= 600 KB
//
// WebP first, JPEG when the browser cannot encode WebP. If a first encode is
// still over the byte limit the quality drops, then the pixel size shrinks, until
// it fits. The result is bytes (Blob) + a RAW base64 string (no "data:" prefix),
// which is only a transport format for the upload request: nothing here is ever
// stored in localStorage or in the database.
// =============================================================================

export const MEDIA_LIMITS = {
  avatar: { maxBytes: 200 * 1024, maxW: 512, maxH: 512 },
  banner: { maxBytes: 600 * 1024, maxW: 1600, maxH: 700 },
};

const QUALITIES = [0.85, 0.74, 0.62, 0.5, 0.4, 0.3];
const SHRINK_STEP = 0.85;
const MIN_SIDE = 96;

/** Largest size that fits inside maxW x maxH, same aspect ratio, never upscaled. */
export function fitWithin(width, height, maxW, maxH) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const scale = Math.min(1, maxW / w, maxH / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

function defaultCreateCanvas(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob || null), mime, quality);
    } catch (_) {
      resolve(null);
    }
  });
}

/** Blob -> raw base64 (chunked so large inputs never overflow the call stack). */
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * @param {CanvasImageSource & {width?:number,height?:number,naturalWidth?:number,naturalHeight?:number}} source
 * @param {"avatar"|"banner"} kind
 * @param {{ rect?: {x:number,y:number,width:number,height:number}, createCanvas?: Function }} [options]
 *   rect: crop rectangle in source pixels (defaults to the whole image).
 *   createCanvas: injectable for tests.
 * @returns {Promise<{ blob: Blob, base64: string, mime: string, width: number, height: number, bytes: number }>}
 */
export async function compressImage(source, kind, { rect, createCanvas = defaultCreateCanvas } = {}) {
  const limits = MEDIA_LIMITS[kind];
  if (!limits) throw new Error("نوع الصورة غير صالح");

  const srcW = source.naturalWidth || source.width;
  const srcH = source.naturalHeight || source.height;
  if (!srcW || !srcH) throw new Error("تعذّر قراءة الصورة");
  const crop = rect || { x: 0, y: 0, width: srcW, height: srcH };

  let { width, height } = fitWithin(crop.width, crop.height, limits.maxW, limits.maxH);
  let webpWorks = true;

  for (;;) {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    }

    for (const quality of QUALITIES) {
      let mime = "image/webp";
      let blob = webpWorks ? await canvasToBlob(canvas, "image/webp", quality) : null;
      // A browser that cannot encode WebP silently hands back a PNG: use JPEG instead.
      if (!blob || blob.type !== "image/webp") {
        webpWorks = false;
        mime = "image/jpeg";
        blob = await canvasToBlob(canvas, "image/jpeg", quality);
      }
      if (!blob) throw new Error("تعذّر ضغط الصورة");
      if (blob.size <= limits.maxBytes) {
        return { blob, base64: await blobToBase64(blob), mime, width, height, bytes: blob.size };
      }
    }

    const nextW = Math.round(width * SHRINK_STEP);
    const nextH = Math.round(height * SHRINK_STEP);
    if (Math.min(nextW, nextH) < MIN_SIDE) throw new Error("الصورة معقدة جداً، جرّب صورة أخرى");
    width = nextW;
    height = nextH;
  }
}

/** Loads a Blob/File as a decoded image (object URL released straight away). */
export function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("تعذّر قراءة الصورة"));
    };
    img.src = url;
  });
}

/** data: URL (legacy local pictures) -> Blob, without a network request. */
export function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(String(dataUrl || ""));
  if (!m) throw new Error("صيغة الصورة غير صالحة");
  const bin = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}
