# Notebook & Agent Runtimes

One shared notebook UI, one small engine per language. All notebook runtimes look and behave the same because they run the **same** shell; an engine only runs code and reports results.

```
runtimes/
├── shared/            the whole UI: shell, toolbar, cells, outputs, dialogs, side panel, image tool, i18n, styles/*.css
│   └── engine.ts      the Engine contract (below)
├── matlab/src/        MATLAB engine (interpreter worker, workspace, files, completions, indent)
├── matlab/interp/     the MATLAB interpreter (own tests: `npm test` inside that folder)
├── cpp/src/           C++ engine (local Wasm-Clang + cpp-run Edge Function fallback, diagnostics, completions)
├── python/src/        Python engine (Pyodide Web Worker, pack downloads, completions)
├── rust/src/          Rust engine (online-only via cpp-run Edge Function)
├── tiptap-vendor/     third-party editor core & extra highlight.js grammars for the rich input (lazy ES modules)
├── build.mjs          esbuild: builds all targets into public/assets/ and writes build-info.json
└── test/              unit + jsdom tests (including test/parity.test.mjs)
```

## Current Runtime & Plugin Matrix

### Notebook runtimes (`public/src/shared/runtime-config.js` + `runtimes/build.mjs`)

| Runtime | Global | Output dir | Kernel | Export ext | `caps` | Execution |
|---|---|---|---|---|---|---|
| `matlab` | `MLWebNotebook` | `/assets/notebook-runtime/` | `mlweb` | `.m` | `workspace`, `files`, `images`, `history` | Local interpreter Web Worker (`worker.js`, also emits `agent.js`) |
| `cpp` | `BasmagiCppNotebook` | `/assets/notebook-runtime-cpp/` | `xcpp17` | `.cpp` | `files`, `stdin` | Dual: local Wasm-Clang (`worker.js`) + cloud `cpp-run` fallback |
| `python` | `BasmagiPythonNotebook` | `/assets/notebook-runtime-python/` | `python3` | `.py` | `files`, `stdin` | Local Pyodide `314.0.8` Web Worker (`worker.js`) |
| `rust` | `BasmagiRustNotebook` | `/assets/notebook-runtime-rust/` | `rust` | `.rs` | `files`, `stdin` | Online-only via `cpp-run` (`language: 'rust'`, Wandbox) |

Note: `runtimes/build.mjs` also bundles `tiptap-vendor` (`tiptap.js`) and `hljs-extra` (`hljs-extra.js`) into `public/assets/vendor/tiptap/`.

### AI Agent code plugins (`public/src/components/ai-agent/core/code-plugins.js`)

All 5 built-in code plugins are `ready: true` and default to off until enabled by the user. Local downloads share the notebook caches so nothing is downloaded twice.

- **`python`**: shares `PY_PACKS` / `basmagi-python-314.0.8` cache (`basic` pack required: ~19.6 MB download / ~51.9 MB unpacked).
- **`matlab`**: no extra download (`installed: true`).
- **`cpp`**: shares `basmagi-cpp-wasm-v2` cache (~19.1 MB gzipped download / ~60.3 MB unpacked).
- **`rust`**: online-only via Wandbox (no download; rate-limited).
- **`sql`**: SQLite in the browser via `sql.js@1.14.1` (`public/src/shared/sql-engine.js`, cached under `basmagi-sql-engine`, ~330 KB download / ~660 KB unpacked).

An HTML/JS sandboxed preview (`public/src/components/ai-agent/core/html-preview.js`) runs untrusted HTML/scripts inside `public/assets/preview/frame.html` with `sandbox="allow-scripts"` and a strict CSP in `vercel.json` (`connect-src 'none'`).

## Rules
- Source is TypeScript and CSS in `runtimes/`. Everything under `public/assets/notebook-runtime*/` and `public/assets/vendor/tiptap/` is **generated**: never edit it, run `npm run build:runtimes` and commit the result.
- Chrome (toolbar, cells, buttons, dialogs, panels, CSS classes) exists only in `runtimes/shared`. Engines never create DOM, classes or CSS files. `test/parity.test.mjs` fails if they do.
- The host contract is fixed: each runtime global exposes `mount({ root, baseUrl, notebook, lang, mode, onChange, onNotice, onInfo })` returning `{ getCells, setCells, destroy }`, plus `window.__mlweb` (`cells, runAll, runCell, files, addFile`). Callers: `notebook-page.js` and `notebook-editor.js`.
- Language-specific logic stays in the engine (`cpp/src`, `matlab/src`, `python/src`, `rust/src`). `shared/` must not mention a language.

