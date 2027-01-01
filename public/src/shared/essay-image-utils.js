// Client-side image compression for essay answers (canvas re-encode strips metadata).
export const MAX_TOTAL_PAYLOAD_BYTES = 20 * 1024 * 1024;

export async function compressImagesToWebP(files, { maxWidth = 1600, quality = 0.82 } = {}) {
  const out = [];
  for (const file of files) {
    if (!file?.type?.startsWith("image/")) continue;
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, maxWidth / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    const dataUrl = canvas.toDataURL("image/webp", quality);
    // Browsers without WebP encoding return PNG: keep the real type.
    const mimeType = dataUrl.slice(5, dataUrl.indexOf(";"));
    const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    const decodedBytes = Math.round((base64.length * 3) / 4);
    out.push({
      name: file.name || "image.webp",
      mimeType,
      base64,
      byteLength: base64.length,
      decodedBytes,
      originalBytes: Number(file.size) || 0,
      width: canvas.width,
      height: canvas.height,
      previewUrl: dataUrl,
    });
  }
  return out;
}

export const payloadBytes = (images) => images.reduce((sum, i) => sum + i.byteLength, 0);
