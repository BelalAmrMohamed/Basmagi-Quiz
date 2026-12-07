// =============================================================================
// runtimes/matlab/src/worker.ts
// Web Worker: runs the MATLAB-subset interpreter off the main thread.
// Built to public/assets/notebook-runtime/worker.js and loaded by engine.ts.
// Messages in : putFile | delFile | reset | run
// Messages out: ready | print | warn | img | figure | fig | clc | wrote | vars | progress | done
// =============================================================================
import { Interp, MatlabError } from '../interp/src/index';
import type { Host, RawImage, CameraHost } from '../interp/src/index';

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
const cam = { ok: false, failed: false, w: 0, h: 0, name: '', err: '', frame: null as Frame | null };
let openWaiters: Array<() => void> = [], frameWaiters: Array<() => void> = [];
const wake = (list: Array<() => void>) => list.splice(0).forEach((f) => f());
const camera: CameraHost = {
  open(w, h) {
    if (cam.ok || cam.failed) return Promise.resolve();
    return new Promise<void>((res) => { const first = !openWaiters.length; openWaiters.push(res); if (first) post({ t: 'cam', op: 'open', w, h }); });
  },
  next() { return cam.ok ? new Promise<void>((res) => { frameWaiters.push(res); post({ t: 'cam', op: 'frame' }); }) : Promise.resolve(); },
  info: () => (cam.ok ? { w: cam.w, h: cam.h, name: cam.name } : null),
  take: () => cam.frame,
  preview: (on) => post({ t: 'cam', op: 'preview', on }),
  release() { cam.ok = false; cam.failed = false; cam.frame = null; post({ t: 'cam', op: 'close' }); wake(frameWaiters); },
  error: () => cam.err,
};
const ASYNC_RE = /\b(webcam|videoinput|snapshot|getsnapshot|preview)\b/;

const host: Host = {
  camera,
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
    cam.ok = !!m.ok; cam.failed = !m.ok; cam.err = m.err || '';
    if (m.ok) { cam.w = m.w; cam.h = m.h; cam.name = m.name; }
    wake(openWaiters);
  }
  else if (m.t === 'camframe') { if (m.rgb) cam.frame = { w: m.w, h: m.h, rgb: m.rgb }; wake(frameWaiters); }
  else if (m.t === 'run') {
    const describe = (err: any) => (err instanceof MatlabError ? err.message : 'Internal error: ' + (err?.message ?? String(err)));
    const finish = (error: string | null) => post({ t: 'done', id: m.id, error, vars: summary() });
    if (ASYNC_RE.test(m.src)) interp.runAsync(m.src).then(() => finish(null), (err) => finish(describe(err)));
    else {
      let error: string | null = null;
      try { interp.run(m.src); } catch (err: any) { error = describe(err); }
      finish(error);
    }
  }
};
post({ t: 'ready' });
