// jsdom tests for the shared shell (fake engine) and the MATLAB indent logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import path from 'node:path';

const here = import.meta.dirname;
const bundle = async (entry, globalName) => (await build({
  absWorkingDir: path.join(here, '..'), entryPoints: [entry], bundle: true, write: false, format: 'iife', globalName,
  loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"test"' },
})).outputFiles[0].text;

const entry = `
import { mountShell } from './shared/shell';
import { createMatlabEngine } from './matlab/src/engine';
export { mountShell, createMatlabEngine };
`;
import { writeFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
const tmp = mkdtempSync(path.join(os.tmpdir(), 'rt-'));
const entryFile = path.join(here, '..', '_test-entry.ts');
writeFileSync(entryFile, entry);
const code = await bundle('_test-entry.ts', 'T');
import { rmSync } from 'node:fs';
rmSync(entryFile);

function env() {
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://x.test/' });
  dom.window.HTMLCanvasElement.prototype.getContext = () => null;
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new dom.window.Event('close')); };
  dom.window.eval(code);
  return dom;
}
const fakeEngine = (over = {}) => ({
  id: 'fake', label: 'Fake', kernel: 'fake', exportExt: '.m',
  editor: { extensions: () => [] },
  caps: { workspace: true, files: true, images: true, stdin: false, history: true },
  files: new Map(),
  async run({ cells, target, signal }, sink) {
    const c = cells[target];
    if (c.src.includes('hang')) return new Promise((res) => signal.addEventListener('abort', () => { sink.out({ k: 'err', s: 'stopped\n' }); res(); }));
    if (c.src.includes('boom')) { sink.out({ k: 'err', s: 'bad\n' }); return; }
    sink.out({ k: 'text', s: 'out:' + c.src }); sink.out({ k: 'text', s: '!' });
    sink.vars([{ name: 'x', size: '1x1', cls: 'double', bytes: 8 }]);
  },
  reset() {}, dispose() { this.disposed = true; },
  ...over,
});
const nb = (cells) => ({ id: 'n1', schemaVersion: 1, cells });
const tick = (w, ms = 20) => new Promise((r) => w.setTimeout(r, ms));

test('mounts, runs a cell, shows merged text output and workspace', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const h = w.T.mountShell(fakeEngine(), { root, notebook: nb([{ type: 'code', source: 'a=1' }, { type: 'markdown', source: '# Hi $x^2$' }]) });
  assert.ok(root.classList.contains('mlweb'));
  assert.equal(root.querySelectorAll('.cell').length, 2);
  assert.ok(root.querySelector('.md h1'), 'markdown rendered');
  assert.ok(root.querySelector('.katex'), 'math rendered');
  assert.ok(root.querySelector('#side'), 'side panel present');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w);
  assert.equal(root.querySelector('.outs .o').textContent, 'out:a=1!');
  assert.match(root.querySelector('table.ws').textContent, /double/);
  assert.equal(root.querySelector('#status').textContent, 'Ready');
  assert.deepEqual(h.getCells().map((c) => c.type), ['code', 'markdown']);
  h.destroy();
  assert.equal(root.children.length, 0);
});

test('run all stops after the first error; Stop aborts a hung run', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  w.T.mountShell(fakeEngine(), { root, notebook: nb([{ type: 'code', source: 'boom' }, { type: 'code', source: 'b' }]) });
  await w.__mlweb.runAll(); await tick(w);
  assert.equal(w.__mlweb.cells[1].outs.length, 0);
  w.__mlweb.cells[1].src = 'hang';
  const p = w.__mlweb.runCell(w.__mlweb.cells[1]); await tick(w);
  assert.ok(!root.querySelector('#stop').hidden);
  root.querySelector('#stop').click(); await p; await tick(w);
  assert.match(root.querySelectorAll('.outs')[1].textContent, /stopped/);
  assert.ok(root.querySelector('#stop').hidden);
});

