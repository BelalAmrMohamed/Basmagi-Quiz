// =============================================================================
// runtimes/shared/figure-window.ts
// MATLAB-style floating figure windows: every `plot` output (imhist, plot, bar, hist, stem,
// scatter, subplot, a decorated imshow...) opens in its own draggable, resizable window
// instead of a card inside the cell, and the camera preview (`preview(cam)`) shows its live
// video in one too. Windows live on <body> (position: fixed), keyed by cell + figure number,
// so running a cell again updates "Figure 1" in place the way MATLAB does.
// Styles: styles/figure-window.css (class prefix `mlfw`).
// =============================================================================
import type { Ctx } from './ctx';
import type { Out } from './engine';
import { h, download } from './dom';
import { renderPlot, plotToPng } from './plot-view';

type PlotOut = Extract<Out, { k: 'plot' }>;
export type VideoInfo = { stream: MediaStream; title: string; w: number; h: number };

export interface FigureWindows {
  /** Open the window of figure `o.fig` of a cell, or redraw it when it is already open. Never steals focus on a redraw. */
  showPlot(cellId: number, o: PlotOut): void;
  /** Open (or raise) the window of a figure the learner closed. */
  reopen(cellId: number, o: PlotOut): void;
  isOpen(cellId: number, fig: number): boolean;
  /** `close(n)` / `close all` of the program. */
  closeFigure(cellId: number, fig: number | 'all'): void;
  /** Close the figure windows `keep` says no cell shows any more (cell deleted, output cleared, figure not drawn by the latest run). */
  prune(keep: (cellId: number, fig: number) => boolean): void;
  /** The camera preview window. `null` closes it. */
  showVideo(v: VideoInfo | null): void;
  closeAll(): void;
  dispose(): void;
}

type Win = {
  el: HTMLElement; body: HTMLElement; foot: HTMLElement; title: HTMLElement;
  setTitle(s: string): void; focus(): void; close(): void; onClose?: () => void;
};

const ICON = {
  close: 'M2.5 2.5l7 7M9.5 2.5l-7 7', min: 'M2.5 6h7', max: 'M2.5 9.5v-7h7v7z', restore: 'M4 4V2.5h5.5V8H8M2.5 4H8v5.5H2.5z',
};
const svgIcon = (d: string) => `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="${d}"/></svg>`;

