// =============================================================================
// runtimes/shared/camera.ts
// The browser webcam for engines (MATLAB `webcam`, `videoinput`, `snapshot`, `preview`).
// getUserMedia only exists on the main thread, so the engine owns this and sends frames to its worker.
// A hidden <video> plays the stream; `grab()` copies its newest frame as interleaved RGB.
// =============================================================================
export interface CameraFrame { w: number; h: number; rgb: Uint8Array }
export interface CameraService {
  /** Ask for the camera (permission prompt). Rejects with a short reason when refused or missing. */
  open(w: number, h: number): Promise<{ w: number; h: number; name: string }>;
  /** Wait for a frame newer than the last grab (at most ~250 ms), then copy it. */
  grab(): Promise<CameraFrame>;
  stream(): MediaStream | null;
  info(): { w: number; h: number; name: string } | null;
  close(): void;
}

export function createCamera(): CameraService {
  let media: MediaStream | null = null, video: HTMLVideoElement | null = null;
  let canvas: HTMLCanvasElement | null = null, g: CanvasRenderingContext2D | null = null, meta: { w: number; h: number; name: string } | null = null;
  let opening: Promise<{ w: number; h: number; name: string }> | null = null;

  function close() {
    try { media?.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ }
    video?.remove();
    media = null; video = null; canvas = null; g = null; meta = null; opening = null;
  }
  async function start(w: number, h: number) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('this browser has no camera API (a secure https page is required)');
    try { media = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: w }, height: { ideal: h } }, audio: false }); }
    catch (e) {
      const name = (e as DOMException)?.name;
      throw new Error(name === 'NotAllowedError' || name === 'SecurityError' ? 'camera permission was denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no camera was found' : (e as Error)?.message || 'the camera could not be opened');
    }
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true; v.srcObject = media;
    v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.append(v);
    video = v;
    await v.play().catch(() => { /* autoplay refused: frames still arrive once playing */ });
    for (let i = 0; i < 100 && !v.videoWidth; i++) await new Promise((r) => setTimeout(r, 50));
    if (!v.videoWidth) { close(); throw new Error('the camera produced no video'); }
    canvas = document.createElement('canvas'); canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    g = canvas.getContext('2d', { willReadFrequently: true });
    meta = { w: v.videoWidth, h: v.videoHeight, name: media.getVideoTracks()[0]?.label || 'Integrated Webcam' };
    return meta;
  }
  return {
    open(w, h) { return meta ? Promise.resolve(meta) : (opening ??= start(w, h).catch((e) => { opening = null; throw e; })); },
    async grab() {
      const v = video;
      if (!v || !g || !canvas) throw new Error('camera is closed');
      await new Promise<void>((res) => {
        const done = () => { clearTimeout(timer); res(); };
        const timer = setTimeout(done, 250);
        if (typeof (v as any).requestVideoFrameCallback === 'function') (v as any).requestVideoFrameCallback(done); else setTimeout(done, 33);
      });
      if (!g || !canvas) throw new Error('camera is closed');
      g.drawImage(v, 0, 0, canvas.width, canvas.height);
      const px = g.getImageData(0, 0, canvas.width, canvas.height).data, n = canvas.width * canvas.height, rgb = new Uint8Array(n * 3);
      for (let i = 0, j = 0; i < n; i++, j += 4) { rgb[i * 3] = px[j]; rgb[i * 3 + 1] = px[j + 1]; rgb[i * 3 + 2] = px[j + 2]; }
      return { w: canvas.width, h: canvas.height, rgb };
    },
    stream: () => media,
    info: () => meta,
    close,
  };
}
