// Drives the MATLAB worker (built from source, and the committed bundle in public/assets) inside a Node `vm` with a fake
// `self` and a fake main thread, and checks the exact message sequence of a small camera program.
// This is the closest thing to a browser the test suite has for the worker <-> main thread protocol: it does not run in a real browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { build } from 'esbuild';

const here = import.meta.dirname, root = path.join(here, '..');
const bundleSrc = async () => (await build({ absWorkingDir: root, entryPoints: ['matlab/src/worker.ts'], bundle: true, write: false, format: 'iife', loader: { '.css': 'empty' } })).outputFiles[0].text;
const committed = path.join(root, '..', 'public', 'assets', 'notebook-runtime', 'worker.js');

/** Load a worker script. `out` collects what it posts; `send` plays a message from the main thread. */
function load(code) {
  const out = [];
  const self = { postMessage: (m) => out.push(JSON.parse(JSON.stringify(m, (_k, v) => (ArrayBuffer.isView(v) ? { bytes: v.length } : v)))), onmessage: null };
  const ctx = vm.createContext({ self, setTimeout, clearTimeout, performance, console, TextEncoder, TextDecoder, URL, queueMicrotask });
  vm.runInContext(code, ctx, { filename: 'worker.js' });
  return { out, send: (m) => self.onmessage({ data: m }) };
}
const until = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await new Promise((r) => setTimeout(r, 2)); } };
/** The messages that matter for the protocol (progress ticks and variable lists depend on timing). */
const wire = (out) => out.filter((m) => !['progress', 'vars'].includes(m.t)).map((m) => (m.t === 'cam' ? `cam:${m.op}${m.op === 'open' ? `:${m.w}x${m.h}${m.device === undefined ? '' : ':' + m.device}` : ''}${m.op === 'preview' ? ':' + m.on : ''}` : m.t === 'done' ? `done:${m.error ?? 'ok'}` : m.t === 'print' ? `print:${m.s.trim()}` : m.t));

/** A fake main thread: answers camera requests like engine.ts does and records the order. */
async function playCameraProgram(code, src, opts = {}) {
  const w = load(code);
  await until(() => w.out.some((m) => m.t === 'ready'), 'ready');
  let seen = 0;
  const pump = async () => {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2));
      while (seen < w.out.length) {
        const m = w.out[seen++];
        if (m.t === 'cam' && m.op === 'open') w.send({ t: 'camopen', ok: true, w: m.w, h: m.h, name: 'Fake Cam' });
        if (m.t === 'cam' && m.op === 'frame') { w.send({ t: 'camframe', rgb: new Uint8Array(24).fill(200), w: 4, h: 2 }); if (opts.offAfterFrame) w.send({ t: 'camoff' }); }
        if (m.t === 'cam' && m.op === 'list') w.send({ t: 'camlist', names: opts.names ?? [] });
        if (m.t === 'done') return;
      }
    }
  };
  w.send({ t: 'run', id: 7, src });
  await Promise.race([pump(), until(() => false, 'the run to finish', 8000)]);
  return w;
}
const PROGRAM = `c = webcam;
function r = grab(c)
  r = snapshot(c);
end
a = grab(c); b = 0;
if b > 0 && sum(grab(c)(:)) > 0, b = 1; end
sz = size(a); disp(sz);
clear c;`;

const sources = [['built from source', bundleSrc]];
if (existsSync(committed)) sources.push(['committed bundle (public/assets)', async () => readFileSync(committed, 'utf8')]);
else test('the committed worker bundle exists', () => assert.fail('public/assets/notebook-runtime/worker.js is missing: run npm run build'));

for (const [label, getCode] of sources) {
  test(`worker protocol (${label}): a camera program through a user function sends exactly open, one frame request, print, close, done`, async () => {
    const w = await playCameraProgram(await getCode(), PROGRAM);
    assert.deepEqual(wire(w.out), ['ready', 'cam:open:640x480', 'cam:frame', 'print:2     4     3', 'cam:close', 'done:ok'],
      'the short-circuited grab(c) must not ask for a frame');
  });

  test(`worker protocol (${label}): webcam(n), webcamlist and a Resolution change reach the main thread as open / list requests`, async () => {
    const w = await playCameraProgram(await getCode(), `l = webcamlist; disp(numel(l)); c = webcam(2); c.Resolution = '320x240'; r = c.Resolution; disp(r);`, { names: ['A', 'B'] });
    assert.deepEqual(wire(w.out), ['ready', 'cam:list', 'print:2', 'cam:open:640x480:2', 'cam:open:320x240:2', 'print:320x240', 'done:ok']);
  });

  test(`worker protocol (${label}): after the main thread says camoff, snapshot on the old object fails clearly and a new webcam reopens`, async () => {
    const w = await playCameraProgram(await getCode(), `c = webcam; a = snapshot(c); pause(0.02); b = snapshot(c);`, { offAfterFrame: true });
    const wr = wire(w.out);
    assert.deepEqual(wr.slice(0, 3), ['ready', 'cam:open:640x480', 'cam:frame']);
    assert.match(wr.at(-1), /^done:Error using snapshot: The camera was turned off\. Call webcam again to turn it back on\.$/);
    const again = await playCameraProgram(await getCode(), `c = webcam; a = snapshot(c); pause(0.02); c2 = webcam; b = snapshot(c); disp('again');`, { offAfterFrame: false });
    assert.deepEqual(wire(again.out).filter((x) => x.startsWith('cam:open')), ['cam:open:640x480'], 'a second webcam call keeps the open camera');
  });

  test(`worker protocol (${label}): a program without the camera runs synchronously (no camera messages) and unknown video files report a reason`, async () => {
    const w = await playCameraProgram(await getCode(), `x = 0; for k = 1:3, x = x + k; end; disp(x);`);
    assert.deepEqual(wire(w.out), ['ready', 'print:6', 'done:ok']);
    const v = load(await getCode()); await until(() => v.out.some((m) => m.t === 'ready'), 'ready');
    v.send({ t: 'run', id: 1, src: `vr = VideoReader('clip.mp4');` });
    await until(() => v.out.some((m) => m.t === 'vid'), 'the video request');
    const req = v.out.find((m) => m.t === 'vid');
    assert.equal(req.op, 'open'); assert.equal(req.name, 'clip.mp4');
    v.send({ t: 'vidres', req: req.req, ok: false, err: "the file 'clip.mp4' was not found in the current folder" });
    await until(() => v.out.some((m) => m.t === 'done'), 'done');
    assert.match(v.out.find((m) => m.t === 'done').error, /^Error using VideoReader: the file 'clip\.mp4' was not found/);
  });
}
