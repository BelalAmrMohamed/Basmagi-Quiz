// =============================================================================
// runtimes/shared/camera.ts
// The browser webcam for engines (MATLAB `webcam`, `videoinput`, `snapshot`, `preview`).
// getUserMedia only exists on the main thread, so the engine owns this and sends frames to its worker.
// A hidden <video> plays the stream; `grab()` copies its newest frame as interleaved RGB.
// =============================================================================
export interface CameraFrame { w: number; h: number; rgb: Uint8Array }
export interface CameraService {
  /**
   * Ask for the camera (permission prompt). Rejects with a short reason when refused or missing.
   * `device` picks a camera: a 1-based index into the browser's list, or (part of) its name. Asking for another size or
   * device than the one that is open switches to it; asking for the same one returns what is open.
   */
  open(w?: number, h?: number, device?: number | string): Promise<{ w: number; h: number; name: string }>;
  /** Wait for a frame newer than the last grab (at most ~250 ms), then copy it. */
  grab(): Promise<CameraFrame>;
  stream(): MediaStream | null;
  info(): { w: number; h: number; name: string } | null;
  /** Stop the stream and remove the hidden <video>. The service can be opened again afterwards. */
  close(): void;
  /** `close()` for good: also removes the page listeners. `open` rejects afterwards. */
  dispose(): void;
  /** Called when the camera stopped by itself: the page was hidden or closed (`pagehide`), or the device was unplugged or its permission revoked. Not called by `close()` / `dispose()`. */
  onEnded?: () => void;
}

export interface CameraList {
  /** Names of the cameras, in the browser's order. Empty when the browser has no labels yet (no camera permission so far) or no camera. */
  names: string[];
  /** The browser listed at least one camera but hides the names until the learner allows camera access. */
  hidden: boolean;
}
async function videoInputs(): Promise<MediaDeviceInfo[]> {
  const md = navigator.mediaDevices;
  if (!md?.enumerateDevices) return [];
  return (await md.enumerateDevices()).filter((d) => d.kind === 'videoinput');
}
/** The cameras this browser knows. Does not prompt for permission: labels are only available once access was granted. */
export async function listCameras(): Promise<CameraList> {
  let devs: MediaDeviceInfo[] = [];
  try { devs = await videoInputs(); } catch { /* no enumerateDevices */ }
  const labelled = devs.length > 0 && devs.every((d) => !!d.label);
  return { names: labelled ? devs.map((d) => d.label) : [], hidden: devs.length > 0 && !labelled };
}

