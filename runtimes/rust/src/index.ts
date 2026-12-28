// Entry of public/assets/notebook-runtime-rust/runtime.js. Online only: the cpp-run Edge Function (Wandbox).
import '../../shared/styles/index.css';
import { rust } from '@codemirror/lang-rust';
import { mountShell, type ShellHandle } from '../../shared/shell';
import type { MountOptions } from '../../shared/ctx';
import type { Engine, RunRequest, RunSink } from '../../shared/engine';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../../../public/src/shared/public-config.js';

function createRustEngine(ar: boolean): Engine {
  const files = new Map<string, any>();
  const put = (name: string, text: string) => {
    const data = new TextEncoder().encode(text);
    files.set(name, { filename: '/vfs/' + name, fileSize: data.length, data, text, isText: true });
  };
  put('test.txt', 'Hello from the Current Folder!\n');

  async function go(req: RunRequest, sink: RunSink, all: boolean) {
    const active = req.cells.map((cell, idx) => ({ cell, idx })).filter((a) => a.cell.type === 'code' && a.cell.src.trim());
    const target = all ? 'all' as const : active.findIndex((a) => a.idx === req.target);
    if (!active.length || target === -1) return;
    const selected = target === 'all' ? active : [active[target]];
    const stdins = new Map<number, string>();
    for (const a of selected) {
      if (a.cell.stdinLocked || !/\bstdin\s*\(/.test(a.cell.src)) continue;
      const v = await sink.input({ label: ar ? 'المدخلات (stdin)' : 'Standard input', value: a.cell.stdin ?? '' }, a.idx);
      if (v === null) return;
      stdins.set(a.idx, v);
    }
    sink.status(ar ? 'جارٍ الترجمة…' : 'Compiling…', 'run');
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    const timer = setTimeout(abort, 60_000);
    req.signal.addEventListener('abort', abort);
    try {
      const response = await fetch(`${SUPABASE_URL}/functions/v1/cpp-run`, {
        method: 'POST',
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ language: 'rust', target, files: [...files].map(([name, f]) => ({ name, content: f.text })), cells: active.map((a) => ({ src: a.cell.src, stdin: stdins.get(a.idx) ?? a.cell.stdin ?? '' })) }),
        signal: ctrl.signal,
      });
      const res = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof res.error === 'string' ? res.error : `HTTP ${response.status}`);
      if (res.compile) sink.out({ k: res.ok ? 'warn' : 'err', s: res.compile + '\n' }, selected[0].idx);
      selected.forEach((a, i) => {
        const s = res.sections?.[i];
        if (s?.stdout) sink.out({ k: 'text', s: s.stdout }, a.idx);
        if (s?.stderr) sink.out({ k: 'err', s: s.stderr }, a.idx);
      });
      const failed = !res.ok || !!res.exit;
      sink.status(!res.ok ? (ar ? 'خطأ في الترجمة' : 'Compile error') : `Exit ${res.exit ?? 0}`, failed ? 'error' : 'result');
    } catch (e) {
      if (req.signal.aborted) return;
      const msg = ctrl.signal.aborted ? (ar ? 'لم تستجب خدمة الترجمة في الوقت المحدد.' : 'The compile service did not answer in time.') : (e as Error).message;
      sink.out({ k: 'err', s: msg + '\n' }, selected[0].idx);
      sink.status(msg, 'error');
    } finally {
      clearTimeout(timer);
      req.signal.removeEventListener('abort', abort);
    }
  }
  return {
    id: 'rust', label: 'Rust', language: 'rust', mimetype: 'text/rust',
    importAccept: '.rs,.ipynb,.notebook.zip',
    editor: { extensions: () => [rust()] },
    help: {
      intro: 'Code runs on an online compiler. Standard library only. Items (fn, struct, impl, use) are shared; other statements of earlier cells replay on each run.',
      items: [['Online only', 'Needs internet, is rate-limited, and may fail when the service is busy.', 'يحتاج إلى الإنترنت، وله حد لعدد مرات التشغيل، وقد يفشل عند ازدحام الخدمة.']],
    },
    files,
    async addFile(f: File) {
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()); }
      catch { throw new Error(ar ? 'ملفات النصوص فقط مدعومة في Rust.' : 'Only text files are supported in Rust.'); }
      put(f.name, text);
    },
    removeFile(name) { files.delete(name); },
    renameFile(from, to) {
      const file = files.get(from);
      if (file) { files.delete(from); files.set(to, file); }
    },
    caps: { workspace: false, files: true, images: false, stdin: true, history: false },
    exportExt: '.rs', kernel: 'rust',
    run: (req, sink) => go(req, sink, false),
    runAll: (req, sink) => go(req, sink, true),
    reset() {},
    dispose() {},
  };
}

export function mount(opts: MountOptions): ShellHandle {
  return mountShell(createRustEngine(opts?.lang === 'ar'), opts, {});
}

(window as unknown as { BasmagiRustNotebook?: { mount: typeof mount } }).BasmagiRustNotebook = { mount };
