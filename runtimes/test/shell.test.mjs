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
import { createCamera, listCameras } from './shared/camera';
import { createVideoSource, createFramePlayer, createRecorder, isVideoFile } from './shared/video-file';
export { mountShell, createMatlabEngine, createCamera, listCameras, createVideoSource, createFramePlayer, createRecorder, isVideoFile };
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

// ---------------- camera lifecycle (group 1) ----------------
/** A fake worker that plays `script(say, wait, m)` when it gets the `run` message, and records everything the engine sends. */
function scriptedWorker(sent, script) {
  const wk = { postMessage(m) {
    sent.push(m);
    if (m.t === 'run') setTimeout(() => script((d) => wk.onmessage({ data: d }), m), 0);
  }, terminate() {} };
  return wk;
}
const nap = (w, ms = 15) => new Promise((r) => w.setTimeout(r, ms));
function fakeCam(calls, stream = { id: 's' }) {
  const cam = { open: async () => ({ w: 4, h: 2, name: 'Fake Cam' }), grab: async () => ({ w: 4, h: 2, rgb: new Uint8Array(24) }), stream: () => stream, info: () => ({ w: 4, h: 2, name: 'Fake Cam' }), close: () => calls.push('close'), dispose: () => calls.push('dispose') };
  return cam;
}

test('camera: closing the preview while no run is active turns the camera off and tells the worker', async () => {
  const dom = env(), w = dom.window, sent = [], videos = [], calls = [];
  const wk = scriptedWorker(sent, async (say, m) => { say({ t: 'cam', op: 'open', w: 640, h: 480 }); await nap(w); say({ t: 'cam', op: 'preview', on: true }); await nap(w); say({ t: 'done', id: m.id, error: null, vars: [] }); });
  const eng = w.T.createMatlabEngine({ createWorker: () => wk, createCamera: () => fakeCam(calls), baseUrl: 'https://x.test/' });
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out() {}, clear() {}, status() {}, input: async () => null, video: (v) => videos.push(v) });
  assert.deepEqual(calls, [], 'the preview window is still open at the end of the run: the camera stays on');
  assert.equal(sent.filter((m) => m.t === 'camoff').length, 0);
  videos[0].onClosed('user');
  assert.deepEqual(calls, ['close']);
  assert.equal(sent.filter((m) => m.t === 'camoff').length, 1, 'the worker learns the camera is off');
  eng.dispose();
});

test('camera: closing the preview during a run stops the run and releases the camera', async () => {
  const dom = env(), w = dom.window, sent = [], videos = [], calls = [];
  const wk = scriptedWorker(sent, async (say, m) => {
    say({ t: 'cam', op: 'open', w: 640, h: 480 }); await nap(w);
    say({ t: 'cam', op: 'preview', on: true }); await nap(w);
    videos[0].onClosed('user'); await nap(w);
    calls.push('still-running'); // the program goes on using the camera
    say({ t: 'cam', op: 'frame' }); await nap(w);
    say({ t: 'done', id: m.id, error: null, vars: [] });
  });
  const eng = w.T.createMatlabEngine({ createWorker: () => wk, createCamera: () => fakeCam(calls), baseUrl: 'https://x.test/' });
  const outs = [];
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out: (o) => outs.push(o), clear() {}, status() {}, input: async () => null, video: (v) => videos.push(v) });
  assert.equal(calls[0], 'close', 'the camera is released as soon as the preview window is closed');
  assert.ok(outs.some((o) => /preview was closed/.test(o.s)), 'the learner is told why the run stopped');
  eng.dispose();
});

test('camera: Turn camera off releases at once, even while a run is active; closepreview alone does not release', async () => {
  const dom = env(), w = dom.window, sent = [], videos = [], calls = [];
  const wk = scriptedWorker(sent, async (say, m) => {
    say({ t: 'cam', op: 'open', w: 640, h: 480 }); await nap(w);
    say({ t: 'cam', op: 'preview', on: true }); await nap(w);
    say({ t: 'cam', op: 'preview', on: false }); await nap(w); // closepreview(cam)
    calls.push('after-closepreview');
    say({ t: 'cam', op: 'preview', on: true }); await nap(w);
    videos[2].onClosed('off'); await nap(w); // videos[1] is the null of closepreview
    calls.push('after-off');
    say({ t: 'done', id: m.id, error: null, vars: [] });
  });
  const eng = w.T.createMatlabEngine({ createWorker: () => wk, createCamera: () => fakeCam(calls), baseUrl: 'https://x.test/' });
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out() {}, clear() {}, status() {}, input: async () => null, video: (v) => videos.push(v) });
  assert.deepEqual(calls, ['after-closepreview', 'close', 'after-off'], 'closepreview keeps the camera; Turn camera off closes it immediately');
  assert.equal(sent.filter((m) => m.t === 'camoff').length, 1);
  eng.dispose();
});

test('camera: a device that ends by itself (unplugged, page hidden) turns everything off; a later webcam call opens a fresh service', async () => {
  const dom = env(), w = dom.window, sent = [], videos = [], calls = [], made = [];
  const wk = scriptedWorker(sent, async (say, m) => {
    say({ t: 'cam', op: 'open', w: 640, h: 480 }); await nap(w);
    say({ t: 'cam', op: 'preview', on: true }); await nap(w);
    made[0].onEnded(); await nap(w);
    say({ t: 'cam', op: 'open', w: 640, h: 480 }); await nap(w);
    say({ t: 'done', id: m.id, error: null, vars: [] });
  });
  const eng = w.T.createMatlabEngine({ createWorker: () => wk, createCamera: () => { const c = fakeCam(calls); made.push(c); return c; }, baseUrl: 'https://x.test/' });
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out() {}, clear() {}, status() {}, input: async () => null, video: (v) => videos.push(v) });
  assert.equal(videos[1], null, 'the preview window closes');
  assert.equal(sent.filter((m) => m.t === 'camoff').length, 1);
  assert.equal(made.length, 2, 'the second webcam call built a new camera service');
  eng.dispose();
  assert.ok(calls.filter((c) => c === 'close').length >= 1, 'the camera opened by the second call is released when the run ends (no preview open)');
});

