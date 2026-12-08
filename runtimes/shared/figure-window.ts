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
import { rgbToDataUrl, rgbToCanvas, toBlob } from './images';

type PlotOut = Extract<Out, { k: 'plot' }>;
type ImgOut = Extract<Out, { k: 'img' }>;
/** What a figure window can show: a plot, or (when the learner opted in) a plain `imshow` image. */
export type FigOut = PlotOut | ImgOut;
const IMSHOW_KEY = 'mlweb-imshow-windows';
/** The opt-in "open imshow images in figure windows" setting. Storage can be blocked: every access is guarded, the default is off. */
export function readImagesInWindows(): boolean { try { return localStorage.getItem(IMSHOW_KEY) === '1'; } catch { return false; } }
export function writeImagesInWindows(on: boolean): void { try { localStorage.setItem(IMSHOW_KEY, on ? '1' : '0'); } catch { /* not remembered */ } }
export type VideoInfo = {
  stream: MediaStream; title: string; w: number; h: number;
  /** The learner closed the window (`'user'`: close button, Escape, Close all figures) or pressed Turn camera off (`'off'`). Not called when the program or the shell closes it. */
  onClosed?: (by: 'user' | 'off') => void;
};

export interface FigureWindows {
  /** Open the window of figure `o.fig` of a cell, or redraw it when it is already open. Never steals focus on a redraw. */
  showPlot(cellId: number, o: FigOut): void;
  /** Open (or raise) the window of a figure the learner closed. */
  reopen(cellId: number, o: FigOut): void;
  isOpen(cellId: number, fig: number): boolean;
  /** `close(n)` / `close all` of the program. */
  closeFigure(cellId: number, fig: number | 'all'): void;
  /** Close the figure windows `keep` says no cell shows any more (cell deleted, output cleared, figure not drawn by the latest run). */
  prune(keep: (cellId: number, fig: number) => boolean): void;
  /** The camera preview window. `null` closes it (without `onClosed`). */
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

const PREFS_KEY = 'mlweb-figwin-prefs';
const PREFS_MAX = 100;
type Rect = { l: number; t: number; w: number; h: number };
const validRect = (r: any): r is Rect => !!r && [r.l, r.t, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n)) && r.w > 0 && r.h > 0;
/** Remembered window geometry, keyed like the windows (`fig:<cellId>:<fig>`, `video`). Storage can be missing, full or blocked: every access is guarded. */
function readPrefs(): Record<string, Rect> {
  try {
    const o = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}
function saveRect(key: string, r: Rect) {
  try {
    const all = readPrefs();
    delete all[key]; all[key] = { l: Math.round(r.l), t: Math.round(r.t), w: Math.round(r.w), h: Math.round(r.h) };
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - PREFS_MAX))) delete all[k]; // oldest first
    localStorage.setItem(PREFS_KEY, JSON.stringify(all));
  } catch { /* storage unavailable: the window just opens at its default place next time */ }
}
export const FIGWIN_PREFS_KEY = PREFS_KEY;
const NARROW = 640;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n: number) => String(n).padStart(2, '0');
/** MATLAB's preview timestamp: 07-Dec-2026 14:03:09 */
export function previewStamp(d: Date): string {
  return `${pad2(d.getDate())}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Wheel / drag zoom and pan of an SVG by its viewBox. The view never leaves the original picture. */
function enableZoom(svg: SVGSVGElement, onChange: (zoomed: boolean) => void) {
  const [x0, y0, w0, h0] = svg.getAttribute('viewBox')!.trim().split(/[\s,]+/).map(Number);
  let x = x0, y = y0, w = w0, hh = h0;
  const zoomed = () => w < w0 - 1e-6;
  const apply = () => { svg.setAttribute('viewBox', `${x} ${y} ${w} ${hh}`); svg.classList.toggle('is-zoomed', zoomed()); onChange(zoomed()); };
  const clampPos = () => { x = Math.min(Math.max(x, x0), x0 + w0 - w); y = Math.min(Math.max(y, y0), y0 + h0 - hh); };
  /** Client pixels per user unit, and where the (letter-boxed) picture starts inside the element. */
  const geom = () => {
    const r = svg.getBoundingClientRect(), k = Math.min(r.width / w, r.height / hh) || 1;
    return { r, k, ox: (r.width - w * k) / 2, oy: (r.height - hh * k) / 2 };
  };
  function zoomAt(fx: number, fy: number, factor: number) {
    const nw = Math.min(w0, Math.max(w0 / 20, w * factor)), nh = (nw * h0) / w0;
    x += (w - nw) * fx; y += (hh - nh) * fy; w = nw; hh = nh;
    clampPos(); apply();
  }
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const { r, k, ox, oy } = geom();
    const fx = Math.min(1, Math.max(0, (e.clientX - r.left - ox) / (w * k || 1))), fy = Math.min(1, Math.max(0, (e.clientY - r.top - oy) / (hh * k || 1)));
    zoomAt(fx, fy, Math.exp(Math.max(-200, Math.min(200, e.deltaY)) * 0.0015));
  }, { passive: false });
  svg.addEventListener('pointerdown', (e) => {
    if (!zoomed() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    let px = e.clientX, py = e.clientY;
    try { svg.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    svg.classList.add('is-panning');
    const move = (m: PointerEvent) => { const { k } = geom(); x -= (m.clientX - px) / k; y -= (m.clientY - py) / k; px = m.clientX; py = m.clientY; clampPos(); apply(); };
    const up = (u: PointerEvent) => {
      try { svg.releasePointerCapture(u.pointerId); } catch { /* already released */ }
      svg.classList.remove('is-panning');
      svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); svg.removeEventListener('pointercancel', up);
    };
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
  });
  return {
    reset() { x = x0; y = y0; w = w0; hh = h0; apply(); },
    zoomBy(factor: number) { zoomAt(0.5, 0.5, factor); },
    full: `${x0} ${y0} ${w0} ${h0}`,
    isZoomed: zoomed,
  };
}
type Zoom = ReturnType<typeof enableZoom>;

/** `onChange` runs after a window was opened or closed by the learner (the cell's card shows whether its window is open). */
export function createFigureWindows(ctx: Ctx, onChange: () => void = () => {}): FigureWindows {
  const { t } = ctx;
  const wins = new Map<string, Win>();
  const plots = new Map<string, { svg: SVGSVGElement; o: FigOut; zoom: Zoom }>();
  const plotUi = new Map<string, { reset: HTMLButtonElement }>();
  let cascade = 0, localZ = 10000, minOrder = 0, video: { win: Win; el: HTMLVideoElement; info: VideoInfo; by: 'host' | 'user' | 'off' } | null = null;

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
    const setLabel = (b: HTMLElement, label: string) => { b.title = label; b.setAttribute('aria-label', label); };
    const ctl = (cls: string, label: string, icon: string) => {
      const b = h('button', { type: 'button', class: 'mlfw-btn ' + cls, 'aria-label': label });
      b.title = label; b.innerHTML = svgIcon(icon);
      return b;
    };
    const closeBtn = ctl('is-close', t('Close'), ICON.close), minBtn = ctl('is-min', t('Minimize'), ICON.min), maxBtn = ctl('is-max', t('Maximize'), ICON.max);
    const titleEl = h('span', { class: 'mlfw-title' }, title);
    const bar = h('div', { class: 'mlfw-bar' }, h('div', { class: 'mlfw-ctl' }, closeBtn, minBtn, maxBtn), titleEl);
    const body = h('div', { class: 'mlfw-body' }), foot = h('div', { class: 'mlfw-foot' });
    const rz = (cls: string) => h('div', { class: 'mlfw-rz ' + cls, 'data-dir': cls.replace('rz-', ''), 'aria-hidden': 'true' });
    const el = h('div', { class: 'mlfw', role: 'dialog', 'aria-modal': 'false', 'aria-label': title, tabindex: '-1', dir: ctx.lang === 'ar' ? 'rtl' : 'ltr' },
      bar, body, foot, rz('rz-e'), rz('rz-s'), rz('rz-se'));

    // size and cascaded position, always inside the viewport
    const vw = window.innerWidth, vh = window.innerHeight, narrow = vw < NARROW;
    const step = 30 * (cascade++ % 8);
    const pref = narrow ? null : readPrefs()[key];
    let w = Math.max(280, Math.min(size.w, vw - 16)), hgt = Math.max(220, Math.min(size.h, vh - 16));
    let left = Math.max(8, Math.min(vw - w - 8, 96 + step)), top = Math.max(8, Math.min(vh - hgt - 8, 72 + step));
    if (validRect(pref)) { // where the learner left this figure last time
      w = Math.max(280, Math.min(pref.w, vw - 16)); hgt = Math.max(220, Math.min(pref.h, vh - 16));
      left = Math.max(8, Math.min(vw - w - 8, pref.l)); top = Math.max(8, Math.min(vh - hgt - 8, pref.t));
    } else if (narrow) { // a phone: nearly the whole width, the figure is hard to read in a small box
      w = Math.max(240, vw - 16); hgt = Math.max(220, Math.min(Math.round(vh * 0.8), vh - 16)); left = 8; top = Math.max(8, Math.min(vh - hgt - 8, 48 + step / 3));
    }
    el.style.width = w + 'px'; el.style.height = hgt + 'px'; el.style.left = left + 'px'; el.style.top = top + 'px';
    el.style.zIndex = String(nextZ());
    const active = document.activeElement as HTMLElement | null;
    const opener = active && active !== document.body && typeof active.focus === 'function' ? active : null;
    document.body.append(el);
    const remember = () => { if (!el.classList.contains('is-max') && !el.classList.contains('is-min') && window.innerWidth >= NARROW) saveRect(key, { l: el.offsetLeft, t: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }); };

    const win: Win = {
      el, body, foot, title: titleEl,
      setTitle(s) { titleEl.textContent = s; el.setAttribute('aria-label', s); },
      focus() {
        el.style.zIndex = el.classList.contains('is-max') ? '12000' : String(nextZ());
        for (const o of wins.values()) o.el.classList.toggle('is-focused', o === win);
      },
      close() {
        if (wins.get(key) !== win) return;
        const cur = document.activeElement;
        const hadFocus = !cur || cur === document.body || el.contains(cur);
        wins.delete(key); el.remove(); layoutMinimized(); win.onClose?.(); onChange();
        // keyboard users land back where they were; a click elsewhere is left alone
        if (hadFocus && opener && opener.isConnected) { try { opener.focus({ preventScroll: true }); } catch { /* not focusable any more */ } }
      },
    };
    wins.set(key, win);
    win.focus();
    try { el.focus({ preventScroll: true }); } catch { /* not focusable */ }

    let saved: { l: string; t: string; w: string; h: string } | null = null;
    const toggleMax = () => {
      if (el.classList.contains('is-min')) toggleMin();
      if (saved) {
        el.classList.remove('is-max'); Object.assign(el.style, { left: saved.l, top: saved.t, width: saved.w, height: saved.h }); saved = null;
        setLabel(maxBtn, t('Maximize')); win.focus();
      } else {
        saved = { l: el.style.left, t: el.style.top, w: el.style.width, h: el.style.height };
        el.classList.add('is-max'); setLabel(maxBtn, t('Restore')); win.focus();
      }
    };
    const toggleMin = () => {
      if (saved) toggleMax();
      const on = el.classList.toggle('is-min');
      setLabel(minBtn, on ? t('Restore') : t('Minimize'));
      layoutMinimized(); win.focus();
    };
    closeBtn.onclick = () => win.close();
    minBtn.onclick = toggleMin;
    maxBtn.onclick = () => (el.classList.contains('is-min') ? toggleMin() : toggleMax());
    el.addEventListener('pointerdown', () => { if (!el.classList.contains('is-focused')) win.focus(); });
    // Escape: leave full screen first, close the window on the next press
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.stopPropagation();
      if (el.classList.contains('is-max')) toggleMax(); else win.close();
    });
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
        remember();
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
          remember();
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

  /** An image as an SVG, so it zooms and pans like a plot (pixels stay sharp when magnified). */
  function imageSvg(o: ImgOut): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg') as SVGSVGElement;
    svg.setAttribute('viewBox', `0 0 ${o.w} ${o.h}`);
    const img = document.createElementNS(ns, 'image');
    img.setAttribute('width', String(o.w)); img.setAttribute('height', String(o.h));
    img.setAttribute('href', rgbToDataUrl(o.w, o.h, o.rgb));
    img.setAttribute('style', 'image-rendering: pixelated');
    svg.append(img);
    return svg;
  }
  function draw(key: string, win: Win, o: FigOut) {
    const svg = o.k === 'img' ? imageSvg(o) : renderPlot(o.spec);
    svg.removeAttribute('height');
    svg.classList.add('mlfw-svg');
    svg.setAttribute('aria-label', o.k === 'img' ? `${titleOf(o.fig)} - ${o.w}×${o.h}` : `${titleOf(o.fig)}${o.spec.axes?.[0]?.title ? ' - ' + o.spec.axes[0].title : ''}`);
    svg.setAttribute('role', 'img');
    win.body.replaceChildren(svg as unknown as Node);
    const zoom = enableZoom(svg, (z) => { const u = plotUi.get(key); if (u) u.reset.disabled = !z; });
    plots.set(key, { svg, o, zoom });
    const u = plotUi.get(key);
    if (u) u.reset.disabled = true; // a redraw starts from the whole figure
  }

  /** The figure as a PNG of the whole picture, whatever the current zoom is. */
  function figurePng(key: string): Promise<Blob> | null {
    const p = plots.get(key);
    if (!p) return null;
    if (p.o.k === 'img') return toBlob(rgbToCanvas(p.o.w, p.o.h, p.o.rgb), 'image/png'); // the pixels themselves, whatever the zoom
    const cur = p.svg.getAttribute('viewBox')!;
    p.svg.setAttribute('viewBox', p.zoom.full);
    try { return plotToPng(p.svg); } finally { p.svg.setAttribute('viewBox', cur); } // plotToPng reads the svg before its first await
  }

  function open(cellId: number, o: FigOut, focus: boolean) {
    const key = keyOf(cellId, o.fig);
    let win = wins.get(key);
    if (!win) {
      const vb = o.k === 'img' ? [0, 0, o.w, o.h] : renderPlot(o.spec).getAttribute('viewBox')!.split(' ').map(Number);
      const w = Math.min(vb[2] + 2, 760), hgt = Math.round((w * vb[3]) / vb[2]) + 74;
      win = makeWindow(key, titleOf(o.fig), { w, h: hgt });
      const self = win;
      const status = h('span', { class: 'mlfw-status', role: 'status', 'aria-live': 'polite' });
      let statusTimer: ReturnType<typeof setTimeout> | undefined;
      const say = (m: string) => { status.textContent = m; clearTimeout(statusTimer); statusTimer = setTimeout(() => { status.textContent = ''; }, 2500); };
      const act = (label: string, fn: () => void | Promise<void>, extra: Record<string, string> = {}) => {
        const b = h('button', { type: 'button', class: 'mlfw-act', ...extra }, label);
        b.onclick = () => { void Promise.resolve(fn()).catch(() => say(t('Failed'))); };
        return b;
      };
      const reset = act(t('Reset zoom'), () => plots.get(key)?.zoom.reset(), { title: t('Reset zoom') + ' (0)' });
      reset.disabled = true;
      plotUi.set(key, { reset });
      const copyOk = typeof (window as any).ClipboardItem === 'function' && !!navigator.clipboard?.write;
      const copy = act(t('Copy image'), async () => {
        if (!copyOk) { say(t('Copying images is not supported by this browser')); return; }
        const png = figurePng(key); if (!png) return;
        await navigator.clipboard.write([new (window as any).ClipboardItem({ 'image/png': png })]);
        say(t('Image copied'));
      });
      if (!copyOk) { copy.setAttribute('aria-disabled', 'true'); copy.title = t('Copying images is not supported by this browser'); }
      const save = act(t('Save PNG'), async () => { const png = figurePng(key); if (png) download(`figure${o.fig}.png`, await png); });
      const hint = h('span', { class: 'mlfw-meta mlfw-hint' }, t('Scroll to zoom, drag to pan'));
      const tools = h('div', { class: 'mlfw-tools', role: 'toolbar', 'aria-label': t('Figure tools') }, hint, reset, copy, save);
      self.foot.append(tools, status);
      self.el.addEventListener('keydown', (e) => {
        if (e.target instanceof HTMLButtonElement || e.ctrlKey || e.metaKey || e.altKey) return;
        const p = plots.get(key); if (!p) return;
        if (e.key === '+' || e.key === '=') { e.preventDefault(); p.zoom.zoomBy(0.8); }
        else if (e.key === '-' || e.key === '_') { e.preventDefault(); p.zoom.zoomBy(1.25); }
        else if (e.key === '0') { e.preventDefault(); p.zoom.reset(); }
      });
      self.onClose = () => { plots.delete(key); plotUi.delete(key); clearTimeout(statusTimer); };
      win.el.classList.add('is-plot');
    } else if (focus) win.focus();
    draw(key, win, o);
    if (focus && win.el.classList.contains('is-min')) win.el.classList.remove('is-min');
  }

  function showVideo(v: VideoInfo | null) {
    if (!v) { if (video) { video.by = 'host'; video.win.close(); } return; }
    if (video && wins.get('video') === video.win) {
      video.info = v;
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
    const rec = { win, el, info: v, by: 'user' as 'host' | 'user' | 'off' };
    // MATLAB-style preview readout: timestamp and measured frame rate over the picture
    const stampEl = h('span', { class: 'mlfw-stamp' }), fpsEl = h('span', { class: 'mlfw-fps' });
    win.body.append(h('div', { class: 'mlfw-hud', 'aria-hidden': 'true' }, stampEl, fpsEl));
    let frames = 0, lastMs = Date.now(), lastTotal = 0;
    const rvfc = (el as any).requestVideoFrameCallback ? ((cb: () => void) => (el as any).requestVideoFrameCallback(cb)) : null;
    let alive = true;
    const onFrame = () => { frames++; if (alive && rvfc) rvfc(onFrame); };
    if (rvfc) rvfc(onFrame);
    const hud = () => {
      const now = Date.now(), dt = Math.max(0.001, (now - lastMs) / 1000);
      lastMs = now;
      let fps: number | null = null;
      if (rvfc) fps = el.paused ? 0 : frames / dt;
      else { const q = (el as any).getVideoPlaybackQuality?.(); if (q) { fps = el.paused ? 0 : (q.totalVideoFrames - lastTotal) / dt; lastTotal = q.totalVideoFrames; } }
      frames = 0;
      stampEl.textContent = previewStamp(new Date(now));
      fpsEl.textContent = fps == null ? '' : `${fps.toFixed(fps < 10 ? 1 : 0)} ${t('fps')}`;
    };
    hud();
    const hudTimer = setInterval(hud, 500);
    const res = h('span', { class: 'mlfw-meta' }, `${t('Resolution')}: ${v.w}×${v.h}`);
    const toggle = h('button', { type: 'button', class: 'mlfw-act' }, t('Stop Preview'));
    toggle.onclick = () => {
      if (el.paused) { void el.play(); toggle.textContent = t('Stop Preview'); } else { el.pause(); toggle.textContent = t('Start Preview'); }
    };
    const off = h('button', { type: 'button', class: 'mlfw-act mlfw-off', title: t('Turn the camera off and close this window') }, t('Turn camera off'));
    off.onclick = () => { rec.by = 'off'; win.close(); };
    const mirror = h('button', { type: 'button', class: 'mlfw-act mlfw-mirror', 'aria-pressed': 'false', title: t('Flip the preview left to right') }, t('Mirror'));
    mirror.onclick = () => { const on = el.classList.toggle('is-mirrored'); mirror.setAttribute('aria-pressed', String(on)); };
    win.foot.append(res, toggle, mirror, off);
    win.onClose = () => {
      alive = false; clearInterval(hudTimer);
      el.srcObject = null;
      if (video === rec) video = null;
      if (rec.by !== 'host') rec.info.onClosed?.(rec.by);
    };
    video = rec;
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
    dispose() { if (video) video.by = 'host'; api.closeAll(); },
  };
  return api;
}
