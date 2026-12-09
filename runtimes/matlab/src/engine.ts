// =============================================================================
// runtimes/matlab/src/engine.ts
// MATLAB engine for the shared notebook UI. Wraps the interpreter Web Worker:
//   * time limit per run (60 s default; 60/120/300 s selectable, kept in localStorage), Stop aborts;
//     both reset the workspace and end with the same message
//   * workspace variables, current-folder image files (uploads, imwrite output, lesson assets)
//   * figures reported as `img` (one plain image, imtool) or `plot` outputs
// Caps: everything except stdin. No DOM and no CSS here; the shell draws everything.
// =============================================================================
import type { Engine, ImageFile, VarInfo, RunRequest, RunSink } from '../../shared/engine';
import { createT, type Lang } from '../../shared/i18n';
import { fileToImage } from '../../shared/images';
import { createCamera, listCameras, type CameraService, type CameraList } from '../../shared/camera';
import { createVideoSource, createFramePlayer, createRecorder, probeVideo, isVideoFile, type VideoSource, type FramePlayer, type Recorder } from '../../shared/video-file';
import { store } from '../../shared/dom';
import { progressPercent } from '../interp/src/progress';
import { formatRunStatus } from './run-status';
import { matlabLanguage } from './language';
import { matlabLint, type LintMessages } from './lint';
import { matlabCompletions } from './completions';
import { matlabIndent, matlabFold } from './indent';
import { MATLAB_HELP } from './help';

export const TIME_LIMIT_OPTIONS_MS = [60_000, 120_000, 300_000] as const;
export const TIME_LIMIT_MS = TIME_LIMIT_OPTIONS_MS[0];
export const TIME_LIMIT_KEY = 'mlweb.timeLimitMs';
const DEFAULT_FILES = ['test.png', 'testgray.png'];

const IMAGE_ALIASES: Record<string, string> = {
  'peppers.png': 'pepper.png',
  'test5.png': 'pepper.png',
};

export interface MatlabEngineOptions {
  baseUrl?: string;
  lang?: Lang;
  /** Published cell sources: image names they mention are pre-loaded. */
  publishedSources?: string[];
  /** Test hook: build the worker. Default loads `<baseUrl>worker.js`. */
  createWorker?: (workerUrl: string) => Worker;
  /** Test hook: build the camera service. Default is the browser webcam (getUserMedia). */
  createCamera?: () => CameraService;
  /** Replaces the video decoder / frame player / recorder (tests). */
  createVideoSource?: () => VideoSource;
  createFramePlayer?: typeof createFramePlayer;
  createRecorder?: typeof createRecorder;
  /** Replaces the browser's camera list (tests). */
  listCameras?: () => Promise<CameraList>;
}

type Run = { sink: RunSink; id: number; fig: number; timer: number; settle: () => void };

const LINT_EN: LintMessages = {
  unmatched: (c) => `Unmatched '${c}'`, unclosed: (c) => `Unclosed '${c}'`,
  mismatch: (o, c) => `'${c}' does not match '${o}'`, string: 'Unterminated string',
};
const LINT_AR: LintMessages = {
  unmatched: (c) => `القوس '${c}' بلا مقابل`, unclosed: (c) => `القوس '${c}' غير مغلق`,
  mismatch: (o, c) => `'${c}' لا يطابق '${o}'`, string: 'نص غير منتهٍ',
};