test('figure windows: the preview has a Turn camera off button; learner closes call onClosed, program and shell closes do not', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const seen = [];
  let sinkRef;
  const eng = fakeEngine({ async run(_req, sink) { sinkRef = sink; sink.video({ stream: {}, title: 'Video Preview - T', w: 640, h: 480, onClosed: (by) => seen.push(by) }); } });
  const handle = w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  const vw = () => w.document.querySelector('.mlfw.is-video');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  const off = vw().querySelector('.mlfw-off');
  assert.ok(off, 'Turn camera off button'); assert.equal(off.textContent, 'Turn camera off');
  off.click();
  assert.equal(vw(), null); assert.deepEqual(seen, ['off']);
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  vw().querySelector('.mlfw-btn.is-close').click();
  assert.deepEqual(seen, ['off', 'user']);
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  vw().dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.deepEqual(seen, ['off', 'user', 'user'], 'Escape is a learner close');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  sinkRef.video(null);
  assert.equal(vw(), null); assert.equal(seen.length, 3, 'closepreview from the program is not a learner close');
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  handle.destroy();
  assert.equal(seen.length, 3, 'destroying the shell does not report a close either');
});

test('toolbar: Close all figures closes every figure window (and the preview) but the cards stay and can reopen them', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const ax = { r: 0, c: 0, items: [{ t: 'line', x: [1, 2], y: [3, 4], spec: {} }], title: 'T', xlabel: '', ylabel: '', xlim: null, ylim: null, grid: false, legend: [], hold: false, colormap: null, colorbar: false, equal: false, tight: false };
  const closed = [];
  const eng = fakeEngine({ async run(_req, sink) {
    sink.out({ k: 'plot', fig: 1, spec: { rows: 1, cols: 1, axes: [ax] } });
    sink.out({ k: 'plot', fig: 2, spec: { rows: 1, cols: 1, axes: [ax] } });
    sink.video({ stream: {}, title: 'Video Preview - T', w: 640, h: 480, onClosed: (by) => closed.push(by) });
  } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 60);
  assert.equal(w.document.querySelectorAll('.mlfw').length, 3);
  const item = [...root.querySelectorAll('.toolbar-menu-items button')].find((b) => b.textContent === 'Close all figures');
  assert.ok(item, 'menu item exists');
  item.click(); await tick(w, 60);
  assert.equal(w.document.querySelectorAll('.mlfw').length, 0);
  assert.deepEqual(closed, ['user'], 'the preview counts as a learner close, so an idle camera turns off');
  const cards = [...root.querySelectorAll('.fig-win')];
  assert.equal(cards.length, 2); assert.ok(cards.every((c) => /window closed/.test(c.textContent)));
  assert.equal(w.__mlweb.cells[0].outs.length, 2, 'outputs are kept');
  cards[0].querySelector('button').click(); await tick(w, 40);
  assert.equal(w.document.querySelectorAll('.mlfw.is-plot').length, 1, 'Show window brings one back');
});

test('camera service: pagehide, a device that ends and dispose turn the camera off and clean up the hidden <video>', async () => {
  const dom = env(), w = dom.window;
  Object.defineProperty(w.HTMLVideoElement.prototype, 'videoWidth', { get: () => 4 });
  Object.defineProperty(w.HTMLVideoElement.prototype, 'videoHeight', { get: () => 2 });
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const mk = () => {
    const tr = { stopped: 0, label: 'Fake', l: {}, stop() { tr.stopped++; }, addEventListener(n, f) { tr.l[n] = f; }, removeEventListener(n) { delete tr.l[n]; } };
    return { tr, media: { getTracks: () => [tr], getVideoTracks: () => [tr] } };
  };
  let cur = mk();
  Object.defineProperty(w.navigator, 'mediaDevices', { value: { getUserMedia: async () => (cur = mk()).media }, configurable: true });
  const svc = w.T.createCamera(); let ended = 0; svc.onEnded = () => ended++;
  await svc.open(4, 2);
  assert.equal(w.document.querySelectorAll('video').length, 1);
  w.dispatchEvent(new w.Event('pagehide'));
  assert.equal(cur.tr.stopped, 1, 'tracks stopped'); assert.equal(w.document.querySelectorAll('video').length, 0, 'hidden <video> removed'); assert.equal(ended, 1); assert.equal(svc.info(), null);
  w.dispatchEvent(new w.Event('pagehide')); assert.equal(ended, 1, 'a second pagehide does nothing');
  await svc.open(4, 2); // reopening after a page-hide works
  cur.tr.l.ended(); // unplugged
  assert.equal(ended, 2); assert.equal(w.document.querySelectorAll('video').length, 0);
  await svc.open(4, 2);
  svc.close(); assert.equal(ended, 2, 'close() by the owner is not an "ended" event'); assert.equal(cur.tr.stopped, 1);
  await svc.open(4, 2);
  svc.dispose(); w.dispatchEvent(new w.Event('pagehide')); assert.equal(ended, 2); assert.equal(w.document.querySelectorAll('video').length, 0);
  await assert.rejects(svc.open(4, 2), /closed/);
});