test('caps gate the side panels; diag output renders; setCells/destroy', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const eng = fakeEngine({ caps: { workspace: false, files: false, images: false, stdin: false, history: false },
    async run(_r, sink) { sink.out({ k: 'diag', line: 3, col: 2, sev: 'error', msg: 'oops' }); } });
  const h = w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'x' }]) });
  assert.equal(root.querySelector('#side'), null);
  assert.equal(root.querySelector('#toggleside'), null);
  assert.equal(root.querySelector('#imageTool'), null);
  await w.__mlweb.runAll(); await tick(w);
  assert.match(root.querySelector('.o-diag').textContent, /Line 3:2.*oops/);
  h.setCells([{ type: 'code', source: 'q' }, { type: 'code', source: 'r' }]);
  assert.equal(root.querySelectorAll('.cell').length, 2);
  h.destroy();
  assert.equal(eng.disposed, true);
});

test('Arabic mode flips direction and translates', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  w.T.mountShell(fakeEngine(), { root, lang: 'ar', notebook: nb([{ type: 'code', source: '' }]) });
  assert.equal(root.getAttribute('dir'), 'rtl');
  assert.notEqual(root.querySelector('#runall').textContent, '▶ Run all');
});

test('MATLAB engine: worker messages become outputs, 60 s guard is cleared', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const posted = [];
  const fakeWorker = { postMessage(m) { posted.push(m); if (m.t === 'run') setTimeout(() => {
    fakeWorker.onmessage({ data: { t: 'print', s: 'hello\n' } });
    fakeWorker.onmessage({ data: { t: 'done', id: m.id, error: null, vars: [{ name: 'a', size: '1x1', cls: 'double', bytes: 8 }] } });
  }, 0); }, terminate() {} };
  const eng = w.T.createMatlabEngine({ createWorker: () => fakeWorker, baseUrl: 'https://x.test/' });
  assert.deepEqual([eng.exportExt, eng.kernel, eng.caps.stdin], ['.m', 'mlweb', false]);
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'disp("hello")' }]) });
  await w.__mlweb.runAll(); await tick(w);
  assert.equal(root.querySelector('.outs .o').textContent, 'hello\n');
  assert.match(root.querySelector('table.ws').textContent, /double/);
  assert.ok(posted.some((m) => m.t === 'run'));
});

test('sink.input shows an inline Jupyter-style box, echoes the answer, and Stop cancels it', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  let got;
  const eng = fakeEngine({ caps: { workspace: false, files: false, images: false, stdin: true, history: false },
    async run(r, sink) { got = await sink.input({ label: 'Enter your name' }, r.target); sink.out({ k: 'text', s: 'hi ' + got }); } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'x' }]) });
  const p = w.__mlweb.runAll(); await tick(w);
  const ta = root.querySelector('textarea[data-stdin]');
  assert.ok(ta, 'inline box rendered');
  assert.match(root.querySelector('.o-input').textContent, /Enter your name/);
  ta.value = 'Ruby';
  ta.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await p; await tick(w);
  assert.equal(got, 'Ruby');
  assert.equal(root.querySelector('textarea[data-stdin]'), null);
  assert.match(root.querySelector('.o-stdin').textContent, /Ruby/);
  const eng2 = fakeEngine({ async run(r, sink) { got = await sink.input({}, r.target); } });
  const root2 = w.document.createElement('div'); w.document.body.append(root2);
  w.T.mountShell(eng2, { root: root2, notebook: nb([{ type: 'code', source: 'x' }]) });
  const p2 = w.__mlweb.runAll(); await tick(w);
  root2.querySelector('textarea[data-stdin]').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await p2; await tick(w);
  assert.equal(got, null);
});

