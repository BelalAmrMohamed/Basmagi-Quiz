// =============================================================================
// runtimes/python/src/engine.ts
// Python engine for the shared notebook UI: talks to worker.js. No DOM and no CSS here.
// =============================================================================
import { python } from '@codemirror/lang-python';
import type { Engine, RunRequest, RunSink } from '../../shared/engine';
import { createT, type Lang } from '../../shared/i18n';
import { fileToImage } from '../../shared/images';
import { pythonCompletions } from './completions';
import { attachPythonDialog } from '../../shared/python-dialog';
import { installedPacks, PY_PACKS } from '../../../public/src/shared/python-packs.js';

export const PY_AR: Record<string, string> = {
  'Python is not downloaded yet. Click “🐍 Python” in the toolbar to download it.': 'لم يتم تنزيل Python بعد. اضغط «🐍 Python» في شريط الأدوات لتنزيله.',
  '"{name}" needs the pack “{pack}”. Click “🐍 Python” in the toolbar to download it.': '«{name}» يحتاج إلى حزمة «{pack}». اضغط «🐍 Python» في شريط الأدوات لتنزيلها.',
  'Loading Python…': 'جارٍ تشغيل Python…',
  'Running…': 'جارٍ التشغيل…',
  'Done': 'تم',
  'Error': 'خطأ',
  'Input for input(), one value per line': 'مدخلات input()، قيمة في كل سطر',
  'Execution stopped. Python was restarted, so run the earlier cells again.': 'تم إيقاف التشغيل وأُعيد تشغيل Python، لذا شغّل الخلايا السابقة من جديد.',
  'The run took longer than 2 minutes.': 'استغرق التشغيل أكثر من دقيقتين.',
  'Python could not start. This device may not have enough memory.': 'تعذر تشغيل Python. قد لا تكون ذاكرة هذا الجهاز كافية.',
};

const TIMEOUT_MS = 120_000;
const IMAGE = /\.(png|jpe?g|webp|gif|bmp)$/i;

export function createPythonEngine(o: { lang?: Lang; baseUrl?: string; createWorker?: (url: string) => Worker }): Engine {
  const tr = createT(o.lang === 'ar' ? 'ar' : 'en', PY_AR);
  const files = new Map<string, any>();
  let codeSources: () => string[] = () => [];
  let worker: Worker | null = null;
  let runId = 0, figure = 0;

  const kill = () => { worker?.terminate(); worker = null; };
  const getWorker = () => {
    if (worker) return worker;
    const url = new URL('worker.js', new URL(o.baseUrl || './', location.href).href.replace(/\/?$/, '/')).href;
    return (worker = o.createWorker ? o.createWorker(url) : new Worker(url));
  };

  async function addBytes(name: string, raw: Uint8Array, file?: File) {
    const f = file ?? new File([raw as BlobPart], name);
    const image = IMAGE.test(name) ? await fileToImage(f).catch(() => null) : null;
    files.set(name, image ? { ...image, raw } : { filename: name, fileSize: raw.length, data: raw, text: new TextDecoder().decode(raw), isText: true, raw });
  }

  async function run(req: RunRequest, sink: RunSink) {
    if (req.target === 'all') return;
    const idx = req.target;
    const cell = req.cells[idx];
    if (!cell?.src.trim()) return;
    const packs: string[] = await installedPacks();
    if (!packs.includes('basic')) {
      sink.out({ k: 'err', s: tr('Python is not downloaded yet. Click “🐍 Python” in the toolbar to download it.') + '\n' }, idx);
      sink.status(tr('Error'), 'error');
      return;
    }
    let stdin = cell.stdin ?? '';
    if (!cell.stdinLocked && /\binput\s*\(/.test(cell.src)) {
      const answer = await sink.input({ label: tr('Input for input(), one value per line'), value: stdin }, idx);
      if (answer === null) return;
      stdin = answer;
    }
    if (req.signal.aborted) return;
    const id = ++runId;
    sink.status(tr(worker ? 'Running…' : 'Loading Python…'), 'run');
    const started = performance.now();

    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => { clearTimeout(timer); req.signal.removeEventListener('abort', stop); resolve(); };
      const fail = (message: string) => {
        kill();
        sink.out({ k: 'err', s: message + '\n' }, idx);
        sink.status(tr('Error'), 'error');
        finish();
      };
      const stop = () => fail(tr('Execution stopped. Python was restarted, so run the earlier cells again.'));
      req.signal.addEventListener('abort', stop);
      try {
        const w = getWorker();
        w.onerror = () => fail(tr('Python could not start. This device may not have enough memory.'));
        w.onmessage = async ({ data }) => {
          if (data.id !== id) return;
          if (data.t === 'status') {
            sink.status(tr('Running…'), 'run');
            // The limit covers the run itself, not the first load.
            clearTimeout(timer);
            timer = setTimeout(() => fail(tr('The run took longer than 2 minutes.')), TIMEOUT_MS);
          } else if (data.t === 'out') {
            const out = data.o;
            const missing = out.k === 'err' && /MISSING_PACK:([\w.]+):(\w+)/.exec(out.s);
            if (out.k === 'img') sink.out({ k: 'img', fig: ++figure, w: out.w, h: out.h, rgb: out.rgb, tool: false }, idx);
            else if (missing) sink.out({ k: 'err', s: tr('"{name}" needs the pack “{pack}”. Click “🐍 Python” in the toolbar to download it.', { name: missing[1], pack: (PY_PACKS as any)[missing[2]].label }) + '\n' }, idx);
            else sink.out(out, idx);
          } else if (data.t === 'done') {
            clearTimeout(timer);
            for (const f of data.files) await addBytes(f.name, f.bytes);
            if (data.files.length) sink.files?.();
            sink.status(data.ok ? `${tr('Done')} · ${Math.round(performance.now() - started)}ms` : tr('Error'), data.ok ? 'result' : 'error');
            finish();
          }
        };
        w.postMessage({ id, code: cell.src, stdin, packs, files: [...files].filter(([, f]) => f.raw).map(([name, f]) => ({ name, bytes: f.raw })) });
      } catch {
        fail(tr('Python could not start. This device may not have enough memory.'));
      }
    });
  }

  return {
    id: 'python', label: 'Python', kernelDisplay: 'Python 3', language: 'python', mimetype: 'text/x-python',
    importAccept: '.py,.ipynb,.notebook.zip',
    editor: { extensions: () => [python()], completions: pythonCompletions(() => codeSources()) },
    help: {
      intro: 'Shift+Enter runs the selected code cell and advances. Ctrl+Enter runs it in place. Variables stay between cells.',
      items: [['Plots and images', 'plt.show(), PIL’s img.show() and cv2.imshow() show the picture under the cell.', 'تعرض plt.show() و img.show() و cv2.imshow() الصورة أسفل الخلية.']],
    },
    caps: { workspace: false, files: true, images: false, stdin: true, history: false },
    files,
    async addFile(f: File) { await addBytes(f.name, new Uint8Array(await f.arrayBuffer()), f); },
    removeFile(name) { files.delete(name); kill(); },
    renameFile(from, to) { const v = files.get(from); if (v) { files.delete(from); files.set(to, v); kill(); } },
    toolbarExtra: (ctx: any) => attachPythonDialog(ctx, kill),
    exportExt: '.py', kernel: 'python3',
    run,
    attach(host: { codeSources: () => string[] }) { codeSources = host.codeSources; },
    reset: kill,
    dispose: kill,
  } as Engine;
}
