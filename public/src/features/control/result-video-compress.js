// =============================================================================
// public/src/features/control/result-video-compress.js
// In-browser compression for result-page videos (developers, /control only).
//
// Output (hard rules, so a clip stays cheap to serve):
//   MP4 / H.264 / AAC mono 48 kbps, up to 480p on the short side (854 on the long side),
//   24 fps, at most 30 s, +faststart (plays before it finishes downloading).
//   Target size 3 MB; the final file must be <= 6 MB (the server and the bucket enforce it too).
//
// Uses mediabunny (WebCodecs, hardware encoder) loaded from a pinned CDN URL on demand, so
// no other page ever downloads it. Needs a browser with an H.264 encoder (Chrome / Edge / Safari).
// Pure helpers are exported for the unit tests; the browser-only code is below them.
// =============================================================================
export const MB = 1024 * 1024;
export const COMPRESS_LIMITS = Object.freeze({
  targetBytes: 3 * MB,
  acceptBytes: Math.round(3.75 * MB), // first pass at or under this is kept; above it we retry smaller
  maxBytes: 6 * MB,
  maxDurationSec: 30,
  shortSide: 480,
  longSide: 854,
  fps: 24,
  audioBps: 48000,
  // Each retry also shrinks the picture and frame rate: that cuts the size even when an encoder ignores its bitrate.
  ladder: [
    { scale: 1, fps: 24, mode: "variable" }, // variable bitrate: tiny files for easy clips
    { scale: 0.75, fps: 24, mode: "constant" },
    { scale: 0.55, fps: 15, mode: "constant" },
  ],
});

const MEDIABUNNY_URL = "https://cdn.jsdelivr.net/npm/mediabunny@1.66.5/dist/bundles/mediabunny.min.mjs";

/** Even output size that fits 480 (short side) x 854 (long side) without upscaling. */
export function fitSize(width, height, { shortSide, longSide } = COMPRESS_LIMITS) {
  const w = Math.max(2, Math.round(Number(width) || 0));
  const h = Math.max(2, Math.round(Number(height) || 0));
  const scale = Math.min(1, shortSide / Math.min(w, h), longSide / Math.max(w, h));
  const even = (n) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(w), height: even(h) };
}

/** Video bitrate (bits/s) that lands a clip of `durationSec` near `targetBytes`, after audio and ~5% container overhead. */
export function videoBitrateFor(durationSec, targetBytes = COMPRESS_LIMITS.targetBytes, audioBps = COMPRESS_LIMITS.audioBps) {
  const d = Math.max(0.5, Number(durationSec) || 0);
  const bits = targetBytes * 8 * 0.95 - audioBps * d;
  return Math.max(60_000, Math.floor(bits / d));
}

export const formatMB = (bytes) => `${(bytes / MB).toFixed(2)}MB`;

/**
 * @param {File|Blob} file
 * @param {{ onProgress?: (ratio:number, attempt:number)=>void, signal?: AbortSignal }} [opts]
 * @returns {Promise<{ blob: Blob, bytes: number, durationSec: number, width: number, height: number, attempts: number, trimmed: boolean, warnings: string[] }>}
 */
