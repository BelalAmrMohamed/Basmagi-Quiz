// Phase 8: simulated camera and video (Lecture 9). Real webcams are impossible in a synchronous worker (plan D5),
// so every device renders the same deterministic demo scene driven by the run's elapsed time.
import { V, S, T, mk, num, str, toStr, isT, isS, isStr, mkStruct, scalarOf } from './values';
import { Def, err } from './lib-common';
import type { Builtin } from './lib-common';

export const VIDEO_NOTICE = 'Camera is simulated (demo scene). This environment has no camera access.\nالكاميرا محاكاة (مشهد تجريبي). لا تتوفر كاميرا في هذه البيئة.\n';
const FORMATS = ['MJPG_640x360', 'MJPG_640x480', 'MJPG_1280x720'];
export const STATIC_SECONDS = 2, CYCLE_SECONDS = 12;

export interface Dev { w: number; h: number; running: boolean; previewFig: number; /** A real camera (Host.camera), not the demo scene. */ real?: boolean }
const devs = new WeakMap<object, Map<number, Dev>>();
export const RES_FORMAT = (w: number, h: number) => `${w}x${h}`;
const RESOLUTIONS = ['320x240', '640x360', '640x480', '1280x720'];
/** The camera record behind a `webcam` / `videoinput` struct of interpreter `I`, if `v` is one. */
export function deviceFor(I: object, v: V): Dev | null {
  const id = isS(v) && v.data[0]?.DeviceID_ ? (v.data[0].DeviceID_ as T).data[0] : 0;
  return devs.get(I)?.get(id) ?? null;
}
const noticed = new WeakSet<object>();

/** One RGB frame (uint8, H x W x 3) of the demo scene at `elapsedSec` since the run started. */
export function sceneFrame(w: number, h: number, elapsedSec: number): T {
  const out = mk('uint8', [h, w, 3]), n = w * h;
  const phase = ((elapsedSec % CYCLE_SECONDS) + CYCLE_SECONDS) % CYCLE_SECONDS;
  const rw = Math.round(w * 0.3), rh = Math.round(h * 0.5), y0 = Math.round((h - rh) / 2);
  const x0 = phase < STATIC_SECONDS ? NaN : Math.round(-rw + ((phase - STATIC_SECONDS) / (CYCLE_SECONDS - STATIC_SECONDS)) * (w + rw));
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
    const p = y + h * x, inRect = x0 === x0 && x >= x0 && x < x0 + rw && y >= y0 && y < y0 + rh;
    if (inRect) { out.data[p] = 245; out.data[p + n] = 245; out.data[p + 2 * n] = 245; }
    else { out.data[p] = Math.round(40 + 60 * x / w); out.data[p + n] = Math.round(40 + 60 * y / h); out.data[p + 2 * n] = 90; }
  }
  return out;
}