export function createCamera(): CameraService {
  let media: MediaStream | null = null, video: HTMLVideoElement | null = null;
  let canvas: HTMLCanvasElement | null = null, g: CanvasRenderingContext2D | null = null, meta: { w: number; h: number; name: string } | null = null;
  let opening: Promise<{ w: number; h: number; name: string }> | null = null;
  let disposed = false, reqKey = '', gen = 0; // `gen` changes on every close(): an open() that was still in flight then knows it must give its stream back

  /** The page is going away (or going into the back/forward cache): turn the camera off instead of leaving its light on. */
  const onPageHide = () => { if (!media) return; close(); svc.onEnded?.(); };
  /** The device was unplugged or the permission was revoked. */
  const onTrackEnded = () => { if (!media) return; close(); svc.onEnded?.(); };

  function close() {
    gen++;
    try { window.removeEventListener('pagehide', onPageHide); } catch { /* no window */ }
    try { media?.getTracks().forEach((t) => { t.removeEventListener('ended', onTrackEnded); t.stop(); }); } catch { /* already stopped */ }
    if (video) { try { video.pause(); video.srcObject = null; } catch { /* detached */ } video.remove(); }
    media = null; video = null; canvas = null; g = null; meta = null; opening = null;
  }
  /** Device id for `device` (1-based index, or a name or part of it). Names need labels, so the first lookup may ask for permission. */
  async function pick(device: number | string | undefined): Promise<string | undefined> {
    if (device === undefined) return undefined;
    let devs = await videoInputs();
    if (typeof device === 'number') {
      const d = devs[Math.round(device) - 1];
      if (!d) throw new Error(`the index of the webcam is invalid (${devs.length} found)`);
      return d.deviceId || undefined;
    }
    if (devs.length && !devs.some((d) => d.label)) { // names are hidden until access is granted
      try { (await navigator.mediaDevices.getUserMedia({ video: true, audio: false })).getTracks().forEach((t) => t.stop()); } catch { /* start() reports the refusal */ }
      devs = await videoInputs();
    }
    const q = device.trim().toLowerCase();
    const hit = devs.find((d) => d.label.toLowerCase() === q) ?? devs.find((d) => q && d.label.toLowerCase().includes(q));
    if (!hit) throw new Error(`unable to find a webcam named '${device}'`);
    return hit.deviceId || undefined;
  }
  const stopStream = (m: MediaStream | null) => { try { m?.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ } };
  async function start(w: number, h: number, device?: number | string) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('this browser has no camera API (a secure https page is required)');
    const my = gen;
    const id = await pick(device);
    if (my !== gen || disposed) throw new Error('the camera service was closed');
    let got: MediaStream | null = null;
    // A camera that was just released (by this page or another app) can need a moment before it can be opened again: one retry.
    for (let attempt = 0; !got; attempt++) {
      try { got = await navigator.mediaDevices.getUserMedia({ video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: w }, height: { ideal: h } }, audio: false }); }
      catch (e) {
        const name = (e as DOMException)?.name;
        if (attempt === 0 && (name === 'NotReadableError' || name === 'AbortError') && my === gen && !disposed) { await new Promise((r) => setTimeout(r, 400)); if (my !== gen || disposed) throw new Error('the camera service was closed'); continue; }
        throw new Error(name === 'NotAllowedError' || name === 'SecurityError' ? 'camera permission was denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no camera was found' : name === 'NotReadableError' || name === 'AbortError' ? 'the camera is in use by another app or browser tab' : (e as Error)?.message || 'the camera could not be opened');
      }
    }
    // close() ran while the browser was asking: nobody wants this stream any more, so it must not keep the camera on.
    if (my !== gen || disposed) { stopStream(got); throw new Error('the camera service was closed'); }
    media = got;
    window.addEventListener('pagehide', onPageHide);
    for (const t of media.getVideoTracks()) t.addEventListener('ended', onTrackEnded);
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true; v.srcObject = media;
    v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.append(v);
    video = v;
    await v.play().catch(() => { /* autoplay refused: frames still arrive once playing */ });
    for (let i = 0; i < 100 && !v.videoWidth && my === gen; i++) await new Promise((r) => setTimeout(r, 50));
    if (my !== gen) throw new Error('the camera service was closed'); // close() already stopped the stream and removed the <video>
    if (!v.videoWidth) { close(); throw new Error('the camera produced no video'); }
    canvas = document.createElement('canvas'); canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    g = canvas.getContext('2d', { willReadFrequently: true });
    meta = { w: v.videoWidth, h: v.videoHeight, name: media.getVideoTracks()[0]?.label || 'Integrated Webcam' };
    return meta;
  }
  const svc: CameraService = {
    open(w, h, device) {
      if (disposed) return Promise.reject(new Error('the camera service was closed'));
      const key = `${w ?? ''}x${h ?? ''}|${device ?? ''}`;
      const same = (!w && device === undefined) || key === reqKey; // a plain `webcam` keeps whatever is open
      if (meta && same) return Promise.resolve(meta);
      if (opening && same) return opening;
      if (meta || opening) close(); // another device or size: switch
      reqKey = key;
      return (opening = start(w || 640, h || 480, device).catch((e) => { opening = null; reqKey = ''; throw e; }));
    },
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
    dispose() { disposed = true; close(); },
  };
  return svc;
}