export async function compressVideo(file, { onProgress, signal } = {}) {
  const L = COMPRESS_LIMITS;
  const url = MEDIABUNNY_URL; // a variable, so the bundler leaves this runtime import alone
  const mb = await import(url);
  const warnings = [];

  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error("الملف لا يحتوي على فيديو يمكن قراءته.");
  const fullDuration = await input.computeDuration();
  const hasAudio = !!(await input.getPrimaryAudioTrack());
  const durationSec = Math.min(fullDuration, L.maxDurationSec);
  const trimmed = fullDuration > L.maxDurationSec + 0.05;
  if (trimmed) warnings.push(`تم اقتصاص الفيديو إلى أول ${L.maxDurationSec} ثانية.`);
  const sizeFor = (scale) => fitSize(track.displayWidth, track.displayHeight, { shortSide: L.shortSide * scale, longSide: L.longSide * scale });

  const first = sizeFor(1);
  const codec = await mb.getFirstEncodableVideoCodec(["avc"], first);
  if (codec !== "avc") throw new Error("هذا المتصفح لا يدعم ترميز H.264. استخدم Chrome أو Edge أو Safari على الكمبيوتر.");

  let target = L.targetBytes;
  let best = null;
  for (let attempt = 1; attempt <= L.ladder.length; attempt++) {
    const step = L.ladder[attempt - 1];
    const { width, height } = sizeFor(step.scale);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target: new mb.BufferTarget() });
    const conversion = await mb.Conversion.init({
      input,
      output,
      trim: { start: 0, end: durationSec },
      video: {
        width, height, fit: "contain", frameRate: step.fps, codec: "avc", keyFrameInterval: 2, forceTranscode: true,
        quality: new mb.Quality({ bitrate: videoBitrateFor(durationSec, target), bitrateMode: step.mode }),
      },
      audio: { numberOfChannels: 1, codec: "aac", bitrate: L.audioBps, forceTranscode: true },
      tags: {}, // do not carry the source's metadata (titles, GPS, ...) into a public file
      showWarnings: false,
    });
    if (!conversion.isValid) throw new Error("تعذر تحويل هذا الملف في المتصفح. جرّب صيغة MP4 أو WebM.");
    if (hasAudio && conversion.discardedTracks.some((t) => t.track?.type === "audio" || t.track?.isAudioTrack?.())) {
      if (!warnings.some((w) => w.includes("الصوت"))) warnings.push("تعذر ترميز الصوت في هذا المتصفح، فالفيديو بدون صوت.");
    }
    conversion.onProgress = (p) => onProgress?.(Math.min(1, Math.max(0, p)), attempt);
    const onAbort = () => conversion.cancel();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await conversion.execute();
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    const bytes = output.target.buffer?.byteLength || 0;
    if (!bytes) throw new Error("فشل التحويل: الملف الناتج فارغ.");
    if (!best || bytes < best.bytes) best = { buffer: output.target.buffer, bytes, attempt, width, height };
    if (bytes <= L.acceptBytes) break;
    // Too big: aim a little under the target, scaled by how far over we landed.
    target = Math.round(target * (L.targetBytes / bytes) * 0.9);
  }

  if (best.bytes > L.maxBytes) {
    throw new Error(`الحجم بعد الضغط ${formatMB(best.bytes)} وهو أكبر من 6MB. اقصّ الفيديو أو اختر مقطعاً أقصر.`);
  }
  return {
    blob: new Blob([best.buffer], { type: "video/mp4" }),
    bytes: best.bytes,
    durationSec: Math.round(durationSec * 100) / 100,
    width: best.width,
    height: best.height,
    attempts: best.attempt,
    trimmed,
    warnings,
  };
}

/** A WebP poster (<= 480 px wide, ~30-60 KB) grabbed from the ORIGINAL file, which this browser can already play. */
export async function makePoster(file, durationSec = 2) {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    await new Promise((res, rej) => {
      video.onloadeddata = res;
      video.onerror = () => rej(new Error("تعذر قراءة الفيديو لاستخراج الصورة المصغّرة."));
    });
    video.currentTime = Math.min(1, Math.max(0, durationSec * 0.3));
    await new Promise((res) => { video.onseeked = res; });
    const scale = Math.min(1, 480 / video.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(2, Math.round(video.videoHeight * scale));
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    let blob = null;
    for (const q of [0.7, 0.55, 0.4]) {
      blob = await new Promise((res) => canvas.toBlob(res, "image/webp", q));
      if (blob && blob.size <= 60 * 1024) break;
    }
    if (!blob || blob.type !== "image/webp") throw new Error("تعذر إنشاء الصورة المصغّرة.");
    if (blob.size > 512 * 1024) throw new Error("الصورة المصغّرة كبيرة جداً.");
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}
