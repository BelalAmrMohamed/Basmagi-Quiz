// =============================================================================
// runtimes/shared/video-file.ts
// Video files on the main thread, for the engines' VideoReader / vision.VideoPlayer / VideoWriter.
//   * createVideoSource: decodes an uploaded video with a hidden <video> and a canvas, one frame at a time.
//   * createFramePlayer: shows frames the program computed in the preview window (canvas -> captureStream).
//   * createRecorder:    records frames to a downloadable file with MediaRecorder.
// Every piece checks for the browser API it needs and fails with a short, readable reason when it is missing.
// =============================================================================
export interface VideoFrame { w: number; h: number; rgb: Uint8Array }
export interface VideoMeta { w: number; h: number; duration: number; fps: number; frames: number }

export interface VideoSource {
  /** Load the file and measure it. Rejects when the browser cannot decode it. */
  open(blob: Blob): Promise<VideoMeta>;
  /** Frame `index` (0-based) as RGB, or null past the end. */
  frame(index: number): Promise<VideoFrame | null>;
  close(): void;
}

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|ogg|mkv|avi)$/i;
export const isVideoFile = (f: { name: string; type?: string }): boolean => !!f.type?.startsWith('video/') || VIDEO_EXT.test(f.name);

function needDom(what: string) {
  if (typeof document === 'undefined' || !document.createElement) throw new Error(`${what} is not available here`);
}
const toRgb = (px: Uint8ClampedArray, n: number): Uint8Array => {
  const rgb = new Uint8Array(n * 3);
  for (let i = 0, j = 0; i < n; i++, j += 4) { rgb[i * 3] = px[j]; rgb[i * 3 + 1] = px[j + 1]; rgb[i * 3 + 2] = px[j + 2]; }
  return rgb;
};
const once = (el: EventTarget, ok: string, bad: string, ms: number, what: string) =>
  new Promise<void>((res, rej) => {
    const done = (e?: unknown) => { clearTimeout(timer); el.removeEventListener(ok, onOk); el.removeEventListener(bad, onBad); e ? rej(e) : res(); };
    const onOk = () => done(), onBad = () => done(new Error(what));
    const timer = setTimeout(() => done(new Error(what)), ms);
    el.addEventListener(ok, onOk); el.addEventListener(bad, onBad);
  });

/** Frames per second of a playing video, from the media times the browser reports. 30 when it cannot tell. */
async function measureFps(v: HTMLVideoElement): Promise<number> {
  const rvfc = (v as any).requestVideoFrameCallback?.bind(v);
  if (!rvfc) return 30;
  return new Promise<number>((resolve) => {
    const times: number[] = [];
    let finished = false;
    const finish = () => {
      if (finished) return; finished = true;
      try { v.pause(); } catch { /* not playing */ }
      let best = Infinity;
      for (let i = 1; i < times.length; i++) { const d = times[i] - times[i - 1]; if (d > 1e-4 && d < best) best = d; }
      let fps = best < Infinity ? 1 / best : 30;
      if (!(fps >= 1 && fps <= 240)) fps = 30;
      resolve(Math.abs(fps - Math.round(fps)) < 0.02 ? Math.round(fps) : Math.round(fps * 1000) / 1000);
    };
    const tick = (_n: number, md: { mediaTime: number }) => { times.push(md.mediaTime); if (times.length >= 8) finish(); else rvfc(tick); };
    rvfc(tick);
    setTimeout(finish, 1200);
    Promise.resolve(v.play()).catch(finish);
  });
}