// ---------------- figure windows: geometry, focus, zoom, preview extras (group 2) ----------------
const AX = { r: 0, c: 0, items: [{ t: 'line', x: [1, 2], y: [3, 4], spec: {} }], title: 'T', xlabel: '', ylabel: '', xlim: null, ylim: null, grid: false, legend: [], hold: false, colormap: null, colorbar: false, equal: false, tight: false };
const plotOut = (fig) => ({ k: 'plot', fig, spec: { rows: 1, cols: 1, axes: [AX] } });
/** jsdom has no layout: make offset* read the inline style so drag / resize code can be driven. */
function fakeLayout(w) {
  const px = (el, p) => parseFloat(el.style[p]) || 0;
  for (const [n, p] of [['offsetLeft', 'left'], ['offsetTop', 'top'], ['offsetWidth', 'width'], ['offsetHeight', 'height']]) Object.defineProperty(w.HTMLElement.prototype, n, { get() { return px(this, p); }, configurable: true });
  w.Element.prototype.setPointerCapture = () => {}; w.Element.prototype.releasePointerCapture = () => {};
}
const ptr = (w, type, x, y, extra = {}) => new w.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, ...extra });
async function plotShell(w, figs = [1], extra = {}) {
  const root = w.document.getElementById('root');
  const eng = fakeEngine({ async run(_r, sink) { for (const f of figs) sink.out(plotOut(f)); if (extra.after) extra.after(sink); } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  return root;
}

test('figure windows: geometry is remembered per cell and figure, and a broken or blocked storage never breaks opening', async () => {
  let dom = env(), w = dom.window; fakeLayout(w);
  await plotShell(w, [1, 2]);
  const win1 = () => w.document.querySelectorAll('.mlfw.is-plot')[0];
  // drag the first window by its title bar, then resize it from the corner
  const bar = win1().querySelector('.mlfw-bar'), l0 = win1().offsetLeft, t0 = win1().offsetTop;
  bar.dispatchEvent(ptr(w, 'pointerdown', 300, 200)); bar.dispatchEvent(ptr(w, 'pointermove', 360, 230)); bar.dispatchEvent(ptr(w, 'pointerup', 360, 230));
  assert.equal(win1().offsetLeft, l0 + 60); assert.equal(win1().offsetTop, t0 + 30);
  const rz = win1().querySelector('.rz-se'), w0 = win1().offsetWidth;
  rz.dispatchEvent(ptr(w, 'pointerdown', 500, 500)); rz.dispatchEvent(ptr(w, 'pointermove', 560, 530)); rz.dispatchEvent(ptr(w, 'pointerup', 560, 530));
  const saved = JSON.parse(w.localStorage.getItem('mlweb-figwin-prefs'));
  const keys = Object.keys(saved);
  assert.equal(keys.length, 1, 'only the figure the learner moved is stored'); assert.match(keys[0], /^fig:\d+:1$/);
  assert.deepEqual(saved[keys[0]], { l: l0 + 60, t: t0 + 30, w: w0 + 60, h: saved[keys[0]].h });
  // a new page (new cell ids restart the same way) opens figure 1 where it was left, figure 2 at its default
  const store = w.localStorage.getItem('mlweb-figwin-prefs');
  dom = env(); w = dom.window; fakeLayout(w); w.localStorage.setItem('mlweb-figwin-prefs', store);
  await plotShell(w, [1, 2]);
  const [a, b] = [...w.document.querySelectorAll('.mlfw.is-plot')];
  assert.equal(a.style.left, `${l0 + 60}px`); assert.equal(a.style.width, `${w0 + 60}px`);
  assert.notEqual(b.style.left, a.style.left, 'figure 2 keeps the cascade default');
  // garbage, wrong types, and a storage that throws
  for (const bad of ['{not json', '[1,2]', '{"fig:1:1":{"l":"x","t":1,"w":1,"h":1}}', 'null']) {
    dom = env(); w = dom.window; fakeLayout(w); w.localStorage.setItem('mlweb-figwin-prefs', bad);
    await plotShell(w, [1]);
    assert.equal(w.document.querySelectorAll('.mlfw.is-plot').length, 1, `opens with prefs ${bad}`);
  }
  dom = env(); w = dom.window; fakeLayout(w);
  Object.defineProperty(w, 'localStorage', { get() { throw new Error('blocked'); }, configurable: true });
  await plotShell(w, [1]);
  const bar2 = w.document.querySelector('.mlfw-bar');
  bar2.dispatchEvent(ptr(w, 'pointerdown', 10, 10)); bar2.dispatchEvent(ptr(w, 'pointerup', 20, 20));
  assert.equal(w.document.querySelectorAll('.mlfw.is-plot').length, 1, 'blocked storage: opens and drags without throwing');
});

test('figure windows: narrow screens open near full width and ignore the saved size', async () => {
  const dom = env(), w = dom.window; fakeLayout(w);
  w.localStorage.setItem('mlweb-figwin-prefs', JSON.stringify({ 'fig:1:1': { l: 300, t: 300, w: 400, h: 300 } }));
  Object.defineProperty(w, 'innerWidth', { value: 390, configurable: true }); Object.defineProperty(w, 'innerHeight', { value: 800, configurable: true });
  await plotShell(w, [1]);
  const win = w.document.querySelector('.mlfw.is-plot');
  assert.equal(win.style.left, '8px'); assert.equal(win.style.width, '374px');
  assert.ok(parseInt(win.style.height) > 400, 'tall enough to read');
  // moving it on a phone does not overwrite the desktop size
  const bar = win.querySelector('.mlfw-bar'); bar.dispatchEvent(ptr(w, 'pointerdown', 10, 10)); bar.dispatchEvent(ptr(w, 'pointerup', 20, 20));
  assert.deepEqual(JSON.parse(w.localStorage.getItem('mlweb-figwin-prefs'))['fig:1:1'], { l: 300, t: 300, w: 400, h: 300 });
});

test('figure windows: focus moves in on open, returns to the opener on close, Escape leaves full screen first, labels are set', async () => {
  const dom = env(), w = dom.window; fakeLayout(w);
  const root = w.document.getElementById('root');
  const opener = w.document.createElement('button'); opener.textContent = 'open'; w.document.body.append(opener); opener.focus();
  const eng = fakeEngine({ async run(_r, sink) { sink.out(plotOut(1)); } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  opener.focus();
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  const win = w.document.querySelector('.mlfw.is-plot');
  assert.equal(w.document.activeElement, win, 'focus is on the new window');
  assert.equal(win.getAttribute('role'), 'dialog'); assert.equal(win.getAttribute('aria-label'), 'Figure 1'); assert.equal(win.getAttribute('aria-modal'), 'false');
  assert.ok([...win.querySelectorAll('.mlfw-btn')].every((b) => b.getAttribute('aria-label')), 'every window button has a label');
  assert.ok([...win.querySelectorAll('.mlfw-rz')].every((r) => r.getAttribute('aria-hidden') === 'true'));
  assert.ok(win.querySelector('svg[role="img"][aria-label]'), 'the picture has a text alternative');
  // a redraw does not take focus
  opener.focus(); await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 40);
  assert.equal(w.document.activeElement, opener, 'redraw leaves focus alone');
  win.querySelector('.is-max').click();
  assert.ok(win.classList.contains('is-max')); assert.equal(win.querySelector('.is-max').getAttribute('aria-label'), 'Restore');
  win.focus(); win.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.ok(w.document.querySelector('.mlfw.is-plot'), 'first Escape only leaves full screen'); assert.ok(!win.classList.contains('is-max'));
  win.focus(); win.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(w.document.querySelector('.mlfw.is-plot'), null, 'second Escape closes');
  assert.equal(w.document.activeElement, opener, 'focus is back on the opener');
});

test('plot window: wheel zoom, drag pan, reset, keyboard zoom, and the footer actions', async () => {
  const dom = env(), w = dom.window; fakeLayout(w);
  await plotShell(w, [1]);
  const win = w.document.querySelector('.mlfw.is-plot'), svg = win.querySelector('svg.mlfw-svg');
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300 });
  const vb = () => svg.getAttribute('viewBox').split(' ').map(Number);
  const [x0, y0, W, H] = vb();
  const reset = [...win.querySelectorAll('.mlfw-act')].find((b) => b.textContent === 'Reset zoom');
  assert.ok(reset.disabled, 'nothing to reset yet');
  const wheel = (dy, x, y) => { const e = new w.MouseEvent('wheel', { clientX: x, clientY: y, bubbles: true, cancelable: true }); Object.defineProperty(e, 'deltaY', { value: dy }); svg.dispatchEvent(e); return e; };
  const ev = wheel(-300, 100, 75);
  assert.ok(ev.defaultPrevented, 'the page does not scroll while zooming');
  let [x1, y1, w1] = vb();
  assert.ok(w1 < W, 'zoomed in'); assert.ok(x1 > x0 && x1 < x0 + W / 2, 'zoom is centred on the cursor, not the corner');
  assert.ok(!reset.disabled && svg.classList.contains('is-zoomed'));
  wheel(-5000, 0, 0); assert.ok(vb()[2] >= W / 20 - 1e-6, 'zoom is limited');
  wheel(5000, 200, 150); wheel(5000, 200, 150); assert.equal(vb()[2], W, 'cannot zoom out past the whole figure');
  assert.ok(reset.disabled);
  wheel(-400, 200, 150);
  const before = vb();
  svg.dispatchEvent(ptr(w, 'pointerdown', 200, 150)); svg.dispatchEvent(ptr(w, 'pointermove', 150, 120)); svg.dispatchEvent(ptr(w, 'pointerup', 150, 120));
  const after = vb();
  assert.ok(after[0] > before[0] && after[1] > before[1], 'dragging left/up moves the view right/down');
  assert.ok(after[0] >= x0 && after[0] + after[2] <= x0 + W + 1e-6, 'the view stays inside the figure');
  svg.dispatchEvent(ptr(w, 'pointerdown', 0, 0)); svg.dispatchEvent(ptr(w, 'pointermove', 9999, 9999)); svg.dispatchEvent(ptr(w, 'pointerup', 9999, 9999));
  assert.ok(vb()[0] >= x0 && vb()[1] >= y0, 'a huge drag is clamped');
  reset.click(); assert.deepEqual(vb(), [x0, y0, W, H]); assert.ok(reset.disabled);
  win.dispatchEvent(new w.KeyboardEvent('keydown', { key: '+', bubbles: true })); assert.ok(vb()[2] < W, '+ zooms in');
  win.dispatchEvent(new w.KeyboardEvent('keydown', { key: '0', bubbles: true })); assert.equal(vb()[2], W, '0 resets');
  const labels = [...win.querySelectorAll('.mlfw-act')].map((b) => b.textContent);
  assert.deepEqual(labels, ['−', '+', 'Reset zoom', 'Copy image', 'Save PNG']);
  // Copy image without the clipboard API says so instead of failing silently
  const copy = [...win.querySelectorAll('.mlfw-act')].find((b) => b.textContent === 'Copy image');
  assert.equal(copy.getAttribute('aria-disabled'), 'true'); copy.click(); await tick(w, 10);
  assert.match(win.querySelector('.mlfw-status').textContent, /not supported/);
});

test('plot window: Copy image and Save PNG export the whole figure even while zoomed', async () => {
  const dom = env(), w = dom.window; fakeLayout(w);
  const seen = [];
  w.Image = class { set src(v) { seen.push(decodeURIComponent(v)); setTimeout(() => this.onload(), 0); } get width() { return 10; } get height() { return 10; } };
  w.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
  w.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new w.Blob(['png'], { type: 'image/png' })); };
  const written = [];
  w.ClipboardItem = class { constructor(o) { this.o = o; } };
  Object.defineProperty(w.navigator, 'clipboard', { value: { write: async (items) => written.push(items) }, configurable: true });
  await plotShell(w, [1]);
  const win = w.document.querySelector('.mlfw.is-plot'), svg = win.querySelector('svg.mlfw-svg');
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 });
  const full = svg.getAttribute('viewBox');
  const e = new w.MouseEvent('wheel', { clientX: 100, clientY: 100, bubbles: true, cancelable: true }); Object.defineProperty(e, 'deltaY', { value: -500 }); svg.dispatchEvent(e);
  const zoomed = svg.getAttribute('viewBox'); assert.notEqual(zoomed, full);
  [...win.querySelectorAll('.mlfw-act')].find((b) => b.textContent === 'Copy image').click();
  await tick(w, 30);
  assert.equal(written.length, 1); assert.ok(written[0][0].o['image/png'], 'an image/png item was written');
  assert.ok(seen[0].includes(`viewBox="${full}"`), 'the exported picture is the whole figure');
  assert.equal(svg.getAttribute('viewBox'), zoomed, 'the zoomed view is put back afterwards');
  assert.match(win.querySelector('.mlfw-status').textContent, /copied/);
});