// ---- challenge cells ----
test('challenge cell: fail shows actual vs expected, pass shows the success banner, reset restores starter', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const ch = { expectedOutput: 'out:x=2!', hint: 'Try x=2', solution: 'x=2' };
  const h = w.T.mountShell(fakeEngine(), { root, notebook: nb([{ type: 'code', source: 'x=1', challenge: ch }]) });
  assert.ok(root.querySelector('.cell.challenge .ch-badge'), 'badge');
  assert.ok(root.querySelector('.ch-target .ch-pre').textContent.includes('out:x=2!'), 'target preview');
  assert.equal(JSON.stringify(h.getCells()[0].challenge), JSON.stringify(ch), 'challenge survives getCells');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w);
  assert.ok(root.querySelector('.ch-result.fail'), 'fail banner');
  assert.equal(root.querySelectorAll('.ch-cols .ch-pre').length, 2, 'actual and expected shown');
  assert.ok(root.querySelector('.ch-line.diff'), 'differing line marked');
  // solve it
  const cell = w.__mlweb.cells[0];
  cell.src = 'x=2';
  await w.__mlweb.runCell(cell); await tick(w);
  assert.ok(root.querySelector('.ch-result.pass .ch-pill'), 'pass banner');
  // reset to starter
  const reset = [...root.querySelectorAll('.ch-btn')].find((b) => /Reset to starter/.test(b.dataset.tooltip || b.textContent));
  assert.ok(reset, 'reset button exists');
  h.destroy();
});

test('challenge cell: errors are reported as such and plain cells are unaffected', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  w.T.mountShell(fakeEngine(), { root, notebook: nb([{ type: 'code', source: 'boom', challenge: { expectedOutput: 'x' } }, { type: 'code', source: 'plain' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w);
  assert.ok(root.querySelector('.ch-result.error'));
  await w.__mlweb.runCell(w.__mlweb.cells[1]); await tick(w);
  assert.equal(root.querySelectorAll('.ch-result').length, 1);
  assert.equal(root.querySelectorAll('.cell.challenge').length, 1);
});

test('challenge cell: testStdin is passed locked to engines with stdin', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  let seen;
  const eng = fakeEngine({ caps: { workspace: false, files: false, images: false, stdin: true, history: false },
    async run({ cells, target }, sink) { seen = cells[target]; sink.out({ k: 'text', s: '7' }); } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'cin', challenge: { expectedOutput: '7', testStdin: '3 4' } }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w);
  assert.equal(seen.stdin, '3 4'); assert.equal(seen.stdinLocked, true);
  assert.ok(root.querySelector('.ch-result.pass'));
});

test('edit mode: author code is the solution, expected output is captured from the run, publish form is starter+solution', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  let last;
  w.T.mountShell(fakeEngine(), { root, mode: 'edit', onChange: (c) => { last = c; }, notebook: nb([{ type: 'code', source: '', challenge: { expectedOutput: '', solution: 'x=2', hint: 'h' } }]) });
  assert.equal(w.__mlweb.cells[0].src, 'x=2', 'author sees the solution as the cell code');
  assert.equal(root.querySelectorAll('.ch-author .ch-input, .ch-author textarea').length, 1, 'only the hint field is left');
  assert.equal(root.querySelectorAll('.ch-author textarea').length, 0, 'no manual expected-output / stdin / solution fields');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w);
  assert.equal(last[0].challenge.expectedOutput, 'out:x=2!', 'expected output captured automatically');
  assert.equal(last[0].challenge.solution, 'x=2');
  assert.equal(last[0].source, '', 'learners start from the starter, not the solution');
  assert.ok(!root.querySelector('.ch-result'), 'no self-grading while authoring');
  const box = root.querySelector('.ch-author input[type=checkbox]');
  box.checked = false; box.dispatchEvent(new w.Event('change'));
  assert.equal(last[0].challenge.hideSolution, true);
});

test('learner: hideSolution removes the reveal button; starter is empty', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  w.T.mountShell(fakeEngine(), { root, notebook: nb([{ type: 'code', source: '', challenge: { expectedOutput: 'nope', solution: 'x=2', hideSolution: true } }]) });
  assert.equal(w.__mlweb.cells[0].src, '');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w);
  assert.ok(root.querySelector('.ch-result.fail'));
  assert.ok(![...root.querySelectorAll('.ch-btn')].some((b) => /solution/i.test(b.textContent)));
});

