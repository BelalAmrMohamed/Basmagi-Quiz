// Video files: VideoReader / readFrame / hasFrame, vision.VideoPlayer / step / release, VideoWriter / open / writeVideo / close.
// The worker cannot decode video, so the host (main thread) does; the calls that have to wait for it are awaited by
// `Interp.runAsync` (see awaitBuiltin) and these builtins only pick up the result.
import { V, T, mk, num, str, toStr, isT, isS, isStr, mkStruct } from './values';
import { Def, err } from './lib-common';
import type { Builtin } from './lib-common';

const idOf = (v: V | undefined, k: string): number => (v && isS(v) && v.data[0]?.[k] ? Number((v.data[0][k] as T).data[0]) : 0);
export const videoIdOf = (v: V | undefined) => idOf(v, 'VideoID_');
export const isPlayer = (v: V | undefined) => idOf(v, 'PlayerID_') > 0;

export interface Writer { filename: string; fps: number; isOpen: boolean; hostId: number; w: number; h: number; frames: number }
const writers = new WeakMap<object, Map<number, Writer>>();
/** State of the VideoWriter struct `v` (frame rate is read from the struct when the writer is opened). */
export function writerOf(I: object, v: V | undefined): Writer | null {
  const id = idOf(v, 'WriterID_');
  const w = id ? writers.get(I)?.get(id) ?? null : null;
  if (w && v && isS(v)) {
    const fr = v.data[0].FrameRate; if (fr && isT(fr) && fr.data.length) w.fps = Math.max(1, Number(fr.data[0]));
    const fn = v.data[0].Filename; if (fn && isStr(fn)) w.filename = toStr(fn);
  }
  return w;
}

/** uint8 / double [0,1] / logical, H x W (grayscale) or H x W x 3 -> interleaved RGB. */
export function toRgbFrame(v: V | undefined, fn: string): { w: number; h: number; rgb: Uint8Array } {
  if (!v || !isT(v) || !['uint8', 'int8', 'uint16', 'double', 'single', 'logical'].includes((v as T).cls) || (v.dims.length === 3 && v.dims[2] !== 3) || v.dims.length > 3) err(`Error using ${fn}: A frame must be an image: H-by-W (grayscale) or H-by-W-by-3 (RGB).`);
  const t = v as T, h = t.dims[0], w = t.dims[1], n = h * w, ch = t.dims.length === 3 ? 3 : 1;
  if (!n) err(`Error using ${fn}: The frame is empty.`);
  const scale = t.cls === 'uint8' || t.cls === 'int8' ? 1 : t.cls === 'uint16' ? 1 / 257 : t.cls === 'logical' ? 255 : 255; // double/single are in [0,1]
  const rgb = new Uint8Array(n * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y + h * x, q = (y * w + x) * 3;
    for (let c = 0; c < 3; c++) {
      const val = Number(t.data[p + (ch === 3 ? c * n : 0)]) * scale;
      rgb[q + c] = val <= 0 || val !== val ? 0 : val >= 255 ? 255 : Math.round(val);
    }
  }
  return { w, h, rgb };
}
const fromRgb = (f: { w: number; h: number; rgb: Uint8Array }): T => {
  const out = mk('uint8', [f.h, f.w, 3]), n = f.w * f.h;
  for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
    const p = y + f.h * x, q = (y * f.w + x) * 3;
    out.data[p] = f.rgb[q]; out.data[p + n] = f.rgb[q + 1]; out.data[p + 2 * n] = f.rgb[q + 2];
  }
  return out;
};

export function registerVideoFiles(B: Record<string, Builtin>, def: Def) {
  const need = (I: any, fn: string) => I.host.video ?? err(`Error using ${fn}: video files are not available here.`);
  const counter = new WeakMap<object, number>();
  const nextId = (I: object) => { const n = (counter.get(I) ?? 0) + 1; counter.set(I, n); return n; };

  def('VideoReader', (a, _n, I: any) => {
    need(I, 'VideoReader');
    const name = a[0] && isStr(a[0]) ? toStr(a[0]) : '';
    if (!name) err('Error using VideoReader: The file name must be a character vector.');
    const o = I.vidOpened; I.vidOpened = null;
    if (!o) err(`Error using VideoReader: Unable to read the file '${name}'. Run it with the notebook's Run button (a video needs the browser).`);
    I.videoObjects = true;
    const s = mkStruct([], [1, 1]), r = s.data[0];
    Object.assign(r, { Name: str(name), Path: str('/vfs'), Duration: num(o.duration), FrameRate: num(o.fps), Width: num(o.w), Height: num(o.h), NumFrames: num(o.frames), VideoFormat: str('RGB24'), VideoID_: num(o.id) });
    s.keys = Object.keys(r); return [s];
  });
  def('readFrame', (a, _n, I: any) => {
    const id = videoIdOf(a[0]); if (!id) err('Error using readFrame: Invalid VideoReader object.');
    const f = need(I, 'readFrame').take(id);
    if (!f) err('Error using readFrame: No more frames available to read.');
    return [fromRgb(f)];
  });
  def('hasFrame', (a, _n, I: any) => {
    const id = videoIdOf(a[0]); if (!id) err('Error using hasFrame: Invalid VideoReader object.');
    return [num(+need(I, 'hasFrame').has(id), 'logical')];
  });

  def('vision.VideoPlayer', (a, _n, I: any) => {
    need(I, 'vision.VideoPlayer');
    I.videoObjects = true;
    let name = 'Video Player';
    for (let i = 0; i + 1 < a.length; i += 2) if (isStr(a[i]) && toStr(a[i]).toLowerCase() === 'name' && isStr(a[i + 1])) name = toStr(a[i + 1]);
    const s = mkStruct([], [1, 1]), r = s.data[0];
    Object.assign(r, { Name: str(name), PlayerID_: num(nextId(I)) });
    s.keys = Object.keys(r); return [s];
  });
  def('step', (a) => isPlayer(a[0]) ? err('Error using step: the video player can only show frames while the program runs in the notebook.') : err("Unrecognized function or variable 'step'."));
  def('release', (a, _n, I: any) => { if (!isPlayer(a[0])) err("Unrecognized function or variable 'release'."); I.host.video?.closePlayer(); return []; });
  def('isOpen', (a) => isPlayer(a[0]) ? [num(1, 'logical')] : err("Unrecognized function or variable 'isOpen'."));

  def('VideoWriter', (a, _n, I: any) => {
    need(I, 'VideoWriter');
    const name = a[0] && isStr(a[0]) ? toStr(a[0]) : '';
    if (!name) err('Error using VideoWriter: The file name must be a character vector.');
    I.videoObjects = true;
    const id = nextId(I);
    let m = writers.get(I); if (!m) writers.set(I, m = new Map());
    m.set(id, { filename: name, fps: 30, isOpen: false, hostId: 0, w: 0, h: 0, frames: 0 });
    const s = mkStruct([], [1, 1]), r = s.data[0];
    Object.assign(r, { Filename: str(name), Profile: str(a[1] && isStr(a[1]) ? toStr(a[1]) : 'Motion JPEG AVI'), FrameRate: num(30), Quality: num(75), WriterID_: num(id) });
    s.keys = Object.keys(r); return [s];
  });
  def('open', (a, _n, I: any) => {
    const w = writerOf(I, a[0]);
    if (!w) err("Unrecognized function or variable 'open'.");
    w.isOpen = true; return [];
  });
  def('writeVideo', () => err('Error using writeVideo: video can only be written while the program runs in the notebook.'));
  void B;
}