test('preview window: timestamp, live frame rate and a Mirror toggle that starts off', async () => {
  const dom = env(), w = dom.window; fakeLayout(w);
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  Object.defineProperty(w.HTMLMediaElement.prototype, 'paused', { get: () => false, configurable: true });
  const cbs = [];
  w.HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) { cbs.push(cb); return cbs.length; };
  const root = w.document.getElementById('root');
  const eng = fakeEngine({ async run(_r, sink) { sink.video({ stream: {}, title: 'Video Preview - T', w: 640, h: 480 }); } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 30);
  const win = w.document.querySelector('.mlfw.is-video');
  assert.match(win.querySelector('.mlfw-stamp').textContent, /^\d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2}:\d{2}$/, 'MATLAB-style timestamp');
  // 20 frames in the half second before the next readout
  for (let i = 0; i < 20; i++) { const cb = cbs.shift(); cb(); }
  await new Promise((r) => w.setTimeout(r, 620));
  const fps = parseFloat(win.querySelector('.mlfw-fps').textContent);
  assert.ok(fps > 15 && fps < 45, `frame rate readout ${fps}`);
  assert.match(win.querySelector('.mlfw-fps').textContent, /fps$/);
  const mirror = win.querySelector('.mlfw-mirror'), video = win.querySelector('video');
  assert.equal(mirror.getAttribute('aria-pressed'), 'false'); assert.ok(!video.classList.contains('is-mirrored'), 'off by default');
  mirror.click(); assert.ok(video.classList.contains('is-mirrored')); assert.equal(mirror.getAttribute('aria-pressed'), 'true');
  mirror.click(); assert.ok(!video.classList.contains('is-mirrored'));
  win.querySelector('.is-close').click();
  const n = cbs.length; await new Promise((r) => w.setTimeout(r, 600)); assert.equal(cbs.length, n, 'no more frame callbacks after the window closed');
});

