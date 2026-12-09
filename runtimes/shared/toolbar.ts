// =============================================================================
// runtimes/shared/toolbar.ts
// The top bar: + Code, + Text, Run all, Stop, status, Workspace toggle, Info, "More" menu.
// =============================================================================
import type { Ctx } from './ctx';
import { h } from './dom';
import { hasSidePanels } from './side-panel';
import { importFile } from './export-dialog';

function moreDotsIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('width', '15');
  s.setAttribute('height', '15');
  s.setAttribute('fill', 'currentColor');
  s.setAttribute('aria-hidden', 'true');
  for (const cx of [3, 8, 13]) {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', String(cx));
    c.setAttribute('cy', '8');
    c.setAttribute('r', '1.4');
    s.append(c);
  }
  return s;
}

/** "Reset to published version" is disabled (and says why) while the notebook already is the published one. */
export function setResetState(b: HTMLButtonElement, local: boolean, t: (s: string) => string) {
  b.disabled = !local;
  b.setAttribute('aria-disabled', String(!local));
  if (local) b.removeAttribute('title'); else b.title = t('Already the published version');
}

export function renderToolbar(ctx: Ctx, importInput: HTMLInputElement, localNote?: HTMLElement) {
  const { t, state, engine } = ctx;
  const actions = ctx.q('actions');
  if (!actions) return;

  const menuItem = (label: string, action: () => void) =>
    h('button', { role: 'menuitem', onclick: (e: MouseEvent) => { action(); (e.currentTarget as HTMLElement).closest('details')?.removeAttribute('open'); } }, label);

  const add = (type: 'code' | 'md') => () => {
    const c = ctx.mkCell(type, '');
    c.mdEdit = type === 'md';
    const at = Math.min(state.sel + 1, state.cells.length);
    state.cells.splice(at, 0, c);
    state.sel = at;
    ctx.save(); ctx.render();
    if (c.type === 'code') ctx.focusEditor(c.id);
  };

  const resetItem = menuItem(t('Reset to published version'), async () => {
    if (state.busy) { ctx.notify(t('Stop execution before resetting the notebook.')); return; }
    if (await ctx.confirm(t('Reset to the published version?'), t('Your local edits in this browser will be discarded. Export them first if you want to keep a copy.'), t('Reset'))) ctx.resetToPublished();
  });
  resetItem.setAttribute('data-reset-published', '');
  setResetState(resetItem as HTMLButtonElement, ctx.isLocallyEdited(), t);

  const menu = h('details', { class: 'toolbar-menu' },
    h('summary', { title: t('More'), 'aria-label': t('Notebook menu') }, moreDotsIcon()),
    h('div', { class: 'toolbar-menu-items', role: 'menu' },
      ...(ctx.isEdit() ? [] : [
        resetItem,
        menuItem(t('Clear code cells'), async () => {
          if (state.busy) { ctx.notify(t('Stop execution before clearing code cells.')); return; }
          if (await ctx.confirm(t('Clear all code cells?'), t('All code cells and their outputs will be cleared so you can rewrite the code yourself. Text cells stay intact, and you can restore the original code anytime with "Reset to published version".'), t('Clear'))) ctx.clearCodeCells();
        }),
      ]),
      menuItem(t('Close all figures'), () => ctx.figureWindows.closeAll()),
      menuItem((ctx.imagesInWindows() ? '✓ ' : '') + t('Open images in figure windows'), () => { ctx.setImagesInWindows(!ctx.imagesInWindows()); ctx.renderToolbar(); }),
      menuItem(t('Import…'), () => importInput.click()),
      menuItem(t('Export…'), () => ctx.openExport()),
      menuItem(t('Help and shortcuts'), () => ctx.openHelp())));

  const status = t(state.busy ? 'Running' : 'Ready');
  actions.replaceChildren(
    h('button', { id: 'addcode', title: t('Insert a code cell below the selected cell'), onclick: add('code') }, t('+ Code')),
    h('button', { id: 'addtext', title: t('Insert a text (Markdown) cell below the selected cell'), onclick: add('md') }, t('+ Text')),
    h('button', { class: 'primary', id: 'runall', disabled: state.busy, title: t('Run all code cells'), onclick: () => void ctx.runAll() }, t('▶ Run all')),
    h('button', { id: 'stop', title: t('Stop execution and reset the workspace'), hidden: !state.busy, onclick: () => ctx.stop() }, t('■ Stop')),
    h('span', { id: 'status', role: 'status', 'aria-label': status, 'aria-live': 'polite', title: status }, ''),
    ...(hasSidePanels(ctx) ? [h('button', {
      id: 'toggleside', title: t('Show variables, files and history'),
      'aria-pressed': String(ctx.q('layout')?.classList.contains('side-open') ?? false),
      onclick: (e: MouseEvent) => { const open = ctx.q('layout')!.classList.toggle('side-open'); (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(open)); },
    }, t('Workspace'))] : []),
    ...(engine.timeLimit ? [timeLimitSelect(ctx, engine.timeLimit)] : []),
    ...((engine as any).toolbarExtra ? [(engine as any).toolbarExtra(ctx)] : []),
    ...(ctx.opts.onInfo ? [h('button', { type: 'button', title: t('Notebook information'), 'aria-label': t('Notebook information'), onclick: () => ctx.opts.onInfo?.() }, t('ⓘ Info'))] : []),
    ...(localNote ? [localNote] : []),
    menu, importInput);
}

/** Run time limit chooser (#timelimit). Only engines that declare `timeLimit` get one; the choice is the engine's to store. */
function timeLimitSelect(ctx: Ctx, tl: NonNullable<Ctx['engine']['timeLimit']>): HTMLElement {
  const { t } = ctx;
  const cur = tl.get();
  const sel = h('select', { id: 'timelimit', title: t('Time limit per run'), 'aria-label': t('Time limit per run'), disabled: ctx.state.busy,
    onchange: (e: Event) => tl.set(Number((e.currentTarget as HTMLSelectElement).value)) },
    ...tl.options.map((ms) => h('option', { value: String(ms), selected: ms === cur }, t('{n} s', { n: ms / 1000 })))) as HTMLSelectElement;
  return sel;
}

/** The hidden <input type=file> behind "Import…". Uses the host's importer when it provides one. */
export function createImportInput(ctx: Ctx): HTMLInputElement {
  const { t, engine } = ctx;
  const hostImport = () => window.__mlwebImport;
  const input = h('input', { type: 'file', accept: engine.importAccept ?? `${engine.exportExt},.ipynb${hostImport() ? ',.zip' : ''}`, style: 'display:none' });
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) {
      const job = hostImport()
        ? Promise.resolve(hostImport()!(f))
        : importFile(ctx, f).then((cells) => { if (cells.length) ctx.replaceCells(cells); ctx.notify(t('Imported {name}.', { name: f.name })); });
      job.catch((e) => ctx.notify(t('Import failed: ') + (e instanceof Error ? e.message : String(e))));
    }
    input.value = '';
  };
  return input;
}