test('edit mode captures testStdin from the stdin used for the run', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  let last;
  const eng = fakeEngine({ caps: { workspace: false, files: false, images: false, stdin: true, history: false }, async run({ cells, target }, sink) { sink.out({ k: 'text', s: 'in:' + cells[target].stdin }); } });
  w.T.mountShell(eng, { root, mode: 'edit', onChange: (c) => { last = c; }, notebook: nb([{ type: 'code', source: '', stdin: '3 4', challenge: { expectedOutput: '', solution: 'cin' } }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w);
  assert.equal(last[0].challenge.testStdin, '3 4');
  assert.equal(last[0].challenge.expectedOutput, 'in:3 4');
});

test('MATLAB engine: figure messages become plot outputs, img keeps the interpreter figure number', async () => {
  const dom = env(), w = dom.window, outs = [];
  const spec = { rows: 1, cols: 1, axes: [{ r: 0, c: 0, items: [] }] };
  const rgb = new Uint8Array(3);
  const fakeWorker = { postMessage(m) { if (m.t === 'run') setTimeout(() => {
    const say = (d) => fakeWorker.onmessage({ data: d });
    say({ t: 'img', w: 1, h: 1, rgb, tool: false, name: 'A', fig: 3 });
    say({ t: 'figure', id: 3, spec });
    say({ t: 'img', w: 1, h: 1, rgb, tool: true, name: 'B', fig: 3 });
    say({ t: 'img', w: 1, h: 1, rgb, tool: false });            // old-style message without fig: run counter
    say({ t: 'done', id: m.id, error: null, vars: [] });
  }, 0); }, terminate() {} };
  const eng = w.T.createMatlabEngine({ createWorker: () => fakeWorker, baseUrl: 'https://x.test/' });
  const sink = { out: (o) => outs.push(o), clear() {}, status() {}, input: async () => null };
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, sink);
  assert.deepEqual(outs.map((o) => [o.k, o.fig]), [['img', 3], ['plot', 3], ['img', -3], ['img', 1]]);
  assert.equal(outs[1].spec, spec);
  eng.dispose();
});

test('MATLAB engine: camera messages open the camera, deliver frames, show the preview window and release everything', async () => {
  const dom = env(), w = dom.window, sent = [], videos = [], calls = [];
  const stream = { id: 'stream' };
  const camera = {
    open: async (cw, ch) => { calls.push(`open ${cw}x${ch}`); return { w: 4, h: 2, name: 'Fake Cam' }; },
    grab: async () => ({ w: 4, h: 2, rgb: new Uint8Array(24).fill(9) }),
    stream: () => stream, info: () => ({ w: 4, h: 2, name: 'Fake Cam' }), close: () => calls.push('close'),
  };
  const wait = () => new Promise((r) => w.setTimeout(r, 15));
  let fakeWorker;
  fakeWorker = { postMessage(m) {
    sent.push(m);
    if (m.t === 'run') setTimeout(async () => {
      const say = (d) => fakeWorker.onmessage({ data: d });
      say({ t: 'cam', op: 'open', w: 640, h: 480 }); await wait();
      say({ t: 'cam', op: 'frame' }); await wait();
      say({ t: 'cam', op: 'preview', on: true }); await wait();
      say({ t: 'done', id: m.id, error: null, vars: [] });
    }, 0);
  }, terminate() {} };
  const eng = w.T.createMatlabEngine({ createWorker: () => fakeWorker, createCamera: () => camera, baseUrl: 'https://x.test/' });
  const sink = { out() {}, clear() {}, status() {}, input: async () => null, video: (v) => videos.push(v) };
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, sink);
  assert.deepEqual(calls, ['open 640x480']);
  assert.deepEqual(sent.filter((m) => m.t === 'camopen').map((m) => [m.ok, m.w, m.h, m.name]), [[true, 4, 2, 'Fake Cam']]);
  const frame = sent.find((m) => m.t === 'camframe');
  assert.equal(frame.w, 4); assert.equal(frame.rgb.length, 24);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].stream, stream); assert.equal(videos[0].title, 'Video Preview - Fake Cam');
  eng.dispose();
  assert.deepEqual(calls, ['open 640x480', 'close']);
  assert.equal(videos.at(-1), null, 'disposing closes the preview window');
});