export function createMatlabEngine(opts: MatlabEngineOptions = {}): Engine {
  const t = createT(opts.lang === 'ar' ? 'ar' : 'en');
  const baseUrl = new URL(opts.baseUrl || './', location.href).href.replace(/\/?$/, '/');
  const files = new Map<string, ImageFile>();
  const manifest = new Map<string, string>();     // lower-case name -> real asset name
  const loading = new Map<string, Promise<void>>();
  let vars: VarInfo[] = [];
  let worker: Worker | null = null;
  let cur: Run | null = null;
  let camera: CameraService | null = null, previewSink: RunSink | null = null;
  /** The learner closed the preview while a program was running: turn the camera off when that run ends. */
  let releaseWhenIdle = false;
  let disposed = false, epoch = 0;
  let codeSources: () => string[] = () => opts.publishedSources ?? [];
  let notifyHost: ((message: string) => void) | undefined;
  const stoppedMsg = t('Execution stopped. The workspace was reset; use Run all to rebuild it.\n');
  const timeLimit = {
    options: TIME_LIMIT_OPTIONS_MS as readonly number[],
    get(): number { const n = Number(store.get(TIME_LIMIT_KEY)); return (TIME_LIMIT_OPTIONS_MS as readonly number[]).includes(n) ? n : TIME_LIMIT_MS; },
    set(ms: number) { if ((TIME_LIMIT_OPTIONS_MS as readonly number[]).includes(ms)) store.set(TIME_LIMIT_KEY, String(ms)); },
  };

  // ---------------- worker ----------------
  const buildWorker = (url: string): Worker => {
    if (opts.createWorker) return opts.createWorker(url);
    try { return new Worker(url); }
    catch {
      // Cross-origin script URL: fetch it and start the worker from a blob.
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, false); xhr.send();
      return new Worker(URL.createObjectURL(new Blob([xhr.responseText], { type: 'text/javascript' })));
    }
  };
  function startWorker() {
    try { worker?.terminate(); } catch { /* already gone */ }
    worker = buildWorker(baseUrl + 'worker.js');
    worker.onmessage = onMessage;
    worker.onerror = (ev) => { cur?.sink.out({ k: 'err', s: t('Worker error: ') + ev.message + '\n' }); finish(); };
    for (const [name, img] of files) worker.postMessage({ t: 'putFile', name, img });
  }

  /** Turn the camera off and close its preview window (reset, Stop, time limit, `clear cam`, dispose). */
  function releaseCamera(final = false) { dropCamera(final); releaseVideo(); }
  function dropCamera(final = false) {
    try { previewSink?.video?.(null); } catch { /* window host gone */ }
    previewSink = null; releaseWhenIdle = false;
    const c = camera;
    camera = null;
    try { if (final && c?.dispose) c.dispose(); else c?.close(); } catch { /* already closed */ }
  }
  /** The camera goes off while the program and its `webcam` objects stay: the worker is told, so the next `snapshot` says so instead of reusing an old frame. */
  function turnCameraOff() {
    if (!camera) return;
    dropCamera();
    worker?.postMessage({ t: 'camoff' });
  }
  /** The learner closed the preview window, or pressed Turn camera off in it. */
  function onPreviewClosed(by: 'user' | 'off') {
    if (disposed) return;
    previewSink = null;
    if (by === 'user' && cur) abortRun(t('Execution stopped: the camera preview was closed.\n')); // closing the preview window ends the running cell, like Stop
    else if (by === 'off' || !cur) turnCameraOff();
    else releaseWhenIdle = true;
  }
  /** A run ended and no preview window is open: nothing needs the camera, so give it back. The program's `videoinput` / `webcam` objects stay and reopen it on their next use. */
  function idleCamera() {
    if (!camera) return;
    dropCamera();
    worker?.postMessage({ t: 'camidle' });
  }
  /** Camera requests of the worker: open, next frame, preview window on/off, close. */
  function onCamera(m: any) {
    const w = worker;
    if (!w) return;
    if (m.op === 'open') {
      if (!camera) { camera = (opts.createCamera ?? createCamera)(); camera.onEnded = () => { if (!disposed) turnCameraOff(); }; }
      camera.open(m.w, m.h, m.device).then(
        (info) => {
          if (worker === w) w.postMessage({ t: 'camopen', ok: true, ...info });
          // another size or camera is a new stream: an open preview window has to follow it
          const stream = camera?.stream();
          if (previewSink && stream) previewSink.video?.({ stream, title: `Video Preview - ${info.name}`, w: info.w, h: info.h, onClosed: onPreviewClosed });
        },
        (e) => { camera?.close(); camera = null; if (worker === w) w.postMessage({ t: 'camopen', ok: false, err: String(e?.message ?? e) }); });
    } else if (m.op === 'list') {
      (opts.listCameras ?? listCameras)().then(
        (l) => { if (worker === w) w.postMessage({ t: 'camlist', names: l.names }); },
        () => { if (worker === w) w.postMessage({ t: 'camlist', names: [] }); });
    } else if (m.op === 'frame') {
      const c = camera;
      if (!c) { w.postMessage({ t: 'camframe', rgb: null }); return; }
      c.grab().then(
        (f) => { if (worker === w) w.postMessage({ t: 'camframe', w: f.w, h: f.h, rgb: f.rgb }, [f.rgb.buffer]); },
        () => { if (worker === w) w.postMessage({ t: 'camframe', rgb: null }); });
    } else if (m.op === 'preview') {
      const sink = cur?.sink ?? previewSink, info = camera?.info(), stream = camera?.stream();
      if (!m.on) { sink?.video?.(null); previewSink = null; }
      else if (sink && info && stream) {
        previewSink = sink; releaseWhenIdle = false;
        sink.video?.({ stream, title: `Video Preview - ${info.name}`, w: info.w, h: info.h, onClosed: onPreviewClosed });
      }
    } else if (m.op === 'close') releaseCamera();
  }

  function finish() {
    const run = cur;
    if (!run) return;
    clearTimeout(run.timer);
    cur = null;
    if (releaseWhenIdle && !previewSink) turnCameraOff();
    else if (!previewSink) idleCamera();
    run.settle();
  }
  /** Time limit or Stop: report, throw the worker away (it may be in an endless loop), reset the workspace. */
  function abortRun(message: string) {
    if (!cur) return;
    const sink = cur.sink;
    sink.out({ k: 'err', s: message });
    releaseCamera();
    startWorker();
    vars = [];
    sink.vars?.([]);
    finish();
  }

  function onMessage(e: MessageEvent) {
    const m = e.data, run = cur;
    switch (m.t) {
      case 'print': run?.sink.out({ k: 'text', s: m.s }); break;
      case 'warn': run?.sink.out({ k: 'warn', s: m.s }); break;
      case 'clc': run?.sink.clear(); break;
      case 'beep': try { const AC = (globalThis as any).AudioContext || (globalThis as any).webkitAudioContext; if (AC) { const ctx = new AC(), o = ctx.createOscillator(); o.frequency.value = 880; o.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.15); o.onended = () => ctx.close?.(); } } catch { /* audio unavailable */ } break;
      case 'fig': if (run) run.fig++; break;
      case 'cam': onCamera(m); break;
      case 'closefig': run?.sink.closeFigure?.(m.id); break;
      case 'img':
        if (run) {
          // The interpreter numbers figures itself (m.fig); the run counter is only for hosts that do not.
          if (m.fig === undefined && run.fig === 0) run.fig = 1;
          const fig: number = m.fig ?? run.fig;
          run.sink.out({ k: 'img', fig: m.tool ? -fig : fig, w: m.w, h: m.h, rgb: m.rgb, tool: !!m.tool, name: m.name });
        }
        break;
      case 'figure': run?.sink.out({ k: 'plot', fig: m.id, spec: m.spec }); break;
      case 'progress':
        if (run) {
          const percent = progressPercent(Array.isArray(m.loops) ? m.loops : []);
          run.sink.status(formatRunStatus(t, { line: m.line, percent, elapsedMs: m.elapsedMs }), 'run');
          run.sink.progress?.({ percent, elapsedMs: m.elapsedMs });
        }
        break;
      case 'wrote': files.set(m.name, m.img); run?.sink.files?.(); break;
      case 'vid': onVideo(m); break;
      case 'vars': vars = m.vars; run?.sink.vars?.(vars); break;
      case 'done':
        if (run && run.id === m.id) {
          if (m.error) run.sink.out({ k: 'err', s: m.error + '\n' });
          vars = m.vars;
          run.sink.vars?.(vars);
          finish();
        }
        break;
    }
  }

  // ---------------- video files, player and writer (worker asks, this thread decodes / shows / records) ----------------
  const sources = new Map<number, VideoSource>();
  const recorders = new Map<number, { rec: Recorder; name: string; first: { w: number; h: number; rgb: Uint8Array } | null; frames: number; fps: number }>();
  let player: FramePlayer | null = null, playerShown = false, vidId = 0;
  function releaseVideo() {
    for (const s of sources.values()) { try { s.close(); } catch { /* closed */ } }
    sources.clear(); recorders.clear();
    if (player) { try { if (playerShown) cur?.sink.video?.(null); } catch { /* window host gone */ } player.close(); player = null; playerShown = false; }
  }
  function findVideo(name: string): ImageFile | undefined {
    const direct = files.get(name);
    if (direct) return direct.video ? direct : undefined;
    const q = name.toLowerCase();
    for (const [k, v] of files) if (k.toLowerCase() === q && v.video) return v;
    return undefined;
  }
  /** Reply to a worker request. */
  const reply = (w: Worker | null, req: number, body: Record<string, unknown>) => { if (w && worker === w) w.postMessage({ t: 'vidres', req, ...body }); };
  function onVideo(m: any) {
    const w = worker, req: number = m.req;
    const fail = (e: unknown) => reply(w, req, { ok: false, err: e instanceof Error ? e.message : String(e) });
    try {
      switch (m.op) {
        case 'open': {
          const entry = findVideo(m.name);
          if (!entry?.video) { fail(new Error(`the file '${m.name}' was not found in the current folder (upload a video in the Files panel)`)); return; }
          const src = (opts.createVideoSource ?? createVideoSource)();
          src.open(entry.video.blob).then((meta) => { const id = ++vidId; sources.set(id, src); reply(w, req, { ok: true, id, ...meta }); }, fail);
          return;
        }
        case 'frame': {
          const src = sources.get(m.id);
          if (!src) { reply(w, req, { ok: true, eof: true }); return; }
          src.frame(m.index).then((f) => reply(w, req, f ? { ok: true, w: f.w, h: f.h, rgb: f.rgb } : { ok: true, eof: true }), fail);
          return;
        }
        case 'close': sources.get(m.id)?.close(); sources.delete(m.id); return;
        case 'show': {
          const sink = cur?.sink;
          if (!player) player = (opts.createFramePlayer ?? createFramePlayer)(m.w, m.h);
          player.draw({ w: m.w, h: m.h, rgb: m.rgb });
          if (!playerShown && sink?.video) {
            playerShown = true;
            sink.video({ stream: player.stream, title: 'Video Player', w: m.w, h: m.h, onClosed: () => { playerShown = false; } });
          }
          reply(w, req, { ok: true });
          return;
        }
        case 'closeplayer':
          if (player) { try { if (playerShown) cur?.sink.video?.(null); } catch { /* gone */ } player.close(); player = null; playerShown = false; }
          return;
        case 'recopen': {
          const rec = (opts.createRecorder ?? createRecorder)(m.w, m.h, m.fps);
          const id = ++vidId;
          recorders.set(id, { rec, name: m.name, first: null, frames: 0, fps: m.fps });
          reply(w, req, { ok: true, id });
          return;
        }
        case 'recwrite': {
          const r = recorders.get(m.id);
          if (!r) { fail(new Error('the writer is closed')); return; }
          const f = { w: m.w, h: m.h, rgb: m.rgb };
          r.first ??= f; r.frames++;
          r.rec.write(f).then(() => reply(w, req, { ok: true }), fail);
          return;
        }
        case 'recclose': {
          const r = recorders.get(m.id);
          if (!r) { reply(w, req, { ok: true, name: m.name ?? '' }); return; }
          recorders.delete(m.id);
          r.rec.finish().then(({ blob, ext, frames }) => {
            const name = /\.[^.]+$/.test(r.name) ? r.name.replace(/\.[^.]+$/, '.' + ext) : r.name + '.' + ext;
            const first = r.first ?? { w: 1, h: 1, rgb: new Uint8Array(3) };
            const img: ImageFile = { width: first.w, height: first.h, channels: 3, data: first.rgb, bitDepth: 24, format: ext, fileSize: blob.size, colorType: 'video', filename: '/vfs/' + name, fileModDate: new Date().toUTCString(),
              video: { blob, duration: frames / r.fps, fps: r.fps, frames } };
            files.set(name, img);
            worker?.postMessage({ t: 'putFile', name, img });
            cur?.sink.files?.();
            reply(w, req, { ok: true, name });
          }, fail);
          return;
        }
      }
    } catch (e) { fail(e); }
  }

  // ---------------- assets (images referenced by code) ----------------
  const manifestReady: Promise<void> = (typeof fetch === 'function'
    ? fetch(baseUrl + 'assets/manifest.json').then((r) => (r.ok ? r.json() : [])).then((list) => {
        if (!disposed && Array.isArray(list)) for (const n of list) if (typeof n === 'string') manifest.set(n.toLowerCase(), n);
      }).catch(() => {})
    : Promise.resolve());

  const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
  function mentionedAssets(src: string): string[] {
    const found = new Set<string>();
    for (const m of src.matchAll(/['"]([^'"\n]{1,200})['"]/g)) {
      const lower = baseName(m[1]).toLowerCase();
      const real = manifest.get(lower) ?? manifest.get(IMAGE_ALIASES[lower] ?? '');
      if (real) found.add(real);
    }
    return [...found];
  }
  function loadAsset(name: string): Promise<void> {
    if (files.has(name)) return Promise.resolve();
    const pending = loading.get(name);
    if (pending) return pending;
    const mine = epoch;
    const job = fetch(baseUrl + 'assets/' + encodeURIComponent(name) + '.json')
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((j) => {
        if (mine !== epoch || disposed) return;
        const bin = atob(j.b64), data = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
        const { b64, ...rest } = j; void b64;
        const img = { ...rest, data } as ImageFile;
        files.set(name, img);
        worker?.postMessage({ t: 'putFile', name, img });
      })
      .catch((e) => { console.warn('MLWeb: could not load asset', name, e); })
      .finally(() => { loading.delete(name); });
    loading.set(name, job);
    return job;
  }
  async function loadFor(sources: string[]) {
    await manifestReady;
    if (disposed) return;
    await Promise.all(sources.flatMap(mentionedAssets).map(loadAsset));
  }

  startWorker();

  // ---------------- Engine ----------------
  const engine: Engine = {
    id: 'matlab',
    label: 'MATLAB',
    kernelDisplay: 'MLWeb (MATLAB subset)',
    kernel: 'mlweb',
    exportExt: '.m',
    caps: { workspace: true, files: true, images: true, stdin: false, history: true },
    editor: {
      extensions: () => [matlabLanguage, matlabIndent(), matlabFold()],
      lint: matlabLint(opts.lang === 'ar' ? LINT_AR : LINT_EN),
      completions: matlabCompletions({ workspace: () => vars, codeSources: () => codeSources(), fileNames: () => [...files.keys()] }),
    },
    help: MATLAB_HELP,
    timeLimit,
    slowRunTip: t('Per-pixel loops are slow in the browser. Vectorized code such as `b = a + 50;` runs the same operation in one step.'),
    files,

    run({ cells, target, signal }: RunRequest, sink: RunSink) {
      const cell = typeof target === 'number' ? cells[target] : undefined;
      if (!cell || cell.type !== 'code') return Promise.resolve();
      if (cur) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const run: Run = {
          sink, id: cell.id, fig: 0, settle: resolve,
          timer: window.setTimeout(() => abortRun(stoppedMsg), timeLimit.get()),
        };
        cur = run;
        signal.addEventListener('abort', () => { if (cur === run) abortRun(stoppedMsg); }, { once: true });
        // Images named in the code must be in the worker before it runs.
        loadFor([cell.src]).then(() => { if (cur === run) worker!.postMessage({ t: 'run', id: cell.id, src: cell.src }); });
      });
    },

    reset() { if (!cur) { releaseCamera(); worker?.postMessage({ t: 'reset' }); vars = []; } },

    async addFile(f: File) {
      if (isVideoFile(f)) { // a video: its first frame stands for it in the list, VideoReader decodes the rest
        let probed;
        try { probed = await probeVideo(f, opts.createVideoSource ?? createVideoSource); } catch (e) { throw new Error(`${f.name}: ${e instanceof Error ? e.message : e}`); }
        const ext = (f.name.split('.').pop() || 'mp4').toLowerCase();
        const vimg: ImageFile = { width: probed.first.w, height: probed.first.h, channels: 3, data: probed.first.rgb, bitDepth: 24, format: ext, fileSize: f.size, colorType: 'video',
          filename: '/vfs/' + f.name, fileModDate: new Date(f.lastModified).toUTCString(), video: { blob: f, duration: probed.meta.duration, fps: probed.meta.fps, frames: probed.meta.frames } };
        files.set(f.name, vimg);
        worker?.postMessage({ t: 'putFile', name: f.name, img: vimg });
        return;
      }
      const img = await fileToImage(f, { t, notify: (m) => notifyHost?.(m) });
      files.set(f.name, img);
      worker?.postMessage({ t: 'putFile', name: f.name, img });
    },
    async samples() { await manifestReady; return [...manifest.values()].sort((a, b) => a.localeCompare(b)); },
    async addSample(name: string) { await manifestReady; await loadAsset(name); },
    removeFile(name: string) { files.delete(name); worker?.postMessage({ t: 'delFile', name }); },
    renameFile(from: string, to: string) {
      // Rebuild the map so the file keeps its place in the list; `files` itself must stay the same object.
      const next = [...files].map(([k, v]) => (k === from ? [to, { ...v, filename: '/vfs/' + to }] as const : [k, v] as const));
      files.clear();
      for (const [k, v] of next) files.set(k, v);
      worker?.postMessage({ t: 'delFile', name: from });
      worker?.postMessage({ t: 'putFile', name: to, img: files.get(to) });
    },

    attach(host) { codeSources = host.codeSources; notifyHost = host.notify; },

    async prepare(sources: string[]) {
      await manifestReady;
      if (disposed) return;
      for (const n of DEFAULT_FILES) if (manifest.has(n)) await loadAsset(manifest.get(n)!);
      await loadFor([...(opts.publishedSources ?? []), ...sources]);
    },

    dispose() {
      disposed = true; epoch++;
      releaseCamera(true);
      if (cur) { clearTimeout(cur.timer); const r = cur; cur = null; r.settle(); }
      try { worker?.terminate(); } catch { /* already gone */ }
      worker = null;
    },
  };
  return engine;
}
