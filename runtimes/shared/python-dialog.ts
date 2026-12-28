// Toolbar button + dialog for the optional Python download: one row per pack with its download size,
// unpacked size, progress, and removal. Nothing is downloaded without a click.
import type { Ctx } from './ctx';
import { h, openDialog, closeDialog } from './dom';
import { PY_PACKS, installedPacks, downloadPack, deletePack, withRequired } from '../../public/src/shared/python-packs.js';

const packs = PY_PACKS as Record<string, { label: string; labelAr: string; requires: string[]; download: number; unpacked: number }>;

const AR: Record<string, string> = {
  title: 'تشغيل Python داخل المتصفح', intro: 'نزّل ما تحتاج إليه فقط. يبقى محفوظاً في المتصفح.',
  download: 'تنزيل', remove: 'حذف', cancel: 'إلغاء', close: 'إغلاق', installed: 'مثبتة',
  sizes: 'التنزيل {d} م.ب · بعد الفك {u} م.ب', needs: 'تشمل أيضاً: {names}', failed: 'فشل التنزيل: ',
  phone: 'على الهاتف قد لا تكفي الذاكرة للحزم الكبيرة.',
};
const EN: Record<string, string> = {
  title: 'Run Python in your browser', intro: 'Download only what you need. It stays stored in this browser.',
  download: 'Download', remove: 'Remove', cancel: 'Cancel', close: 'Close', installed: 'Installed',
  sizes: 'Download {d} MB · unpacked {u} MB', needs: 'Also includes: {names}', failed: 'Download failed: ',
  phone: 'On phones, the large packs may run out of memory.',
};
const mb = (bytes: number) => String(Math.round(bytes / 1e6));

export function attachPythonDialog(ctx: Ctx, onRemoved: () => void): HTMLElement {
  const ar = ctx.t('Close') !== 'Close';
  const s = (key: string, vars: Record<string, string> = {}) => (ar ? AR : EN)[key].replace(/\{(\w+)\}/g, (_, k) => vars[k]);
  const list = h('div', { class: 'wasm-dialog-body' });
  let busy: { id: string; percent: number; abort: AbortController } | null = null;
  const button = h('button', { id: 'pyBtn', type: 'button', onclick: () => { void render(); openDialog(dialog); } }, '🐍 Python');
  const dialog = h('dialog', { id: 'pyDialog' },
    h('div', { class: 'wasm-dialog-head' },
      h('span', { class: 'wasm-logo', 'aria-hidden': 'true' }, '🐍'),
      h('div', { class: 'wasm-head-text' }, h('h2', {}, s('title')), h('p', {}, s('intro'))),
      h('button', { type: 'button', class: 'wasm-close', 'aria-label': s('close'), onclick: () => closeDialog(dialog) }, '✕')),
    list);
  dialog.addEventListener('click', (e) => { if (e.target === dialog) closeDialog(dialog); });

  async function start(id: string) {
    const task = (busy = { id, percent: 0, abort: new AbortController() });
    void render();
    try {
      await downloadPack(id, (percent: number) => {
        if (percent === task.percent) return;
        task.percent = percent;
        button.textContent = `⬇ ${percent}%`;
        void render();
      }, task.abort.signal);
    } catch (e: any) {
      if (!task.abort.signal.aborted) ctx.notify(s('failed') + (e?.message || e));
    }
    busy = null;
    button.textContent = '🐍 Python';
    void render();
  }

  async function render() {
    const have: string[] = await installedPacks();
    list.replaceChildren(...Object.entries(packs).map(([id, pack]) => {
      const missing = withRequired(id).filter((p: string) => !have.includes(p));
      const total = (key: 'download' | 'unpacked') => mb((missing.length ? missing : [id]).reduce((n: number, p: string) => n + packs[p][key], 0));
      const extra = missing.filter((p: string) => p !== id).map((p: string) => packs[p].label).join(' + ');
      const action = busy?.id === id
        ? h('button', { type: 'button', onclick: () => busy?.abort.abort() }, `${busy.percent}% · ${s('cancel')}`)
        : have.includes(id)
          ? h('button', { type: 'button', onclick: async () => { await deletePack(id); onRemoved(); void render(); } }, s('remove'))
          : h('button', { type: 'button', class: 'primary', disabled: busy ? true : null, onclick: () => void start(id) }, s('download'));
      return h('div', { class: 'wasm-installed-box py-pack' },
        h('div', {}, h('strong', { dir: 'auto' }, (ar ? pack.labelAr : pack.label) + (have.includes(id) ? ` ✅ ${s('installed')}` : '')),
          h('span', {}, s('sizes', { d: total('download'), u: total('unpacked') })),
          extra ? h('span', {}, s('needs', { names: extra })) : null),
        action);
    }), h('p', { class: 'wasm-note' }, s('phone')));
  }

  ctx.root.append(dialog);
  return button;
}