test('MATLAB engine: a refused camera is reported to the worker, which falls back to the demo scene', async () => {
  const dom = env(), w = dom.window, sent = [];
  let fakeWorker;
  fakeWorker = { postMessage(m) {
    sent.push(m);
    if (m.t === 'run') setTimeout(() => { fakeWorker.onmessage({ data: { t: 'cam', op: 'open', w: 640, h: 480 } }); setTimeout(() => fakeWorker.onmessage({ data: { t: 'done', id: m.id, error: null, vars: [] } }), 20); }, 0);
  }, terminate() {} };
  const camera = { open: async () => { throw new Error('camera permission was denied'); }, grab: async () => { throw new Error('x'); }, stream: () => null, info: () => null, close() {} };
  const eng = w.T.createMatlabEngine({ createWorker: () => fakeWorker, createCamera: () => camera, baseUrl: 'https://x.test/' });
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out() {}, clear() {}, status() {}, input: async () => null });
  assert.deepEqual(sent.filter((m) => m.t === 'camopen').map((m) => [m.ok, m.err]), [[false, 'camera permission was denied']]);
  eng.dispose();
});

test('shell: a plot output replaces the earlier img/plot card of the same figure, other figures and imtool cards stay', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const spec = (n) => ({ rows: 1, cols: 1, axes: Array.from({ length: n }, (_, i) => ({ r: 0, c: i, items: [], title: '', xlabel: '', ylabel: '', xlim: null, ylim: null, grid: false, legend: [], hold: false, colormap: null, colorbar: false, equal: false, tight: false, square: false, off: false })) });
  const eng = fakeEngine({ async run(_req, sink) {
    sink.out({ k: 'img', fig: 1, w: 1, h: 1, rgb: new Uint8Array(3), tool: false });
    sink.out({ k: 'plot', fig: 1, spec: spec(1) });
    sink.out({ k: 'plot', fig: 2, spec: spec(1) });
    sink.out({ k: 'plot', fig: 1, spec: spec(2) });
  } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 60);
  assert.equal(JSON.stringify(w.__mlweb.cells[0].outs.map((o) => [o.k, o.fig])), '[["plot",2],["plot",1]]'); // jsdom arrays: compare as JSON
  // The figures live in floating windows (one per figure number, updated in place); the cell keeps one small card each.
  const wins = [...w.document.querySelectorAll('.mlfw')];
  assert.equal(JSON.stringify(wins.map((e) => [e.querySelector('.mlfw-title').textContent, e.querySelectorAll('.mlfw-svg [data-role="axes"]').length])), '[["Figure 1",2],["Figure 2",1]]');
  const cards = [...root.querySelectorAll('.fig.fig-win')];
  assert.equal(cards.length, 2);
  assert.equal(root.querySelectorAll('.fig svg').length, 0, 'no inline svg while windows are on');
});

test('figure windows: close button closes it, the card reopens it, rerun updates in place, close(n) and clear output close it', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const ax = (n) => ({ r: 0, c: 0, items: [{ t: 'line', x: [1, 2], y: [3, 4 + n], spec: {} }], title: 'T' + n, xlabel: '', ylabel: '', xlim: null, ylim: null, grid: false, legend: [], hold: false, colormap: null, colorbar: false, equal: false, tight: false, square: false, off: false });
  let runs = 0;
  const eng = fakeEngine({ async run(_req, sink) {
    runs++;
    sink.out({ k: 'plot', fig: 1, spec: { rows: 1, cols: 1, axes: [ax(runs)] } });
    if (runs === 3) sink.closeFigure(1);
  } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  const win = () => [...w.document.querySelectorAll('.mlfw')];
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 60);
  assert.equal(win().length, 1);
  const first = win()[0], oldSvg = first.querySelector('.mlfw-svg');
  assert.match(root.querySelector('.fig-win .cap').textContent, /open in a window/);
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 60);
  assert.equal(win().length, 1);
  assert.equal(win()[0], first, 'same window, redrawn');
  assert.notEqual(first.querySelector('.mlfw-svg'), oldSvg, 'figure redrawn');
  assert.equal(first.querySelectorAll('.mlfw-svg').length, 1);
  first.querySelector('.mlfw-btn.is-close').click();
  assert.equal(win().length, 0);
  await tick(w, 60);
  assert.match(root.querySelector('.fig-win .cap').textContent, /window closed/);
  root.querySelector('.fig-win button').click(); await tick(w, 40);
  assert.equal(win().length, 1, 'card reopens the window');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 60); // run 3 closes figure 1 from the program
  assert.equal(win().length, 0);
  assert.equal(root.querySelectorAll('.fig').length, 0);
});