// ---------------- camera choice, resolution and listing (group 3) ----------------
function mediaEnv(w, devices) {
  Object.defineProperty(w.HTMLVideoElement.prototype, 'videoWidth', { get: () => 4, configurable: true });
  Object.defineProperty(w.HTMLVideoElement.prototype, 'videoHeight', { get: () => 2, configurable: true });
  w.HTMLMediaElement.prototype.play = () => Promise.resolve();
  const asked = [], stopped = [];
  const md = {
    asked, stopped,
    enumerateDevices: async () => devices.map((d) => ({ kind: 'videoinput', deviceId: d.id, label: md.granted ? d.label : '' })).concat([{ kind: 'audioinput', deviceId: 'mic', label: md.granted ? 'Mic' : '' }]),
    getUserMedia: async (c) => {
      asked.push(c.video); md.granted = true;
      const dev = devices.find((d) => d.id === c.video?.deviceId?.exact) ?? devices[0];
      const tr = { label: dev.label, stop() { stopped.push(dev.id); }, addEventListener() {}, removeEventListener() {} };
      return { getTracks: () => [tr], getVideoTracks: () => [tr] };
    },
    granted: false,
  };
  Object.defineProperty(w.navigator, 'mediaDevices', { value: md, configurable: true });
  return md;
}

test('camera service: listCameras shows names only once the browser allowed access, and never prompts', async () => {
  const dom = env(), w = dom.window, md = mediaEnv(w, [{ id: 'a', label: 'Integrated Webcam' }, { id: 'b', label: 'Logitech C920' }]);
  assert.equal(JSON.stringify(await w.T.listCameras()), JSON.stringify({ names: [], hidden: true }));
  assert.equal(md.asked.length, 0, 'listing does not ask for the camera');
  md.granted = true;
  assert.equal(JSON.stringify(await w.T.listCameras()), JSON.stringify({ names: ['Integrated Webcam', 'Logitech C920'], hidden: false }));
  Object.defineProperty(w.navigator, 'mediaDevices', { value: undefined, configurable: true });
  assert.equal(JSON.stringify(await w.T.listCameras()), JSON.stringify({ names: [], hidden: false }));
});

test('camera service: open(n) and open(name) pick the device, a new size or device switches, the same request is reused', async () => {
  const dom = env(), w = dom.window, md = mediaEnv(w, [{ id: 'a', label: 'Integrated Webcam' }, { id: 'b', label: 'Logitech C920' }]);
  const svc = w.T.createCamera();
  const m1 = await svc.open(640, 480);
  assert.equal(m1.name, 'Integrated Webcam'); assert.equal(md.asked.length, 1); assert.equal(md.asked[0].deviceId, undefined, 'no device asked for: the browser default');
  assert.equal(await svc.open(), m1, 'a plain open keeps what is open'); assert.equal(await svc.open(640, 480), m1); assert.equal(md.asked.length, 1);
  const m2 = await svc.open(640, 480, 2);
  assert.equal(m2.name, 'Logitech C920'); assert.equal(md.asked.at(-1).deviceId.exact, 'b'); assert.deepEqual(md.stopped, ['a'], 'the first stream was stopped');
  assert.equal(w.document.querySelectorAll('video').length, 1, 'one hidden <video>');
  await svc.open(320, 240, 2);
  assert.equal(md.asked.at(-1).width.ideal, 320); assert.equal(md.asked.at(-1).height.ideal, 240); assert.equal(md.asked.length, 3);
  const m4 = await svc.open(320, 240, 'integrated');
  assert.equal(m4.name, 'Integrated Webcam', 'a name or part of it, case-insensitive');
  await assert.rejects(svc.open(640, 480, 5), /index of the webcam is invalid \(2 found\)/);
  await assert.rejects(svc.open(640, 480, 'nothing'), /unable to find a webcam named 'nothing'/);
  svc.close();
  // names need labels: with access not yet granted the service asks once to learn them
  const dom2 = env(), w2 = dom2.window, md2 = mediaEnv(w2, [{ id: 'a', label: 'Integrated Webcam' }, { id: 'b', label: 'Logitech C920' }]);
  const s2 = w2.T.createCamera();
  const mm = await s2.open(640, 480, 'logitech');
  assert.equal(mm.name, 'Logitech C920'); assert.equal(md2.asked.length, 2, 'one probe to get the labels, then the real stream');
  s2.dispose();
});