/** `onChange` runs after a window was opened or closed by the learner (the cell's card shows whether its window is open). */
export function createFigureWindows(ctx: Ctx, onChange: () => void = () => {}): FigureWindows {
  const { t } = ctx;
  const wins = new Map<string, Win>();
  const plots = new Map<string, { svg: SVGSVGElement; o: PlotOut }>();
  let cascade = 0, localZ = 10000, minOrder = 0, video: { win: Win; el: HTMLVideoElement } | null = null;

  /** One z-order with the imtool windows when the host page has them. */
  const nextZ = () => {
    const shared = (window as any).MLWebImageTool?.nextZ?.();
    return typeof shared === 'number' ? shared : ++localZ;
  };
  const layoutMinimized = () => {
    let i = 0;
    for (const w of wins.values()) if (w.el.classList.contains('is-min')) w.el.style.setProperty('--mlfw-min-offset', `${i++ * 58}px`);
  };

  function makeWindow(key: string, title: string, size: { w: number; h: number }): Win {
    const ctl = (cls: string, label: string, icon: string) => {
      const b = h('button', { type: 'button', class: 'mlfw-btn ' + cls, 'aria-label': label });
      b.title = label; b.innerHTML = svgIcon(icon);
      return b;
    };
    const closeBtn = ctl('is-close', t('Close'), ICON.close), minBtn = ctl('is-min', t('Minimize'), ICON.min), maxBtn = ctl('is-max', t('Maximize'), ICON.max);
    const titleEl = h('span', { class: 'mlfw-title' }, title);
    const bar = h('div', { class: 'mlfw-bar' }, h('div', { class: 'mlfw-ctl' }, closeBtn, minBtn, maxBtn), titleEl);
    const body = h('div', { class: 'mlfw-body' }), foot = h('div', { class: 'mlfw-foot' });
    const rz = (cls: string) => h('div', { class: 'mlfw-rz ' + cls, 'data-dir': cls.replace('rz-', '') });
    const el = h('div', { class: 'mlfw', role: 'dialog', 'aria-label': title, tabindex: '-1', dir: ctx.lang === 'ar' ? 'rtl' : 'ltr' },
      bar, body, foot, rz('rz-e'), rz('rz-s'), rz('rz-se'));

    // size and cascaded position, always inside the viewport
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.max(280, Math.min(size.w, vw - 16)), hgt = Math.max(220, Math.min(size.h, vh - 16));
    const step = 30 * (cascade++ % 8);
    el.style.width = w + 'px'; el.style.height = hgt + 'px';
    el.style.left = Math.max(8, Math.min(vw - w - 8, 96 + step)) + 'px';
    el.style.top = Math.max(8, Math.min(vh - hgt - 8, 72 + step)) + 'px';
    el.style.zIndex = String(nextZ());
    document.body.append(el);

    const win: Win = {
      el, body, foot, title: titleEl,
      setTitle(s) { titleEl.textContent = s; el.setAttribute('aria-label', s); },
      focus() {
        el.style.zIndex = el.classList.contains('is-max') ? '12000' : String(nextZ());
        for (const o of wins.values()) o.el.classList.toggle('is-focused', o === win);
      },
      close() {
        if (wins.get(key) !== win) return;
        wins.delete(key); el.remove(); layoutMinimized(); win.onClose?.(); onChange();
      },
    };
    wins.set(key, win);
    win.focus();

    let saved: { l: string; t: string; w: string; h: string } | null = null;
    const toggleMax = () => {
      if (el.classList.contains('is-min')) toggleMin();
      if (saved) {
        el.classList.remove('is-max'); Object.assign(el.style, { left: saved.l, top: saved.t, width: saved.w, height: saved.h }); saved = null;
        maxBtn.title = t('Maximize'); win.focus();
      } else {
        saved = { l: el.style.left, t: el.style.top, w: el.style.width, h: el.style.height };
        el.classList.add('is-max'); maxBtn.title = t('Restore'); win.focus();
      }
    };
    const toggleMin = () => {
      if (saved) toggleMax();
      const on = el.classList.toggle('is-min');
      minBtn.title = on ? t('Restore') : t('Minimize');
      layoutMinimized(); win.focus();
    };
    closeBtn.onclick = () => win.close();
    minBtn.onclick = toggleMin;
    maxBtn.onclick = () => (el.classList.contains('is-min') ? toggleMin() : toggleMax());
    el.addEventListener('pointerdown', () => { if (!el.classList.contains('is-focused')) win.focus(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !el.classList.contains('is-max')) win.close(); });
    bar.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button')) (el.classList.contains('is-min') ? toggleMin : toggleMax)(); });
    bar.addEventListener('click', (e) => { if (el.classList.contains('is-min') && !(e.target as HTMLElement).closest('button')) toggleMin(); });

    // drag by the title bar
    bar.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button') || el.classList.contains('is-max') || el.classList.contains('is-min')) return;
      e.preventDefault();
      const x0 = e.clientX, y0 = e.clientY, l0 = el.offsetLeft, t0 = el.offsetTop;
      bar.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => {
        el.style.left = Math.max(-el.offsetWidth + 100, Math.min(window.innerWidth - 100, l0 + m.clientX - x0)) + 'px';
        el.style.top = Math.max(0, Math.min(window.innerHeight - 40, t0 + m.clientY - y0)) + 'px';
      };
      const up = (u: PointerEvent) => {
        try { bar.releasePointerCapture(u.pointerId); } catch { /* already released */ }
        bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up);
      };
      bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
    });

    // resize by the edges and the corner
    for (const handle of Array.from(el.querySelectorAll<HTMLElement>('.mlfw-rz'))) {
      handle.addEventListener('pointerdown', (e) => {
        if (el.classList.contains('is-max') || el.classList.contains('is-min')) return;
        e.preventDefault(); e.stopPropagation(); win.focus();
        const dir = handle.dataset.dir!, x0 = e.clientX, y0 = e.clientY, w0 = el.offsetWidth, h0 = el.offsetHeight;
        handle.setPointerCapture(e.pointerId);
        const move = (m: PointerEvent) => {
          if (dir.includes('e')) el.style.width = Math.max(280, Math.min(window.innerWidth - el.offsetLeft, w0 + m.clientX - x0)) + 'px';
          if (dir.includes('s')) el.style.height = Math.max(200, Math.min(window.innerHeight - el.offsetTop, h0 + m.clientY - y0)) + 'px';
        };
        const up = (u: PointerEvent) => {
          try { handle.releasePointerCapture(u.pointerId); } catch { /* already released */ }
          handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
        };
        handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
      });
    }
    void minOrder;
    return win;
  }

  const keyOf = (cellId: number, fig: number) => `fig:${cellId}:${fig}`;
  const titleOf = (fig: number) => `${t('Figure')} ${fig}`;

  function draw(key: string, win: Win, o: PlotOut) {
    const svg = renderPlot(o.spec);
    svg.removeAttribute('height');
    svg.classList.add('mlfw-svg');
    win.body.replaceChildren(svg as unknown as Node);
    plots.set(key, { svg, o });
  }

  function open(cellId: number, o: PlotOut, focus: boolean) {
    const key = keyOf(cellId, o.fig);
    let win = wins.get(key);
    if (!win) {
      const probe = renderPlot(o.spec), vb = probe.getAttribute('viewBox')!.split(' ').map(Number);
      const w = Math.min(vb[2] + 2, 760), hgt = Math.round((w * vb[3]) / vb[2]) + 74;
      win = makeWindow(key, titleOf(o.fig), { w, h: hgt });
      const self = win;
      const save = h('button', { type: 'button', class: 'mlfw-act', onclick: async () => { const p = plots.get(key); if (p) download(`figure${o.fig}.png`, await plotToPng(p.svg)); } }, t('Save PNG'));
      self.foot.append(save);
      self.onClose = () => plots.delete(key);
      win.el.classList.add('is-plot');
    } else if (focus) win.focus();
    draw(key, win, o);
    if (focus && win.el.classList.contains('is-min')) win.el.classList.remove('is-min');
  }

  function showVideo(v: VideoInfo | null) {
    if (!v) { video?.win.close(); return; }
    if (video && wins.get('video') === video.win) {
      if (video.el.srcObject !== v.stream) video.el.srcObject = v.stream;
      video.win.setTitle(v.title);
      return;
    }
    const w = Math.min(Math.max(v.w, 320) + 2, 720), hgt = Math.round(((w - 2) * v.h) / Math.max(v.w, 1)) + 100;
    const win = makeWindow('video', v.title, { w, h: hgt });
    const el = h('video', { class: 'mlfw-video', autoplay: true, muted: true, playsinline: true }) as HTMLVideoElement;
    el.muted = true; el.srcObject = v.stream;
    void el.play?.().catch(() => { /* autoplay refused: the stream shows once the page is interacted with */ });
    win.body.append(el);
    win.el.classList.add('is-video');
    const res = h('span', { class: 'mlfw-meta' }, `${t('Resolution')}: ${v.w}×${v.h}`);
    const toggle = h('button', { type: 'button', class: 'mlfw-act' }, t('Stop Preview'));
    toggle.onclick = () => {
      if (el.paused) { void el.play(); toggle.textContent = t('Stop Preview'); } else { el.pause(); toggle.textContent = t('Start Preview'); }
    };
    win.foot.append(res, toggle);
    win.onClose = () => { el.srcObject = null; if (video?.win === win) video = null; };
    video = { win, el };
  }

  const api: FigureWindows = {
    showPlot: (cellId, o) => open(cellId, o, !wins.has(keyOf(cellId, o.fig))),
    reopen: (cellId, o) => open(cellId, o, true),
    isOpen: (cellId, fig) => wins.has(keyOf(cellId, fig)),
    closeFigure(cellId, fig) {
      const prefix = `fig:${cellId}:`;
      for (const [k, w] of [...wins]) if (fig === 'all' ? k.startsWith(prefix) : k === keyOf(cellId, fig)) w.close();
    },
    prune(keep) {
      for (const [k, w] of [...wins]) {
        const m = /^fig:(\d+):(\d+)$/.exec(k);
        if (m && !keep(Number(m[1]), Number(m[2]))) w.close();
      }
    },
    showVideo,
    closeAll() { for (const w of [...wins.values()]) w.close(); },
    dispose() { api.closeAll(); },
  };
  return api;
}