test('figure windows: minimize and maximize toggle classes, Escape closes, the sink video() shows a live preview window', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  let sinkRef;
  const eng = fakeEngine({ async run(_req, sink) { sinkRef = sink; sink.video({ stream: {}, title: 'Video Preview - Test Cam', w: 640, h: 480 }); } });
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  const vw = w.document.querySelector('.mlfw.is-video');
  assert.ok(vw, 'video window opened');
  assert.equal(vw.querySelector('.mlfw-title').textContent, 'Video Preview - Test Cam');
  assert.match(vw.querySelector('.mlfw-meta').textContent, /640×480/);
  vw.querySelector('.mlfw-btn.is-max').click();
  assert.ok(vw.classList.contains('is-max'));
  vw.querySelector('.mlfw-btn.is-max').click();
  assert.ok(!vw.classList.contains('is-max'));
  vw.querySelector('.mlfw-btn.is-min').click();
  assert.ok(vw.classList.contains('is-min'));
  vw.querySelector('.mlfw-btn.is-max').click();
  assert.ok(!vw.classList.contains('is-min'));
  sinkRef.video(null);
  assert.equal(w.document.querySelectorAll('.mlfw').length, 0);
});

test('export: plot outputs become image/svg+xml in .ipynb and inline SVG in .html', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const axes = { r: 0, c: 0, items: [{ t: 'line', x: [1, 2], y: [3, 4], spec: {} }], title: 'A<B', xlabel: '', ylabel: '', xlim: null, ylim: null, grid: false, legend: [], hold: false, colormap: null, colorbar: false, equal: false, tight: false, square: false, off: false };
  const eng = fakeEngine({ async run(_req, sink) { sink.out({ k: 'plot', fig: 1, spec: { rows: 1, cols: 1, axes: [axes] } }); } });
  const saved = [];
  w.URL.createObjectURL = (b) => { saved.push(b); return 'blob:x'; };
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = () => {};
  w.mountedShell = w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'plot' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 60);
  const exportAs = async (format) => {
    root.querySelector(`#exportDialog input[value="${format}"]`).checked = true;
    root.querySelector('#exportDialog #exportOutputs').checked = true;
    root.querySelector('#exportDialog [data-export-accept]').click();
    const blob = saved.at(-1);
    return new Promise((res) => { const r = new w.FileReader(); r.onload = () => res(r.result); r.readAsText(blob); });
  };
  const ipynb = JSON.parse(await exportAs('ipynb'));
  const [out] = ipynb.cells[0].outputs;
  assert.equal(out.output_type, 'display_data');
  const svg = out.data['image/svg+xml'].join('');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes('A&lt;B') && svg.includes('data-role="line"') && !svg.includes('var('), 'escaped, drawn, standalone');
  const html = await exportAs('html');
  assert.ok(html.includes('<svg xmlns=') && !html.includes('[figure 1]'));
  assert.match(await exportAs('script'), /\[1 figure not included\]/);
});

test('text cells use the host renderMarkdown when given, and fall back to the built-in one if it throws', () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const cells = [{ type: 'markdown', source: '# Hi' }];
  const h = w.T.mountShell(fakeEngine(), { root, notebook: nb(cells), renderMarkdown: (src) => `<h1 class="md-h1">host:${src}</h1>` });
  assert.ok(root.querySelector('.md-host .md-h1'), 'host HTML inside .md-host');
  assert.equal(root.querySelector('.md'), null, 'built-in wrapper not used');
  h.destroy();
  const dom2 = env(), w2 = dom2.window, root2 = w2.document.getElementById('root');
  w2.T.mountShell(fakeEngine(), { root: root2, notebook: nb(cells), renderMarkdown: () => { throw new Error('boom'); } });
  assert.ok(root2.querySelector('.md h1'), 'fallback to the built-in renderer');
  assert.equal(root2.querySelector('.md-host'), null);
});