## Architecture
`mountShell(engine, opts)` (in `shared/shell.ts`) owns the state, render loop, run / stop / run-all, autosave through `onChange` and `window.__mlweb`. It builds the toolbar (`toolbar.ts`), cells (`cell-view.ts`), outputs (`outputs.ts`, one renderer per `Out` kind), markdown (`markdown.ts`), the CodeMirror editor (`editor.ts`), dialogs, the side panel and the image tool. Panels appear only when the engine's `caps` ask for them. Strings come from `i18n.ts` (en/ar; an engine can pass extra translations to `mountShell`).

```
host page ──mount()──▶ <runtime>/src/index.ts ──▶ mountShell(engine, opts)
                                                     │ run(req, sink)
                                                     ▼
                                              engine (language-specific)
```

## Engine contract (`shared/engine.ts`)
```ts
interface Engine {
  id: string; label: string;                       // also kernelDisplay?, language?, mimetype?
  editor: { extensions(): Extension[]; completions?: CompletionSource | CompletionSource[] };
  caps: { workspace: boolean; files: boolean; images: boolean; stdin: boolean; history: boolean };
  exportExt: '.m' | '.cpp' | '.py' | '.rs'; kernel: string; // export file extension, Jupyter kernelspec
  run(req: { cells: Cell[]; target: number | 'all'; signal: AbortSignal }, sink: RunSink): Promise<void>;
  runAll?(req, sink): Promise<void>;               // optional batch; otherwise the shell loops and stops at the first error
  reset(): void | Promise<void>; dispose(): void;
  attach?(host: { codeSources(): string[]; notify?(message: string): void }): void;
  addFile?(f: File): Promise<void>; removeFile?(name: string): void; files?: Map<string, ImageFile>;
  prepare?(sources: string[]): Promise<void>;
  help?: {...}; legacyStoreKey?(id: string): string; importAccept?: string;
}
type Out = { k: 'text' | 'err' | 'warn'; s: string }
         | { k: 'img'; fig: number; w: number; h: number; rgb: Uint8Array; tool: boolean; name?: string }
         | { k: 'plot'; fig: number; spec: FigureSpec }
         | { k: 'html'; html: string }
         | { k: 'diag'; line: number; col?: number; sev: 'error' | 'warning'; msg: string; detail?: string; hint?: string; cell?: number }
         | { k: 'stdin'; label: string; value: string };
```
`caps` switches on the panels: `workspace` (variable table), `files` (files strip), `images` (image tool), `history` (command history). `stdin: true` means the engine may call `sink.input()`, which shows the inline Jupyter-style input box. Compiler or interpreter errors with a position should be sent as `diag` outputs.

## Add a runtime in 4 steps
1. **Create `runtimes/<id>/src/engine.ts`** (and `index.ts` that calls `mountShell` and sets `window.<Global> = { mount }`, like `cpp/src/index.ts`).
2. **Add an entry to `public/src/shared/runtime-config.js`** (`label`, `global`, `base`, `kernel`, `codeExts`, `workspaceExts`).
3. **Add a build target in `runtimes/build.mjs`** (`entry`, `outDir`, `globalName`) and add the new source folder to `SOURCE_ROOTS`.
4. **Set the `caps`** to the panels the language needs, then run `npm run build:runtimes` and `npm run test:runtimes`.

## Checks
- `npm run typecheck:runtimes`, `npm run test:runtimes`, `npm run build:runtimes` (all from the repo root).
- `test/parity.test.mjs` mounts the real shell with the MATLAB and C++ engines and asserts: identical DOM skeleton (except `caps` panels), every rendered class has a rule in `shared/styles`, no CSS or class names inside engines, and `build-info.json` matches the current sources (so a stale bundle fails the test). Note: Python and Rust are not currently mounted in `parity.test.mjs`.

## C++ specifics
`runtimes/cpp/src/engine.ts` supports dual-engine execution:
1. **Client-side WebAssembly (`wasm-clang`):** Optional download stored in CacheStorage `basmagi-cpp-wasm-v2` (shared with the AI Agent plugin via `public/src/shared/cpp-wasm-cache.js`). Tries gzipped assets hosted next to the runtime (`../wasm-clang/<name>.gz`) first, falling back to `https://binji.github.io/wasm-clang/`.
   - Assets (`WASM_ASSETS`): `clang` (31,214,472 B / 10,519,130 B gz), `lld` (19,490,094 B / 6,705,463 B gz), `memfs` (345,442 B / 18,552 B gz), `sysroot.tar` (9,297,920 B / 1,812,643 B gz).
   - Compiles and runs locally in `public/assets/notebook-runtime-cpp/worker.js` via Clang + LLD + MemFS.
   - **Interactive `cin`:** the program runs unbuffered; a stdin read with nothing buffered returns `needInput`, the shell shows a terminal-style box after the prompt, and the program is replayed with everything typed so far (output is only appended, never repeated). `Ctrl+D` (`\x04`) sends EOF. The 120 s timeout pauses while the learner types.
   - **Why C++ exceptions still run online:** The downloaded Clang toolchain (`wasm-clang`) compiles with C++ exceptions disabled, so programs using `try` / `catch` / `throw` are rejected locally. `runtimes/cpp/src/engine.ts` detects `/exceptions disabled/` in `res.compile` and automatically retries on the cloud compiler. A local fix would likely require a newer toolchain with WebAssembly exception handling.
