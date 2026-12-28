// Entry of public/assets/notebook-runtime-python/runtime.js. Sets window.BasmagiPythonNotebook = { mount }.
import '../../shared/styles/index.css';
import { mountShell, type ShellHandle } from '../../shared/shell';
import type { MountOptions } from '../../shared/ctx';
import { createPythonEngine, PY_AR } from './engine';

export function mount(opts: MountOptions): ShellHandle {
  const engine = createPythonEngine({ lang: opts?.lang === 'ar' ? 'ar' : 'en', baseUrl: opts?.baseUrl });
  try { return mountShell(engine, opts, PY_AR); } catch (e) { engine.dispose(); throw e; }
}

(window as unknown as { BasmagiPythonNotebook?: { mount: typeof mount } }).BasmagiPythonNotebook = { mount };
