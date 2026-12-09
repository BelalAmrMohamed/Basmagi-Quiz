// =============================================================================
// runtimes/matlab/src/worker.ts
// Web Worker: runs the MATLAB-subset interpreter off the main thread.
// Built to public/assets/notebook-runtime/worker.js and loaded by engine.ts.
// Messages in : putFile | delFile | reset | run | camopen | camframe | camoff | camidle | camlist | vidres
// Messages out: ready | print | warn | img | figure | fig | clc | wrote | vars | progress | done
// =============================================================================
import { Interp, MatlabError } from '../interp/src/index';
import type { Host, RawImage, CameraHost, VideoFileHost } from '../interp/src/index';

const files = new Map<string, RawImage>();
const post = (m: any) => (self as any).postMessage(m);
const extOf = (n: string) => (n.split('.').pop() || 'png').toLowerCase();

const IMAGE_ALIASES: Record<string, string> = {
  'peppers.png': 'pepper.png',
  'test5.png': 'pepper.png',
};
const lookupFile = (p: string): RawImage | null =>
  files.get(p) ?? [...files].find(([k]) => k.toLowerCase() === p.toLowerCase())?.[1] ?? null;

// ---- real camera: the main thread owns getUserMedia; frames come in as messages between statements (Interp.runAsync) ----
type Frame = { w: number; h: number; rgb: Uint8Array };
const cam = { ok: false, failed: false, off: false, idle: false, w: 0, h: 0, name: '', err: '', frame: null as Frame | null, reqW: 0, reqH: 0, reqDev: undefined as number | string | undefined, names: null as string[] | null };
let openWaiters: Array<() => void> = [], frameWaiters: Array<() => void> = [], listWaiters: Array<() => void> = [];
const wake = (list: Array<() => void>) => list.splice(0).forEach((f) => f());
const camera: CameraHost = {
  open(w, h, device) {
    // A plain `webcam` keeps what is open (or what already failed); asking for another size or device switches.
    const same = (w === undefined || (cam.reqW === w && cam.reqH === h)) && (device === undefined || cam.reqDev === device);
    if (cam.ok && same) return Promise.resolve();
    if (cam.failed && w === undefined && device === undefined) return Promise.resolve();
    cam.reqW = w ?? (cam.reqW || 640); cam.reqH = h ?? (cam.reqH || 480); if (device !== undefined) cam.reqDev = device;
    cam.ok = false; cam.failed = false;
    return new Promise<void>((res) => {
      const first = !openWaiters.length; openWaiters.push(res);
      if (first) post({ t: 'cam', op: 'open', w: cam.reqW, h: cam.reqH, device: cam.reqDev });
    });
  },
  list: () => new Promise<void>((res) => { const first = !listWaiters.length; listWaiters.push(res); if (first) post({ t: 'cam', op: 'list' }); }),
  devices: () => cam.names,
  next() { return cam.ok ? new Promise<void>((res) => { frameWaiters.push(res); post({ t: 'cam', op: 'frame' }); }) : Promise.resolve(); },
  info: () => (cam.ok ? { w: cam.w, h: cam.h, name: cam.name } : null),
  take: () => cam.frame,
  preview: (on) => post({ t: 'cam', op: 'preview', on }),
  release() { cam.ok = false; cam.failed = false; cam.off = false; cam.idle = false; cam.frame = null; cam.reqW = 0; cam.reqH = 0; cam.reqDev = undefined; post({ t: 'cam', op: 'close' }); wake(frameWaiters); },
  error: () => cam.err,
  off: () => cam.off,
  idle: () => cam.idle,
};

// ---- video files, player and writer: the main thread decodes / shows / records; this side prefetches one frame ahead ----
type VFrame = { w: number; h: number; rgb: Uint8Array };
const vidPending = new Map<number, { res: (m: any) => void; rej: (e: Error) => void }>();
let vidReq = 0;
function vcall(op: string, payload: Record<string, unknown> = {}): Promise<any> {
  return new Promise((res, rej) => { const req = ++vidReq; vidPending.set(req, { res, rej }); post({ t: 'vid', op, req, ...payload }); });
}
const readers = new Map<number, { index: number; ready: VFrame | null; eof: boolean; busy: boolean; waiters: Array<() => void> }>();
function vfetch(id: number) {
  const r = readers.get(id);
  if (!r || r.busy || r.ready || r.eof) return;
  r.busy = true;
  vcall('frame', { id, index: r.index }).then((m) => {
    r.busy = false;
    if (m.rgb) { r.ready = { w: m.w, h: m.h, rgb: m.rgb }; r.index++; } else r.eof = true;
    wake(r.waiters);
  }, () => { r.busy = false; r.eof = true; wake(r.waiters); });
}
const video: VideoFileHost = {
  async open(name) {
    const m = await vcall('open', { name });
    readers.set(m.id, { index: 0, ready: null, eof: false, busy: false, waiters: [] });
    vfetch(m.id);
    return { id: m.id, w: m.w, h: m.h, fps: m.fps, duration: m.duration, frames: m.frames };
  },
  next(id) {
    const r = readers.get(id);
    if (!r || r.ready || r.eof) return Promise.resolve();
    vfetch(id);
    return new Promise<void>((res) => r.waiters.push(res));
  },
  has: (id) => !!readers.get(id)?.ready,
  take(id) {
    const r = readers.get(id);
    if (!r?.ready) return null;
    const f = r.ready; r.ready = null;
    vfetch(id); // decode the next one while the program works on this one
    return f;
  },
  close(id) { readers.delete(id); post({ t: 'vid', op: 'close', id }); },
  show: async (f) => { await vcall('show', { w: f.w, h: f.h, rgb: f.rgb }); },
  closePlayer() { post({ t: 'vid', op: 'closeplayer' }); },
  recOpen: async (name, w, h, fps) => (await vcall('recopen', { name, w, h, fps })).id,
  recWrite: async (id, f) => { await vcall('recwrite', { id, w: f.w, h: f.h, rgb: f.rgb }); },
  recClose: async (id) => (await vcall('recclose', { id })).name,
};