2. **Cloud fallback (`supabase/functions/cpp-run`, `verify_jwt: true`):** When Wasm is not downloaded (or when exceptions are used), calls the `cpp-run` Edge Function (`timeoutMs: 25000` on client; `LIMITS.totalMs: 20000` on server). Tries Wandbox (`wandboxMs: 12000`, `gcc-head` by default or `WANDBOX_COMPILER`), then Piston (`pistonMs: 8000`) when `PISTON_TOKEN` is set. Background compiler list refresh uses `listMs: 3000`.
   - Live Supabase secret status (`supabase secrets list`): `PISTON_TOKEN`, `IP_SALT`, `WANDBOX_COMPILER`, and `WANDBOX_RUST_COMPILER` are **not set** (`cpp-run` falls back to `SUPABASE_SERVICE_ROLE_KEY`, which is set).
   - Per-IP quota (`handler.ts`): 20 runs/min, 300/day, global 4,000/day (requires `IP_SALT` or `SUPABASE_SERVICE_ROLE_KEY`).
   - Workspace files accept `.txt`, `.csv`, `.dat`, `.in`, `.out`.

Autocomplete lives in `cpp/src/completions.ts` and `completion-data.ts`. `node scripts/cpp-run-probe.mjs` times each hop when debugging.

## Python specifics
`runtimes/python/src/engine.ts` + `worker.ts` run Pyodide `314.0.8` off the main thread using `public/src/shared/python-packs.js` (shared with the AI Agent plugin).
- Only files already downloaded into CacheStorage `basmagi-python-314.0.8` are read; `vercel.json` also attaches a strict CSP to `/assets/notebook-runtime-python/worker.js` restricting network access to `https://cdn.jsdelivr.net/pyodide/`.
- Packs (`PY_PACKS`, sizes approximate over the network):
  - `basic` (`Python, NumPy, Matplotlib, Pillow`): 19,610,015 B download / 51,903,976 B unpacked
  - `science` (`SciPy, scikit-image`, requires `basic`): 26,651,653 B download / 73,406,176 B unpacked
  - `opencv` (`OpenCV (cv2)`, requires `basic`): 10,675,764 B download / 37,572,512 B unpacked
  - `ml` (`pandas, scikit-learn`, requires `science`): 8,825,908 B download / 33,136,116 B unpacked
- Execution timeout: 120 s per cell run (does not include first load). Variables persist in `_bm_ns` across cells. Workspace accepts images and text/data files (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.txt`, `.csv`, `.json`), max 10 MB per file in the worker.

## Rust specifics
`runtimes/rust/src/index.ts` is **online-only** through the `cpp-run` Edge Function (`language: 'rust'`, 60 s client abort timer).
- Uses Wandbox only (`rust-1.100.0` with `--edition=2021`, overridable via `WANDBOX_RUST_COMPILER`); Piston fallback is skipped when `language === 'rust'`.
- `supabase/functions/cpp-run/rust.js` (`assembleRust`) moves top-level items (`fn`, `struct`, `enum`, `impl`, `trait`, `use`, `mod`, `static`, `type`, `union`, `extern`, `macro_rules!`, `const`) to crate root, puts other statements into `main()`, renames cell `main()` functions to `__nb_main_<k>()`, and writes workspace text files (up to 50 files, 200 KB total) via `std::fs::write(...)` before running.
- `remapRust` rewrites `prog.rs:<line>` / `main.rs:<line>` diagnostics back to `cell-<k>:<line>`.
- **Possible future browser option (not implemented):** `rustc` compiled to WebAssembly (noted as ~58 MB download / ~175 MB unpacked), which would require cross-origin isolation headers (COOP/COEP), has no `crates.io`, and relies on third-party builds (e.g. `github.com/rntz-llm/rust-wasm-serve`).

## Challenge cells

A code cell may carry `challenge: { expectedOutput, matchMode?, tolerance?, testStdin?, hint?, solution? }` (schema and limits: `public/src/shared/content-rules.js`, synced with `npm run sync:mcp`).

- Grading is output-only and lives in `runtimes/shared/challenge.ts` (pure, unit-tested). Engines are untouched, except that a cell with `stdinLocked` must use its `stdin` without prompting (C++ `testStdin`).
- UI: `shared/challenge-view.ts` (header, pass/fail banner, author panel in edit mode) + `shared/styles/challenge.css`; strings in `i18n.ts`.
- The shell exposes `describe()` / `runCellAt(n)` on its handle for the notebook AI agent (`public/src/features/notebook/notebook-agent*.js`).
- `solution` is shipped to the browser (learners may reveal it); never put secrets in it.