test('MATLAB engine: list asks the browser, device and size reach the camera, and an open preview follows a new stream', async () => {
  const dom = env(), w = dom.window, sent = [], videos = [], opened = [];
  const stream1 = { id: 's1' }, stream2 = { id: 's2' };
  let cur = stream1;
  const cam = { open: async (cw, ch, dev) => { opened.push([cw, ch, dev]); cur = opened.length > 1 ? stream2 : stream1; return { w: cw || 640, h: ch || 480, name: 'Cam' }; }, grab: async () => ({ w: 4, h: 2, rgb: new Uint8Array(24) }), stream: () => cur, info: () => ({ w: 4, h: 2, name: 'Cam' }), close() {}, dispose() {} };
  const wk = scriptedWorker(sent, async (say, m) => {
    say({ t: 'cam', op: 'list' }); await nap(w);
    say({ t: 'cam', op: 'open', w: 640, h: 480, device: 2 }); await nap(w);
    say({ t: 'cam', op: 'preview', on: true }); await nap(w);
    say({ t: 'cam', op: 'open', w: 320, h: 240, device: 2 }); await nap(w);
    say({ t: 'done', id: m.id, error: null, vars: [] });
  });
  const eng = w.T.createMatlabEngine({ createWorker: () => wk, createCamera: () => cam, listCameras: async () => ({ names: ['A', 'B'], hidden: false }), baseUrl: 'https://x.test/' });
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out() {}, clear() {}, status() {}, input: async () => null, video: (v) => videos.push(v) });
  assert.equal(JSON.stringify(sent.find((m) => m.t === 'camlist')), JSON.stringify({ t: 'camlist', names: ['A', 'B'] }));
  assert.deepEqual(opened, [[640, 480, 2], [320, 240, 2]]);
  assert.equal(videos.length, 2); assert.equal(videos[0].stream, stream1, 'first preview shows the first stream');
  assert.equal(videos[1].stream, stream2, 'the preview window got the new stream and size'); assert.equal(videos[1].w, 320);
  eng.dispose();
});

// ---------------- video files, player, writer (group 3) ----------------
/** jsdom cannot decode video: fake the parts of <video> and <canvas> the decoder uses. `bad` makes loading fail. */
function fakeVideoEnv(w, { bad = false, duration = 0.1 } = {}) {
  const P = w.HTMLMediaElement.prototype, state = { revoked: [], src: '' };
  Object.defineProperty(w.HTMLVideoElement.prototype, 'videoWidth', { get: () => 4, configurable: true });
  Object.defineProperty(w.HTMLVideoElement.prototype, 'videoHeight', { get: () => 2, configurable: true });
  Object.defineProperty(P, 'duration', { get: () => duration, configurable: true });
  Object.defineProperty(P, 'src', { get() { return state.src; }, set(v) { state.src = v; w.setTimeout(() => this.dispatchEvent(new w.Event(bad ? 'error' : 'loadeddata')), 0); }, configurable: true });
  Object.defineProperty(P, 'currentTime', { get() { return this._t || 0; }, set(v) { this._t = v; w.setTimeout(() => this.dispatchEvent(new w.Event('seeked')), 0); }, configurable: true });
  P.pause = () => {}; P.load = () => {}; P.play = () => Promise.resolve();
  w.URL.createObjectURL = () => 'blob:fake'; w.URL.revokeObjectURL = (u) => state.revoked.push(u);
  let lastVideo = null;
  w.HTMLCanvasElement.prototype.getContext = function () {
    return { drawImage: (v) => { lastVideo = v; }, getImageData: (_x, _y, cw, ch) => { const d = new Uint8ClampedArray(cw * ch * 4).fill(Math.round((lastVideo._t || 0) * 300)); return { data: d }; },
      createImageData: (cw, ch) => ({ data: new Uint8ClampedArray(cw * ch * 4) }), putImageData() {} };
  };
  return state;
}

test('video decoder: opens a file, measures it, reads frames by index, and cleans up', async () => {
  const dom = env(), w = dom.window, st = fakeVideoEnv(w);
  const src = w.T.createVideoSource();
  const meta = await src.open(new w.Blob(['x']));
  assert.equal(meta.w, 4); assert.equal(meta.h, 2); assert.equal(meta.fps, 30, 'no frame callbacks in this browser: 30 fps'); assert.equal(meta.frames, 3);
  assert.equal(w.document.querySelectorAll('video').length, 1);
  const f0 = await src.frame(0), f2 = await src.frame(2);
  assert.equal(f0.w, 4); assert.equal(f0.rgb.length, 24); assert.ok(f2.rgb[0] > f0.rgb[0], 'later frames come from later times');
  assert.equal(await src.frame(3), null, 'past the end');
  src.close(); assert.equal(w.document.querySelectorAll('video').length, 0); assert.deepEqual(st.revoked, ['blob:fake']);
  await assert.rejects(src.frame(0), /closed/);
});

test('video decoder: a file the browser cannot decode is a readable error, and missing APIs fail cleanly', async () => {
  let dom = env(), w = dom.window; fakeVideoEnv(w, { bad: true });
  await assert.rejects(w.T.createVideoSource().open(new w.Blob(['x'])), /cannot decode the video/);
  assert.equal(w.document.querySelectorAll('video').length, 0, 'nothing is left behind');
  dom = env(); w = dom.window; fakeVideoEnv(w);
  assert.throws(() => w.T.createFramePlayer(4, 2), /captureStream/, 'no canvas.captureStream');
  delete w.MediaRecorder; assert.throws(() => w.T.createRecorder(4, 2, 25), /MediaRecorder/);
  assert.ok(w.T.isVideoFile({ name: 'a.MP4' })); assert.ok(w.T.isVideoFile({ name: 'a', type: 'video/webm' })); assert.ok(!w.T.isVideoFile({ name: 'a.png', type: 'image/png' }));
});