export function registerVideo(B: Record<string, Builtin>, def: Def) {
  const table = (I: object) => { let m = devs.get(I); if (!m) devs.set(I, m = new Map()); return m; };
  const notice = (I: any) => { if (!noticed.has(I)) { noticed.add(I); I.host.print(VIDEO_NOTICE); } };
  const parseRes = (fmt: string): [number, number] => {
    const m = /(\d+)x(\d+)/i.exec(fmt); return m ? [+m[1], +m[2]] : [640, 480];
  };
  const cellOf = (xs: string[]): V => ({ cls: 'cell', dims: [1, xs.length], data: xs.map(x => str(x)) } as any);
  /** The real camera when the host has one and it opened; otherwise null, after telling the learner why the demo scene is used. */
  const real = (I: any) => {
    const cam = I.host.camera;
    if (!cam) { notice(I); return null; }
    const info = cam.info();
    if (info) return info as { w: number; h: number; name: string };
    if (!noticed.has(I)) { noticed.add(I); I.host.print(`Camera unavailable${cam.error() ? ' (' + cam.error() + ')' : ''}. Using a simulated demo scene instead.\nالكاميرا غير متاحة. سيتم استخدام مشهد تجريبي محاكى.\n`); }
    return null;
  };
  const mkObj = (I: any, kind: string, w: number, h: number, extra: Record<string, V> = {}, isReal = false): S => {
    const t = table(I), id = t.size + 1; t.set(id, { w, h, running: false, previewFig: 0, real: isReal });
    const s = mkStruct([], [1, 1]);
    Object.assign(s.data[0], { Name: str(kind), VideoResolution: mk('double', [1, 2], Float64Array.of(w, h)), Running: str('off'), DeviceID_: num(id) }, extra);
    s.keys = Object.keys(s.data[0]); return s;
  };
  const devOf = (I: any, v: V | undefined, fn: string): Dev => {
    const id = v && isS(v) && v.data[0].DeviceID_ ? (v.data[0].DeviceID_ as T).data[0] : 0;
    return table(I).get(id) ?? err(`Error using ${fn}: Invalid or deleted camera object.`);
  };
  const adaptorCheck = (a: V[], fn: string) => { if (a[0] && isStr(a[0]) && toStr(a[0]).toLowerCase() !== 'winvideo') err(`Error using ${fn}: Unknown adaptor '${toStr(a[0])}'. Only 'winvideo' is available (simulated camera).`); };

  /** Real camera names the browser gave at the last `list()` (the async layer asks before calling), else null. */
  const names = (I: any): string[] | null => { const n = I.host.camera?.devices?.(); return n && n.length ? n : null; };
  def('imaqhwinfo', (a, _n, I) => {
    const found = names(I), cam = I.host.camera;
    // With camera support the browser's own device names are used (it hides them until camera access is allowed); the demo scene is only announced when the host has no camera at all.
    if (!cam) notice(I);
    const list = found ?? (cam ? [cam.info()?.name ?? 'Default Camera'] : ['Simulated Camera']);
    const s = mkStruct([], [1, 1]), r = s.data[0];
    if (!a.length) Object.assign(r, { InstalledAdaptors: cellOf(['winvideo']) });
    else if (a.length === 1) { adaptorCheck(a, 'imaqhwinfo'); Object.assign(r, { AdaptorName: str('winvideo'), DeviceIDs: { cls: 'cell', dims: [1, list.length], data: list.map((_, i) => num(i + 1)) } as any }); }
    else {
      adaptorCheck(a, 'imaqhwinfo');
      const id = a[1] && isT(a[1]) && a[1].data.length ? Math.round(Number(a[1].data[0])) : 1;
      if (!(id >= 1 && id <= list.length)) err('Error using imaqhwinfo: Invalid device ID.');
      Object.assign(r, { DeviceName: str(list[id - 1]), DefaultFormat: str(FORMATS[1]), SupportedFormats: cellOf(FORMATS), DeviceID: num(id) });
    }
    s.keys = Object.keys(r); return [s];
  });
  /** webcam(n) / webcam('name') / videoinput('winvideo', n): a camera that is not there is an error, not a silent switch to the demo scene. */
  const wanted = (I: any, sel: V | undefined, fn: string) => {
    if (!sel) return;
    const cam = I.host.camera;
    if (cam) { // the host already tried to open that camera: its answer decides
      if (!cam.info()) { const e: string = cam.error(); err(`Error using ${fn}: ${e ? e[0].toUpperCase() + e.slice(1) : 'The camera could not be opened'}.`); }
      return;
    }
    if (isStr(sel)) {
      const q = toStr(sel).trim().toLowerCase();
      if (!(q && 'simulated camera'.includes(q))) err(`Error using ${fn}: Unable to find a webcam named '${toStr(sel)}'.`);
    } else if (isT(sel) && sel.data.length && Math.round(Number(sel.data[0])) !== 1) err(`Error using ${fn}: The index of the webcam is invalid (1 found).`);
  };
  def('videoinput', (a, _n, I) => {
    adaptorCheck(a, 'videoinput');
    wanted(I, a[1], 'videoinput');
    const fmt = a[2] && isStr(a[2]) ? toStr(a[2]) : FORMATS[1], [w, h] = parseRes(fmt), cam = real(I);
    if (cam) return [mkObj(I, cam.name, cam.w, cam.h, { VideoFormat: str(`${cam.w}x${cam.h}`) }, true)];
    return [mkObj(I, 'Simulated Camera', w, h, { VideoFormat: str(fmt) })];
  });
  def('webcam', (a, _n, I) => {
    wanted(I, a[0], 'webcam');
    const cam = real(I);
    const extra = (w: number, h: number) => ({ Resolution: str(RES_FORMAT(w, h)), AvailableResolutions: cellOf(RESOLUTIONS.includes(RES_FORMAT(w, h)) ? RESOLUTIONS : [...RESOLUTIONS, RES_FORMAT(w, h)]) });
    const o = cam ? mkObj(I, cam.name, cam.w, cam.h, extra(cam.w, cam.h), true) : mkObj(I, 'Simulated Camera', 640, 480, extra(640, 480));
    table(I).get((o.data[0].DeviceID_ as T).data[0])!.running = true; return [o];
  });
  def('webcamlist', (_a, _n, I) => { const real = names(I), cam = I.host.camera?.info(); return [cellOf(real ?? [cam ? cam.name : 'Simulated Camera'])]; });
  /** Interleaved row-major RGB (camera) -> uint8 H x W x 3 array. */
  const fromRgb = (f: { w: number; h: number; rgb: Uint8Array }): T => {
    const out = mk('uint8', [f.h, f.w, 3]), n = f.w * f.h;
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const p = y + f.h * x, q = (y * f.w + x) * 3;
      out.data[p] = f.rgb[q]; out.data[p + n] = f.rgb[q + 1]; out.data[p + 2 * n] = f.rgb[q + 2];
    }
    return out;
  };
  const frame = (I: any, v: V | undefined, fn: string): T => {
    const d0 = devOf(I, v, fn);
    if (d0.real) {
      if (I.host.camera?.off?.()) err(`Error using ${fn}: The camera was turned off. Call webcam again to turn it back on.`);
      const f = I.host.camera?.take(); return f ? fromRgb(f) : err(`Error using ${fn}: No frame is available from the camera.`);
    }
    notice(I);
    const d = d0, img = sceneFrame(d.w, d.h, (I.clock() - I.runStartMs) / 1000);
    if (d.previewFig) {
      const prev = I.figs.curId; B.figure([num(d.previewFig)], 0, I); B.imshow([img], 0, I); if (prev && prev !== d.previewFig) B.figure([num(prev)], 0, I);
    }
    return img;
  };
  def('getsnapshot', (a, _n, I) => [frame(I, a[0], 'getsnapshot')]);
  def('snapshot', (a, _n, I) => [frame(I, a[0], 'snapshot')]);
  def('preview', (a, _n, I) => {
    const d = devOf(I, a[0], 'preview');
    if (d.real) { I.host.camera?.preview(true); return []; }
    notice(I);
    if (!d.previewFig) { B.figure([], 0, I); d.previewFig = I.figs.curId; }
    B.imshow([sceneFrame(d.w, d.h, (I.clock() - I.runStartMs) / 1000)], 0, I); return [];
  });
  def('closepreview', (a, _n, I) => {
    const m = table(I);
    for (const d of (a.length ? [devOf(I, a[0], 'closepreview')] : [...m.values()])) if (d.real) I.host.camera?.preview(false);
    for (const d of (a.length ? [devOf(I, a[0], 'closepreview')] : [...m.values()])) if (d.previewFig) { B.close([num(d.previewFig)], 0, I); d.previewFig = 0; }
    return [];
  });
  const setRun = (name: string, on: boolean) => def(name, (a, _n, I) => { devOf(I, a[0], name).running = on; return []; });
  setRun('start', true); setRun('stop', false);
  def('isrunning', (a, _n, I) => [num(+devOf(I, a[0], 'isrunning').running, 'logical')]);
  const prevDelete = B.delete;
  def('delete', (a, n, I) => {
    if (a[0] && isS(a[0]) && a[0].data[0]?.DeviceID_) { const d = devOf(I, a[0], 'delete'); if (d.real) I.host.camera?.release(); if (d.previewFig) B.close([num(d.previewFig)], 0, I); table(I).delete((a[0].data[0].DeviceID_ as T).data[0]); return []; }
    return prevDelete ? prevDelete(a, n, I) : err("Unrecognized function or variable 'delete'.");
  });
  void scalarOf; void isT;
}