export function createVideoSource(): VideoSource {
  let v: HTMLVideoElement | null = null, url = '', canvas: HTMLCanvasElement | null = null, g: CanvasRenderingContext2D | null = null;
  let meta: VideoMeta | null = null;
  function close() {
    if (v) { try { v.pause(); v.removeAttribute('src'); v.load?.(); } catch { /* detached */ } v.remove(); }
    if (url) { try { URL.revokeObjectURL(url); } catch { /* none */ } }
    v = null; url = ''; canvas = null; g = null; meta = null;
  }
  return {
    async open(blob) {
      needDom('Video decoding');
      if (!document.createElement('canvas').getContext) throw new Error('this browser has no canvas support');
      close();
      const el = document.createElement('video');
      el.muted = true; el.playsInline = true; el.preload = 'auto';
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
      url = URL.createObjectURL(blob);
      el.src = url;
      document.body.append(el);
      v = el;
      try { await once(el, 'loadeddata', 'error', 15000, 'this browser cannot decode the video (try an MP4 with H.264, or a WebM file)'); }
      catch (e) { close(); throw e; }
      if (!el.videoWidth || !isFinite(el.duration) || el.duration <= 0) { close(); throw new Error('the video has no readable picture or length'); }
      canvas = document.createElement('canvas'); canvas.width = el.videoWidth; canvas.height = el.videoHeight;
      g = canvas.getContext('2d', { willReadFrequently: true });
      if (!g) { close(); throw new Error('this browser has no canvas support'); }
      const fps = await measureFps(el);
      try { el.currentTime = 0; } catch { /* not seekable yet */ }
      meta = { w: el.videoWidth, h: el.videoHeight, duration: el.duration, fps, frames: Math.max(1, Math.round(el.duration * fps)) };
      return meta;
    },
    async frame(index) {
      const el = v;
      if (!el || !g || !canvas || !meta) throw new Error('the video is closed');
      if (index < 0 || index >= meta.frames) return null;
      const target = Math.min(meta.duration - 1e-3, (index + 0.5) / meta.fps);
      if (Math.abs(el.currentTime - target) > 1e-4 || index === 0) {
        const seeked = once(el, 'seeked', 'error', 5000, 'the browser could not move to that frame of the video');
        el.currentTime = target;
        await seeked;
      }
      if (!g || !canvas) throw new Error('the video is closed');
      g.drawImage(el, 0, 0, canvas.width, canvas.height);
      const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
      return { w: canvas.width, h: canvas.height, rgb: toRgb(px, canvas.width * canvas.height) };
    },
    close,
  };
}

/** The first frame and the measurements of an uploaded video (for the folder list, which shows a thumbnail). */
export async function probeVideo(blob: Blob, create: () => VideoSource = createVideoSource): Promise<{ meta: VideoMeta; first: VideoFrame }> {
  const src = create();
  try {
    const meta = await src.open(blob);
    const first = await src.frame(0);
    if (!first) throw new Error('the video has no frames');
    return { meta, first };
  } finally { src.close(); }
}

/** A canvas the program draws frames on; its stream is what the preview window plays. */
export interface FramePlayer {
  stream: MediaStream;
  /** Draw a frame (the canvas takes the size of the first one). */
  draw(f: VideoFrame): void;
  close(): void;
}
export function createFramePlayer(w: number, h: number): FramePlayer {
  needDom('The video player');
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d');
  if (!g) throw new Error('this browser has no canvas support');
  if (typeof (cv as any).captureStream !== 'function') throw new Error('this browser cannot turn a canvas into a video stream (canvas.captureStream)');
  const stream: MediaStream = (cv as any).captureStream(30);
  let img: ImageData | null = null;
  return {
    stream,
    draw(f) {
      if (cv.width !== f.w || cv.height !== f.h) { cv.width = f.w; cv.height = f.h; img = null; }
      img ??= g.createImageData(f.w, f.h);
      const d = img.data;
      for (let i = 0, j = 0; i < f.w * f.h; i++, j += 4) { d[j] = f.rgb[i * 3]; d[j + 1] = f.rgb[i * 3 + 1]; d[j + 2] = f.rgb[i * 3 + 2]; d[j + 3] = 255; }
      g.putImageData(img, 0, 0);
    },
    close() { try { stream.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ } },
  };
}

export interface Recorder {
  /** Draw one frame; resolves when its time slot (1 / fps) has passed, so the recording runs at the frame rate. */
  write(f: VideoFrame): Promise<void>;
  /** Stop and return the file. */
  finish(): Promise<{ blob: Blob; ext: string; frames: number }>;
}
const MIME_TRIES: Array<[string, string]> = [['video/webm;codecs=vp9', 'webm'], ['video/webm;codecs=vp8', 'webm'], ['video/webm', 'webm'], ['video/mp4', 'mp4']];
export function createRecorder(w: number, h: number, fps: number): Recorder {
  const MR = (globalThis as any).MediaRecorder;
  if (typeof MR !== 'function') throw new Error('this browser cannot record video (MediaRecorder is missing)');
  const player = createFramePlayer(w, h);
  const pick = MIME_TRIES.find(([m]) => typeof MR.isTypeSupported !== 'function' || MR.isTypeSupported(m));
  if (!pick) { player.close(); throw new Error('this browser has no video format it can record'); }
  const rec = new MR(player.stream, { mimeType: pick[0] });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e: BlobEvent) => { if (e.data?.size) chunks.push(e.data); };
  rec.start(250);
  const slot = 1000 / Math.max(1, fps);
  let next = Date.now(), frames = 0;
  return {
    async write(f) {
      player.draw(f); frames++;
      next += slot;
      const wait = next - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait)); else next = Date.now();
    },
    finish: () => new Promise((resolve) => {
      rec.onstop = () => { player.close(); resolve({ blob: new Blob(chunks, { type: pick[0].split(';')[0] }), ext: pick[1], frames }); };
      try { rec.stop(); } catch { rec.onstop(); }
    }),
  };
}