test('MATLAB engine: videos are uploaded into the folder; the worker reads frames, shows them in the player window and records a file', async () => {
  const dom = env(), w = dom.window, sent = [], vids = [], closed = [];
  const makeSrc = () => ({ open: async () => ({ w: 4, h: 2, duration: 0.1, fps: 30, frames: 3 }), frame: async (i) => (i < 3 ? { w: 4, h: 2, rgb: new Uint8Array(24).fill(i + 1) } : null), close: () => closed.push('src') });
  const stream = { id: 'canvas-stream' }, drawn = [];
  const fakePlayer = () => ({ stream, draw: (f) => drawn.push(f.rgb[0]), close: () => closed.push('player') });
  const recs = [];
  const fakeRecorder = (cw, ch, fps) => ({ write: async (f) => { recs.push(f.rgb[0]); }, finish: async () => ({ blob: new w.Blob(['webm']), ext: 'webm', frames: recs.length }), cw, ch, fps });
  const replies = [];
  let wk;
  wk = scriptedWorker(sent, async (say, m) => {
    const ask = async (msg) => { say({ t: 'vid', ...msg }); await nap(w, 10); return sent.filter((x) => x.t === 'vidres').at(-1); };
    replies.push(await ask({ op: 'open', req: 1, name: 'missing.mp4' }));
    replies.push(await ask({ op: 'open', req: 2, name: 'CLIP.mp4' }));
    const id = replies[1].id;
    replies.push(await ask({ op: 'frame', req: 3, id, index: 0 }));
    replies.push(await ask({ op: 'frame', req: 4, id, index: 3 }));
    replies.push(await ask({ op: 'show', req: 5, w: 4, h: 2, rgb: new Uint8Array(24).fill(9) }));
    replies.push(await ask({ op: 'show', req: 6, w: 4, h: 2, rgb: new Uint8Array(24).fill(8) }));
    say({ t: 'vid', op: 'closeplayer' }); await nap(w, 10);
    replies.push(await ask({ op: 'recopen', req: 7, name: 'out.avi', w: 4, h: 2, fps: 25 }));
    replies.push(await ask({ op: 'recwrite', req: 8, id: replies[6].id, w: 4, h: 2, rgb: new Uint8Array(24).fill(5) }));
    replies.push(await ask({ op: 'recclose', req: 9, id: replies[6].id }));
    say({ t: 'vid', op: 'close', id }); await nap(w, 10);
    say({ t: 'done', id: m.id, error: null, vars: [] });
  });
  const eng = w.T.createMatlabEngine({ createWorker: () => wk, createVideoSource: makeSrc, createFramePlayer: fakePlayer, createRecorder: fakeRecorder, baseUrl: 'https://x.test/' });
  await eng.addFile(Object.assign(new w.File(['v'], 'clip.mp4', { type: 'video/mp4' })));
  const entry = eng.files.get('clip.mp4');
  assert.ok(entry.video && entry.video.blob.size === 1, 'the video is kept in the folder entry'); assert.equal(entry.width, 4); assert.equal(entry.data[0], 1, 'the first frame stands for it');
  assert.equal(entry.video.frames, 3); assert.equal(entry.fileSize, 1);
  assert.ok(sent.every((m) => m.t !== 'putFile' || m.name === 'clip.mp4' || m.name === 'out.webm'));
  const videos = [], fileEvents = [];
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out() {}, clear() {}, status() {}, input: async () => null, video: (v) => videos.push(v), files: () => fileEvents.push(1) });
  assert.equal(replies[0].ok, false); assert.match(replies[0].err, /'missing\.mp4' was not found in the current folder/);
  assert.equal(replies[1].ok, true); assert.equal(replies[1].frames, 3);
  assert.equal(replies[2].rgb[0], 1); assert.equal(replies[3].eof, true, 'frame past the end says so');
  assert.deepEqual(drawn, [9, 8]); assert.equal(videos[0].title, 'Video Player'); assert.equal(videos[0].stream, stream); assert.equal(videos.length, 2, 'window opened once, closed by closeplayer');
  assert.equal(videos[1], null);
  assert.equal(replies[7].ok, true); assert.equal(replies[8].name, 'out.webm', 'the browser records WebM: the extension follows');
  const saved = eng.files.get('out.webm'); assert.ok(saved && saved.video.frames === 1 && saved.data[0] === 5);
  assert.ok(sent.some((m) => m.t === 'putFile' && m.name === 'out.webm'), 'the worker can read the new file'); assert.equal(fileEvents.length >= 1, true);
  assert.ok(closed.includes('src'), 'closing a reader closes its decoder');
  eng.dispose();
});

test('MATLAB engine: video features that the browser lacks answer with a reason instead of hanging', async () => {
  const dom = env(), w = dom.window, sent = [];
  const wk = scriptedWorker(sent, async (say, m) => {
    say({ t: 'vid', op: 'show', req: 1, w: 4, h: 2, rgb: new Uint8Array(24) }); await nap(w, 10);
    say({ t: 'vid', op: 'recopen', req: 2, name: 'o.avi', w: 4, h: 2, fps: 25 }); await nap(w, 10);
    say({ t: 'done', id: m.id, error: null, vars: [] });
  });
  const eng = w.T.createMatlabEngine({ createWorker: () => wk, createFramePlayer: () => { throw new Error('this browser cannot turn a canvas into a video stream (canvas.captureStream)'); }, createRecorder: () => { throw new Error('this browser cannot record video (MediaRecorder is missing)'); }, baseUrl: 'https://x.test/' });
  await eng.run({ cells: [{ id: 1, type: 'code', src: 'x' }], target: 0, signal: new w.AbortController().signal }, { out() {}, clear() {}, status() {}, input: async () => null, video() {} });
  const res = sent.filter((m) => m.t === 'vidres');
  assert.equal(res.length, 2); assert.ok(res.every((r) => r.ok === false));
  assert.match(res[0].err, /captureStream/); assert.match(res[1].err, /MediaRecorder/);
  eng.dispose();
});