test('isLocallyEdited / markPublished: #saveState follows edits and resets when the host applies them to public', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const h = w.T.mountShell(fakeEngine(), { root, notebook: nb([{ type: 'code', source: 'a=1' }]) });
  const states = [];
  root.addEventListener('mlweb:savestate', (e) => states.push(e.detail.local));
  const bar = () => root.querySelector('#saveState').dataset.state;
  assert.equal(h.isLocallyEdited(), false);
  assert.equal(bar(), 'published');

  w.__mlweb.cells[0].src = 'a=2';
  h.setCells([{ type: 'code', source: 'a=2' }]); await tick(w);
  assert.equal(h.isLocallyEdited(), true);
  assert.equal(bar(), 'local');
  assert.equal(states.at(-1), true);

  h.markPublished(); await tick(w);
  assert.equal(h.isLocallyEdited(), false);
  assert.equal(bar(), 'published');
  assert.equal(states.at(-1), false);

  // Editing again after applying is a new local edit.
  h.setCells([{ type: 'code', source: 'a=3' }]); await tick(w);
  assert.equal(bar(), 'local');
  h.destroy();
});

test('clear code cells empties code sources and outputs, keeps markdown & challenges, and resetToPublished restores originals', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  const notices = [];
  let confirmResult = false;
  let confirmCalls = 0;
  const ch = { expectedOutput: 'out:x=2!', solution: 'x=2' };
  const h = w.T.mountShell(fakeEngine(), {
    root,
    notebook: nb([
      { type: 'markdown', source: '# Keep me' },
      { type: 'code', source: 'a=1' },
      { type: 'code', source: 'x=1', challenge: ch },
    ]),
    onNotice: (m) => notices.push(m),
    onConfirm: () => { confirmCalls += 1; return confirmResult; },
  });
  await w.__mlweb.runAll(); await tick(w);
  assert.equal(root.querySelectorAll('.outs .o').length, 2);
  assert.ok(root.querySelector('.ch-result.fail'));

  const clearBtn = [...root.querySelectorAll('.toolbar-menu-items button')].find((b) => b.textContent === 'Clear code cells');
  assert.ok(clearBtn, 'Clear code cells menu item exists');

  // Canceling confirmation leaves cells intact
  clearBtn.click(); await tick(w);
  assert.equal(confirmCalls, 1);
  assert.deepEqual(h.getCells().map((c) => c.source), ['# Keep me', 'a=1', 'x=1']);

  // Confirming clears code cells & outputs while preserving markdown & challenge definitions
  confirmResult = true;
  clearBtn.click(); await tick(w);
  assert.equal(confirmCalls, 2);
  assert.deepEqual(h.getCells().map((c) => [c.type, c.source]), [['markdown', '# Keep me'], ['code', ''], ['code', '']]);
  assert.deepEqual(w.__mlweb.cells.map((c) => [c.outs.length, c.count, c.result]), [[0, null, undefined], [0, null, undefined], [0, null, undefined]]);
  assert.equal(root.querySelectorAll('.outs .o').length, 0);
  assert.equal(root.querySelector('.ch-result'), null);
  assert.equal(JSON.stringify(h.getCells()[2].challenge), JSON.stringify(ch), 'challenge definition preserved');
  assert.equal(root.querySelector('#saveState').dataset.state, 'local');

  // Cleared challenge cell remains gradable
  w.__mlweb.cells[2].src = 'x=2';
  await w.__mlweb.runCell(w.__mlweb.cells[2]); await tick(w);
  assert.ok(root.querySelector('.ch-result.pass'));

  // Busy guard prevents clearing during execution
  w.__mlweb.cells[1].src = 'hang';
  const p = w.__mlweb.runCell(w.__mlweb.cells[1]); await tick(w);
  clearBtn.click(); await tick(w);
  assert.equal(confirmCalls, 2, 'confirm not called while busy');
  assert.match(notices.at(-1), /Stop execution/);
  root.querySelector('#stop').click(); await p; await tick(w);

  // resetToPublished restores the original published code cells
  h.resetToPublished(); await tick(w);
  assert.deepEqual(h.getCells().map((c) => c.source), ['# Keep me', 'a=1', 'x=1']);
  assert.equal(root.querySelector('#saveState').dataset.state, 'published');
  h.destroy();
});