const host: Host = {
  camera,
  video,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  print: (s) => post({ t: 'print', s }),
  warn: (s) => post({ t: 'warn', s }),
  readImage: (p) => {
    const direct = lookupFile(p);
    if (direct) return direct;
    const alias = IMAGE_ALIASES[p.toLowerCase()];
    return alias ? lookupFile(alias) : null;
  },
  writeImage(p, img) {
    const base = p.split(/[\\/]/).pop()!;
    const raw: RawImage = {
      ...img, bitDepth: 8 * img.channels, format: extOf(base) === 'jpg' ? 'jpg' : extOf(base), fileSize: img.data.length,
      colorType: img.channels === 1 ? 'grayscale' : 'truecolor', filename: '/vfs/' + base, fileModDate: new Date().toUTCString(),
    };
    files.set(base, raw);
    post({ t: 'wrote', name: base, img: raw });
  },
  showImage: (img, o) => post({ t: 'img', w: img.width, h: img.height, rgb: img.rgb, tool: o.tool, name: o.name, fig: o.fig }),
  figure: (id, spec) => post({ t: 'figure', id, spec }),
  newFigure: () => post({ t: 'fig' }),
  closeFigure: (id) => post({ t: 'closefig', id }),
  clc: () => post({ t: 'clc' }),
  beep: () => post({ t: 'beep' }),
  tick: (info) => post({ t: 'progress', ...info }),
  maxPrintElements: 3000,
};
let interp = new Interp(host);

function summary() {
  const out: any[] = [];
  for (const [name, v] of interp.vars as Map<string, any>) {
    if (!v) continue;
    if (v.cls === 'struct') out.push({ name, size: (v.dims ?? [1, 1]).join('x'), cls: 'struct', bytes: 0 });
    else if (v.cls === 'function_handle') out.push({ name, size: '1x1', cls: 'function_handle', bytes: 0 });
    else if (Array.isArray(v.dims)) out.push({ name, size: v.dims.join('x'), cls: v.cls, bytes: v.data.length * (v.cls === 'double' || v.cls === 'cell' ? 8 : v.cls === 'char' ? 2 : 1) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  if (m.t === 'putFile') files.set(m.name, m.img);
  else if (m.t === 'delFile') files.delete(m.name);
  else if (m.t === 'reset') { camera.release(); interp = new Interp(host); post({ t: 'vars', vars: [] }); }
  else if (m.t === 'camopen') {
    cam.ok = !!m.ok; cam.failed = !m.ok; cam.err = m.err || ''; cam.off = false; cam.idle = false;
    if (m.ok) { cam.w = m.w; cam.h = m.h; cam.name = m.name; }
    wake(openWaiters);
  }
  else if (m.t === 'vidres') { const p = vidPending.get(m.req); if (p) { vidPending.delete(m.req); m.ok ? p.res(m) : p.rej(new Error(m.err || 'the video request failed')); } }
  else if (m.t === 'camlist') { cam.names = m.names?.length ? m.names : null; wake(listWaiters); }
  else if (m.t === 'camoff') { // the main thread turned the camera off (preview closed, Turn camera off, page hidden, device unplugged)
    cam.ok = false; cam.failed = false; cam.off = true; cam.frame = null;
    wake(frameWaiters);
  }
  else if (m.t === 'camidle') { // the run ended and the main thread gave the camera back: the next use reopens it with the same request
    cam.ok = false; cam.failed = false; cam.off = false; cam.idle = true; cam.frame = null;
    wake(frameWaiters);
  }
  else if (m.t === 'camframe') { if (m.rgb) cam.frame = { w: m.w, h: m.h, rgb: m.rgb }; wake(frameWaiters); }
  else if (m.t === 'run') {
    const describe = (err: any) => (err instanceof MatlabError ? err.message : 'Internal error: ' + (err?.message ?? String(err)));
    const finish = (error: string | null) => post({ t: 'done', id: m.id, error, vars: summary() });
    if (interp.wantsAsync(m.src)) interp.runAsync(m.src).then(() => finish(null), (err) => finish(describe(err)));
    else {
      let error: string | null = null;
      try { interp.run(m.src); } catch (err: any) { error = describe(err); }
      finish(error);
    }
  }
};
post({ t: 'ready' });