// ---------------- imshow images in figure windows (opt-in) ----------------
function canvasStubs(w) {
  w.ImageData = class { constructor(d, iw, ih) { this.data = d; this.width = iw; this.height = ih; } };
  w.eval('globalThis.ImageData = window.ImageData');
  w.HTMLCanvasElement.prototype.getContext = () => ({ createImageData: (cw, ch) => ({ data: new Uint8ClampedArray(cw * ch * 4) }), putImageData() {}, drawImage() {}, getImageData: (_x, _y, cw, ch) => ({ data: new Uint8ClampedArray(cw * ch * 4) }) });
  w.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AAAA';
  w.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(new w.Blob(['png'], { type: 'image/png' })); };
}
async function imgShell(w, over = {}) {
  const root = w.document.getElementById('root');
  const eng = fakeEngine({ async run(_r, sink) { sink.out({ k: 'img', fig: 1, w: 2, h: 2, rgb: new Uint8Array(12), tool: false }); if (over.tool) sink.out({ k: 'img', fig: -2, w: 2, h: 2, rgb: new Uint8Array(12), tool: true, name: 'x' }); } });
  w.T.mountShell(eng, { root, notebook: nb([{ type: 'code', source: 'a' }]) });
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 50);
  return root;
}
const menuItemByText = (root, re) => [...root.querySelectorAll('.toolbar-menu-items button')].find((b) => re.test(b.textContent));

test('imshow windows: off by default (inline), opt-in from the menu opens a window, remembered, and turning it off goes back inline', async () => {
  let dom = env(), w = dom.window; canvasStubs(w);
  let root = await imgShell(w);
  assert.equal(w.document.querySelectorAll('.mlfw').length, 0, 'default: no window'); assert.equal(root.querySelectorAll('.o-fig canvas, .fig canvas').length, 1, 'image shown inline');
  const item = () => menuItemByText(root, /Open images in figure windows/);
  assert.ok(item()); assert.ok(!item().textContent.startsWith('✓'));
  item().click(); await tick(w, 40);
  assert.equal(w.localStorage.getItem('mlweb-imshow-windows'), '1'); assert.ok(item().textContent.startsWith('✓'));
  // the output card now says the figure lives in a window (existing inline image included)
  assert.ok(root.querySelector('.fig-win'));
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 50);
  const win = w.document.querySelector('.mlfw.is-plot');
  assert.ok(win, 'the image opened in a figure window'); assert.equal(win.getAttribute('aria-label'), 'Figure 1');
  assert.ok(win.querySelector('svg.mlfw-svg image'), 'drawn as an image the zoom code can magnify');
  assert.equal(win.querySelector('svg.mlfw-svg').getAttribute('viewBox'), '0 0 2 2');
  const labels = [...win.querySelectorAll('.mlfw-act')].map((b) => b.textContent); assert.deepEqual(labels, ['−', '+', 'Reset zoom', 'Copy image', 'Save PNG']);
  // the choice is remembered: a fresh page starts with it on
  const store = w.localStorage.getItem('mlweb-imshow-windows');
  dom = env(); w = dom.window; canvasStubs(w); w.localStorage.setItem('mlweb-imshow-windows', store);
  root = await imgShell(w);
  assert.equal(w.document.querySelectorAll('.mlfw.is-plot').length, 1, 'remembered on');
  // turning it off closes the window and shows the image inline again
  menuItemByText(root, /Open images in figure windows/).click(); await tick(w, 60);
  assert.equal(w.localStorage.getItem('mlweb-imshow-windows'), '0');
  assert.equal(w.document.querySelectorAll('.mlfw').length, 0, 'window pruned'); assert.equal(root.querySelectorAll('.fig canvas').length, 1, 'inline again');
});

test('imshow windows: imtool images stay in the image tool, Close all figures and close(n) cover image windows, blocked storage is harmless', async () => {
  let dom = env(), w = dom.window; canvasStubs(w); w.localStorage.setItem('mlweb-imshow-windows', '1');
  const written = [];
  w.ClipboardItem = class { constructor(o) { this.o = o; } };
  Object.defineProperty(w.navigator, 'clipboard', { value: { write: async (i) => written.push(i) }, configurable: true });
  let root = await imgShell(w, { tool: true });
  assert.equal(w.document.querySelectorAll('.mlfw.is-plot').length, 1, 'only the plain image got a figure window: ' + w.document.body.innerHTML.slice(0, 300));
  menuItemByText(root, /Close all figures/).click(); await tick(w, 40);
  assert.equal(w.document.querySelectorAll('.mlfw').length, 0);
  assert.ok(root.querySelector('.fig-win'), 'card stays, window can be reopened');
  root.querySelector('.fig-win button').click(); await tick(w, 40);
  assert.equal(w.document.querySelectorAll('.mlfw.is-plot').length, 1, 'Show window reopens an image window');
  // Copy image exports the pixels, not the zoomed view
  [...w.document.querySelectorAll('.mlfw-act')].find((b) => b.textContent === 'Copy image').click(); await tick(w, 30);
  assert.equal(written.length, 1, 'copied');
  dom = env(); w = dom.window; canvasStubs(w);
  Object.defineProperty(w, 'localStorage', { get() { throw new Error('blocked'); }, configurable: true });
  root = await imgShell(w);
  assert.equal(w.document.querySelectorAll('.mlfw').length, 0, 'blocked storage: default off');
  menuItemByText(root, /Open images in figure windows/).click(); await tick(w, 40); // does not throw; works for this session
  await w.__mlweb.runCell(w.__mlweb.cells[0]); await tick(w, 50);
  assert.equal(w.document.querySelectorAll('.mlfw.is-plot').length, 1);
});

test('Clear code cells empties the visible editors and Reset to published is disabled until there are edits', async () => {
  const dom = env(), w = dom.window, root = w.document.getElementById('root');
  w.T.mountShell(fakeEngine(), {
    root,
    notebook: nb([{ type: 'markdown', source: '# Keep me' }, { type: 'code', source: 'a=1' }]),
    onConfirm: () => true,
  });
  await tick(w);
  const item = (label) => [...root.querySelectorAll('.toolbar-menu-items button')].find((b) => b.textContent === label);
  assert.equal(item('Reset to published version').disabled, true, 'disabled while unedited');
  assert.match(root.querySelector('.cm-content').textContent, /a=1/);
  w.__mlweb.cells[1].src = 'a=2'; w.__mlweb.save?.();
  item('Clear code cells').click(); await tick(w);
  assert.equal(root.querySelector('.cm-content').textContent, '', 'editor shows no code');
  assert.equal(item('Reset to published version').disabled, false, 'enabled after edits');
});
