// =============================================================================
// runtimes/python/src/worker.ts
// Runs Python (Pyodide) off the main thread. Only files the learner already downloaded are read
// (PY_CACHE); any other fetch is refused. vercel.json also gives this file a strict CSP, so user
// code cannot call the site's APIs.
// =============================================================================
import { PY_BASE, PY_CACHE, PY_PACKS } from '../../../public/src/shared/python-packs.js';

export type WorkFile = { name: string; bytes: Uint8Array };
export type RunMessage = { id: number; code: string; stdin: string; files: WorkFile[]; packs: string[] };

const scope = self as any;
const MAX_FILE = 10 * 1024 * 1024;

// eval_code_async keeps one namespace across cells, like Jupyter.
const PRELUDE = `
import os, sys, warnings
from pyodide.code import eval_code_async
from pyodide.ffi import to_js
os.environ['MPLBACKEND'] = 'Agg'
os.makedirs('/work', exist_ok=True)
os.chdir('/work')
warnings.filterwarnings('ignore', message='.*non-interactive.*')
_bm_ns = {'__name__': '__main__'}
_bm_done = set()

def _bm_array(a, bgr=False):
    import numpy as np
    a = np.asarray(a)
    if a.dtype == bool: a = a.astype(np.uint8) * 255
    elif a.dtype != np.uint8:
        a = a.astype(float)
        if a.size and a.max() <= 1.0: a = a * 255
        a = np.clip(a, 0, 255).astype(np.uint8)
    if a.ndim == 2: a = np.stack([a] * 3, axis=-1)
    elif a.shape[2] == 4:
        alpha = a[..., 3:4].astype(float) / 255
        rgb = a[..., :3][..., ::-1] if bgr else a[..., :3]
        a = (rgb * alpha + 255 * (1 - alpha)).astype(np.uint8)
        bgr = False
    a = a[..., :3]
    if bgr: a = a[..., ::-1]
    sys.stdout.flush()
    _bm_img(a.shape[1], a.shape[0], to_js(np.ascontiguousarray(a).tobytes()))

def _bm_figures(*args, **kwargs):
    plt = sys.modules.get('matplotlib.pyplot')
    if not plt: return
    for n in plt.get_fignums():
        canvas = plt.figure(n).canvas
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', DeprecationWarning)
            canvas.draw()
        _bm_array(canvas.buffer_rgba())
    plt.close('all')

def _bm_patch(names):
    if 'matplotlib' in names:
        import matplotlib.pyplot as plt
        plt.show = _bm_figures
    if 'PIL' in names:
        from PIL import Image
        Image.Image.show = lambda self, *a, **k: _bm_array(self.convert('RGBA'))
    if 'cv2' in names:
        import cv2
        cv2.imshow = lambda title, img: _bm_array(img, bgr=True)
        cv2.waitKey = lambda *a: -1
        cv2.destroyAllWindows = lambda: None

async def _bm_run(code):
    try:
        value = await eval_code_async(code, _bm_ns, filename='<cell>')
        if value is not None: print(repr(value))
    finally:
        _bm_figures()
        sys.stdout.flush()
        sys.stderr.flush()
`;

let py: any = null;
let lock: Record<string, { imports: string[]; file_name: string }> = {};
let current = 0;
let buffer = '', kind: 'text' | 'warn' = 'text', lastFlush = 0;
const post = (m: any) => scope.postMessage({ ...m, id: current });

function flush() {
  if (buffer) post({ t: 'out', o: { k: kind, s: buffer } });
  buffer = '';
  lastFlush = Date.now();
}
function writer(k: 'text' | 'warn') {
  const decoder = new TextDecoder();
  return (bytes: Uint8Array) => {
    if (k !== kind) { flush(); kind = k; }
    buffer += decoder.decode(bytes, { stream: true });
    if (buffer.length > 4000 || Date.now() - lastFlush > 200) flush();
    return bytes.length;
  };
}

async function boot() {
  if (py) return;
  const store = scope.caches;
  const cache = () => store.open(PY_CACHE);
  const guardedFetch = async (input: any) => {
    const url = String(input?.url ?? input);
    const hit = url.startsWith(PY_BASE) ? await (await cache()).match(url) : undefined;
    if (!hit) throw new TypeError(`Blocked: ${url} is not part of the downloaded Python packs.`);
    return hit;
  };
  // User code must not reach the site's storage, or the real fetch on the prototypes, through `import js`.
  for (let o = scope; o; o = Object.getPrototypeOf(o)) {
    if (o === scope || Object.getOwnPropertyDescriptor(o, 'fetch')?.configurable) Object.defineProperty(o, 'fetch', { value: guardedFetch, configurable: false });
  }
  for (const name of ['indexedDB', 'caches', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'BroadcastChannel']) {
    for (let o = scope; o; o = Object.getPrototypeOf(o)) {
      if (Object.getOwnPropertyDescriptor(o, name)?.configurable) Object.defineProperty(o, name, { value: undefined, configurable: false });
    }
  }
  lock = (await (await scope.fetch(PY_BASE + 'pyodide-lock.json')).json()).packages;
  const url = PY_BASE + 'pyodide.mjs';
  const { loadPyodide } = await import(url);
  const instance = await loadPyodide({ indexURL: PY_BASE });
  instance.globals.set('_bm_img', (w: number, h: number, rgb: Uint8Array) => { flush(); post({ t: 'out', o: { k: 'img', w, h, rgb } }); });
  await instance.runPythonAsync(PRELUDE);
  instance.setStdout({ write: writer('text') });
  instance.setStderr({ write: writer('warn') });
  py = instance;
}

/** Loads the packages this code imports, refusing those whose pack is not downloaded. */
async function loadImports(code: string, packs: string[]) {
  const found = py.pyimport('pyodide.code').find_imports(code);
  const imports: string[] = found.toJs();
  found.destroy();
  const need: string[] = [];
  for (const name of imports) {
    const entry = Object.entries(lock).find(([, p]) => p.imports.includes(name));
    if (!entry) continue;
    const [pkg, info] = entry;
    const pack = Object.keys(PY_PACKS).find((id) => (PY_PACKS as any)[id].files.some((f: [string, number]) => f[0] === info.file_name));
    if (!pack || !packs.includes(pack)) {
      throw new Error(pack ? `MISSING_PACK:${name}:${pack}` : `The package "${name}" is not included in the Python packs.`);
    }
    need.push(pkg);
  }
  // img.show() converts through NumPy, even when the code itself never imports it.
  if (imports.includes('PIL') && !need.includes('numpy')) need.push('numpy');
  if (!need.length) return;
  await py.loadPackage(need, { messageCallback: () => {} });
  const patch = py.globals.get('_bm_patch');
  const list = py.toPy(imports.filter((n) => ['matplotlib', 'PIL', 'cv2'].includes(n)));
  patch(list);
  list.destroy();
  patch.destroy();
}

function changedFiles(before: WorkFile[]): WorkFile[] {
  const old = new Map(before.map((f) => [f.name, f.bytes]));
  const out: WorkFile[] = [];
  for (const name of py.FS.readdir('/work') as string[]) {
    if (name === '.' || name === '..') continue;
    const stat = py.FS.stat('/work/' + name);
    if (!py.FS.isFile(stat.mode) || stat.size > MAX_FILE) continue;
    const bytes: Uint8Array = py.FS.readFile('/work/' + name);
    const prev = old.get(name);
    if (!prev || prev.length !== bytes.length || prev.some((b, i) => b !== bytes[i])) out.push({ name, bytes });
  }
  return out;
}

export async function run(m: RunMessage) {
  current = m.id;
  let ok = true, files: WorkFile[] = [];
  try {
    await boot();
    for (const f of m.files) py.FS.writeFile('/work/' + f.name, f.bytes);
    const lines = m.stdin ? m.stdin.replace(/\n$/, '').split('\n') : [];
    py.setStdin({ stdin: () => lines.shift() });
    await loadImports(m.code, m.packs);
    post({ t: 'status' });
    const fn = py.globals.get('_bm_run');
    try { await fn(m.code); } finally { fn.destroy(); }
    files = changedFiles(m.files);
  } catch (e: any) {
    ok = false;
    flush();
    // Show the traceback from the learner's cell, not Pyodide's own frames.
    const text = String(e?.message || e);
    const at = text.indexOf('File "<cell>"');
    post({ t: 'out', o: { k: 'err', s: (at > 0 ? 'Traceback (most recent call last):\n  ' + text.slice(at) : text) + '\n' } });
  }
  flush();
  post({ t: 'done', ok, files });
}

scope.onmessage = (e: MessageEvent<RunMessage>) => { void run(e.data); };
