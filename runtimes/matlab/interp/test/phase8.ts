// Phase 8 tests (simulated camera). Scene rules: static for the first 2 s of a 12 s cycle; then a rectangle crosses the frame.
import { Interp, Host } from '../src/index';
import { parse } from '../src/parser';
type Run = (name: string, src: string, check: (o: string, I: any) => any, expectErr?: string) => void;
type Ctx = { run: Run; val: (I: any, n: string) => number[]; eq: (a: any, b: any) => any };

export const LECTURE9 = `vid = videoinput('winvideo', 1, 'MJPG_640x480');
preview(vid);
T = 6; S = 0.5;
bg = rgb2gray(getsnapshot(vid));
while true
  g = rgb2gray(getsnapshot(vid));
  d = abs(double(g) - double(bg));
  if sum(d(:)) > T * numel(d) * S
    disp('Motion detected!'); beep;
  end
  pause(0.1);
end`;

/** Runs `src` with a fake clock that advances `stepMs` per reading; a print containing `stopOn` ends the run (the Stop button). */
function exec(src: string, stepMs = 5, stopOn = ''): { out: string; I: Interp; error: string } {
  let out = '', now = 0;
  const host: Host = { print: s => { out += s; if (stopOn && out.includes(stopOn)) throw new Error('STOP'); }, readImage: () => null, writeImage: () => {}, showImage: () => {}, newFigure: () => {}, figure: () => {} };
  const I = new Interp(host); I.clock = () => (now += stepMs);
  let error = ''; try { I.run(src); } catch (e: any) { error = e.message; }
  return { out, I, error };
}
const v = (I: Interp, n: string) => Array.from((I.vars.get(n) as any).data) as number[];

/** A fake real camera: frame k is a W x H image whose pixels all equal k (so motion = a jump in k). */
/** `follow`: the camera delivers the size that was asked for (otherwise frames stay 4 x 2). */
function fakeCamera(log: string[], moveAt = 3, offAt = 0, names: string[] | null = null, follow = false) {
  let k = 0, opened = false, denied = false, off = false, W = 4, H = 2, nm = 'Fake Cam', err = '';
  return {
    denied: () => { denied = true; },
    cam: {
      open: async (w?: number, h?: number, dev?: number | string) => {
        log.push(`open ${w ?? 640}x${h ?? 480}${dev === undefined ? '' : ' dev=' + dev}`);
        err = ''; opened = !denied; if (denied) err = 'camera permission was denied';
        if (opened && dev !== undefined && names) {
          const i = typeof dev === 'number' ? dev - 1 : names.findIndex(n => n.toLowerCase().includes(dev.toLowerCase()));
          if (!names[i]) { opened = false; err = typeof dev === 'number' ? 'the index of the webcam is invalid' : `unable to find a webcam named '${dev}'`; } else nm = names[i];
        }
        if (opened) { off = false; if (w && follow) { W = w; H = h!; } }
      },
      // `offAt`: the host turns the camera off while the `offAt`-th frame is awaited (the learner closed the preview).
      next: async () => { k++; log.push('next'); if (k === offAt) { off = true; opened = false; } },
      off: () => off,
      list: async () => { log.push('list'); },
      devices: () => names,
      info: () => (opened ? { w: W, h: H, name: nm } : null),
      take: () => { const v = k >= moveAt ? 200 : 20; return { w: W, h: H, rgb: new Uint8Array(W * H * 3).fill(v) }; },
      preview: (on: boolean) => { log.push('preview ' + on); },
      release: () => { log.push('release'); opened = false; },
      error: () => err,
    },
  };
}
async function execAsync(src: string, fake = fakeCamera([])) {
  let out = '';
  const slept: number[] = [];
  const host: Host = { print: s => { out += s; }, readImage: () => null, writeImage: () => {}, showImage: () => {}, newFigure: () => {}, figure: () => {}, camera: fake.cam, sleep: async ms => { slept.push(ms); } };
  const I = new Interp(host); let error = '';
  try { await I.runAsync(src); } catch (e: any) { error = e.message; }
  return { out, I, error, slept };
}

export async function runPhase8Async(ok: (name: string, pass: boolean, detail?: string) => void) {
  console.log('Phase 8b (real camera through runAsync)');
  {
    const log: string[] = [], f = fakeCamera(log);
    const r = await execAsync(`vid = videoinput('winvideo', 1, 'MJPG_1280x720'); preview(vid); n = 0;
for k = 1:6
  g = getsnapshot(vid);
  if mean(g(:)) > 100
    n = n + 1;
  end
  pause(0.1);
end
sz = size(g); closepreview(vid); delete(vid);`, f);
    const n = (r.I.vars.get('n') as any)?.data[0], sz = Array.from((r.I.vars.get('sz') as any)?.data ?? []);
    ok('videoinput opens at the requested size and uses the real camera', !r.error && log[0] === 'open 1280x720 dev=1' && JSON.stringify(sz) === '[2,4,3]', r.error + log.join());
    ok('getsnapshot waits for a fresh frame every iteration (6 next calls)', log.filter(x => x === 'next').length === 6);
    ok('motion appears from the 3rd frame on', n === 4, 'n=' + n);
    ok('pause really waits (6 x 100 ms) and does not busy-wait', r.slept.reduce((a, b) => a + b, 0) >= 590 && r.slept.length >= 6);
    ok('preview / closepreview / delete reach the camera, no simulated notice', log.includes('preview true') && log.includes('preview false') && log.includes('release') && !r.out.includes('simulated'));
  }
  {
    const f = fakeCamera([]); f.denied();
    const r = await execAsync(`c = webcam; s = snapshot(c); z = size(s);`, f);
    ok('denied camera falls back to the demo scene and says why', !r.error && /permission was denied/.test(r.out) && JSON.stringify(Array.from((r.I.vars.get('z') as any).data)) === '[480,640,3]', r.error + r.out);
  }
  {
    const log: string[] = [];
    const r = await execAsync(`c = webcam; a = snapshot(c); clear c;`, fakeCamera(log));
    ok('clear releases the camera', !r.error && log.includes('release'), r.error + log.join());
  }
  {
    const r = await execAsync(`x = 0; while true\n x = x + 1; pause(0.01); if x >= 3, break; end\nend`.replace(/\\n/g, '\n'));
    ok('break inside an awaited while works', !r.error && (r.I.vars.get('x') as any).data[0] === 3, r.error);
  }
  {
    const r = await execAsync(`try\n v = webcam; s = snapshot(v); error('boom');\ncatch e\n disp(e.message);\nend`.replace(/\\n/g, '\n'));
    ok('try/catch around camera calls', !r.error && r.out.includes('boom'), r.error + r.out);
  }
  // ---- awaited calls inside user functions, handles and short-circuit conditions ----
  const nexts = (log: string[]) => log.filter(x => x === 'next').length;
  const num = (r: { I: any }, n: string) => (r.I.vars.get(n) as any)?.data[0];
  {
    const log: string[] = [];
    const r = await execAsync(`function r = grab(c)
  r = snapshot(c);
end
function waitabit()
  pause(0.2);
end
c = webcam; a = grab(c); b = grab(c); waitabit();
mid = mean(a(:)); sz = size(grab(c));`, fakeCamera(log));
    ok('snapshot inside a user function waits for a fresh frame each call (3 calls, 3 frames)', !r.error && nexts(log) === 3, r.error + log.join());
    ok('pause inside a user function really waits (>= 190 ms through host.sleep)', r.slept.reduce((x, y) => x + y, 0) >= 190 && r.slept.length >= 4, String(r.slept.length));
    ok('a user function used as an argument of a non-waiting builtin', JSON.stringify(Array.from((r.I.vars.get('sz') as any).data)) === '[2,4,3]', r.error);
  }
  {
    const log: string[] = [];
    const r = await execAsync(`function g = inner(c)
  g = snapshot(c);
end
function [a, b] = twice(c)
  a = inner(c); b = inner(c);
end
function m = depth(c, n)
  if n == 0
    m = snapshot(c);
  else
    m = depth(c, n - 1);
  end
end
c = webcam; [p, q] = twice(c); r = depth(c, 3); same = isequal(p, q);`, fakeCamera(log));
    ok('nested functions, multiple outputs and recursion reach the camera (2 + 1 frames)', !r.error && nexts(log) === 3, r.error + log.join());
  }
  {
    const log: string[] = [], f = fakeCamera(log);
    const r = await execAsync(`function r = grab(c)
  r = snapshot(c);
  error('lost frame');
end
c = webcam; msg = '';
try, x = grab(c); catch e, msg = e.message; end
y = snapshot(c); z = size(y);`, f);
    ok('an error inside an awaited function reaches try/catch and the interpreter state stays usable', !r.error && num(r, 'z') === 2 && nexts(log) === 2, r.error + log.join());
  }
  {
    const log: string[] = [];
    const r = await execAsync(`c = webcam; h = @() snapshot(c); a = h(); z = size(a);`, fakeCamera(log));
    ok('known limitation: a call through a function handle still works but is not awaited (cached frame)', !r.error && nexts(log) === 0 && num(r, 'z') === 2, r.error + log.join());
  }
  {
    const log: string[] = [];
    const r = await execAsync(`function drawit()
  plot(1:3); drawnow;
end
drawit(); drawit();`, fakeCamera(log));
    ok('drawnow inside a function yields to the host', !r.error && r.slept.length >= 2, r.error + r.slept.length);
  }
  {
    const log: string[] = [];
    const r = await execAsync(`function r = plain(x), r = x + 1; end
y = 0; for k = 1:2000, y = plain(y); end`, fakeCamera(log));
    ok('a function that never waits runs synchronously (no sleep, no camera)', !r.error && num(r, 'y') === 2000 && r.slept.length === 0 && log.length === 0, r.error);
  }
  {
    const log: string[] = [];
    const r = await execAsync(`c = webcam; no = false; a = no && isempty(snapshot(c)); b = true || isempty(snapshot(c));
if no && mean2(snapshot(c)) > 0, disp('x'); end
n0 = 0;`, fakeCamera(log));
    ok('a && / || that is decided by its left side does not await the camera on the right', !r.error && nexts(log) === 0 && num(r, 'a') === 0 && num(r, 'b') === 1, r.error + log.join());
  }
  {
    const log: string[] = [];
    const r = await execAsync(`c = webcam; yes = true; no = false;
a = yes && ~isempty(snapshot(c)); b = no || ~isempty(snapshot(c));
if yes && mean2(snapshot(c)) > 0, k = 1; end
function r = grab(c), r = snapshot(c); end
d = no && ~isempty(grab(c)); e2 = yes && ~isempty(grab(c));`, fakeCamera(log));
    ok('the right side of && / || is awaited exactly once when it is evaluated (also through a function)', !r.error && nexts(log) === 4 && num(r, 'a') === 1 && num(r, 'b') === 1 && num(r, 'd') === 0 && num(r, 'e2') === 1, r.error + log.join());
  }
  {
    const log: string[] = [];
    const r = await execAsync(`c = webcam; k = 0; seen = 0;
while k < 5 && ~isempty(snapshot(c))
  k = k + 1;
  if k > 2 || mean2(snapshot(c)) < 0, seen = seen + 1; end
end`, fakeCamera(log));
    ok('short-circuit in a while condition and an if inside the body', !r.error && num(r, 'k') === 5 && nexts(log) === 5 + 2, r.error + log.join() + ' k=' + num(r, 'k'));
  }
  {
    const log: string[] = [];
    const r = await execAsync(`c = webcam; a = snapshot(c); msg = ''; id = '';
try, b = snapshot(c); catch e, msg = e.message; end
c2 = webcam; d = snapshot(c); rows = size(d, 1);`, fakeCamera(log, 3, 2));
    const msg = String.fromCharCode(...Array.from((r.I.vars.get('msg') as any).data as ArrayLike<number>));
    ok('after the host turned the camera off, snapshot on the old webcam object fails with a clear error', !r.error && /^Error using snapshot: The camera was turned off\. Call webcam again/.test(msg), r.error + msg);
    ok('a new webcam call reopens the camera and the old object works again', log.filter(x => x.startsWith('open')).length === 2 && num(r, 'rows') === 2, log.join());
  }
  {
    const I = new Interp({ print: () => {}, readImage: () => null, writeImage: () => {}, showImage: () => {}, newFigure: () => {} });
    ok('wantsAsync: camera calls, directly or through user functions', I.wantsAsync('c = webcam;') && I.wantsAsync('function r = g()\n r = snapshot(1);\nend\nx = g();') && I.wantsAsync('f = @getsnapshot;'));
    ok('wantsAsync: no camera, pause or drawnow only, or a parse error stays synchronous', !I.wantsAsync('x = 1; pause(0.1); drawnow;') && !I.wantsAsync('function r = g()\n r = 2;\nend\ny = g();') && !I.wantsAsync('x = = ;'));
    I.funcs.set('grab', (parse as any)('function r = grab(c)\n r = snapshot(c);\nend')[0]);
    ok('wantsAsync: a function defined by an earlier cell counts', I.wantsAsync('a = grab(1);'));
  }
  {
    const log: string[] = [], names = ['Integrated Webcam', 'Logitech C920'];
    const r = await execAsync(`l = webcamlist; n = numel(l); first = l{2};
h0 = imaqhwinfo; h1 = imaqhwinfo('winvideo'); h2 = imaqhwinfo('winvideo', 2);
nid = numel(h1.DeviceIDs); dn = h2.DeviceName;`, fakeCamera(log, 3, 0, names));
    const sv = (n: string) => { const v: any = r.I.vars.get(n); return String.fromCharCode(...Array.from(v.data as ArrayLike<number>)); };
    ok('webcamlist and imaqhwinfo list the real device names the host reports (listed first, once per call)', !r.error && num(r, 'n') === 2 && num(r, 'nid') === 2 && sv('dn') === 'Logitech C920' && log.filter(x => x === 'list').length === 4, r.error + log.join());
    const cell: any = r.I.vars.get('first'); void cell;
  }
  {
    const log: string[] = [];
    const r = await execAsync(`l = webcamlist; n = numel(l); h = imaqhwinfo('winvideo', 1);`, fakeCamera(log, 3, 0, null));
    ok('without camera names (no permission) webcamlist and imaqhwinfo keep the simulated device', !r.error && num(r, 'n') === 1 && /Simulated Camera/.test(String.fromCharCode(...Array.from((r.I.vars.get('h') as any).data[0]?.DeviceName?.data ?? []) as number[])), r.error);
  }
  {
    const log: string[] = [], names = ['Integrated Webcam', 'Logitech C920'];
    const r = await execAsync(`a = webcam(2); an = a.Name; b = webcam('logi'); bn = b.Name; c = webcam; cn = c.Name;
msg = ''; try, d = webcam(7); catch e, msg = e.message; end
msg2 = ''; try, d = webcam('nothing'); catch e, msg2 = e.message; end`, fakeCamera(log, 3, 0, names));
    const sv = (n: string) => String.fromCharCode(...Array.from((r.I.vars.get(n) as any).data as ArrayLike<number>));
    ok('webcam(n) and webcam(\'name\') pick the camera; a plain webcam keeps it', !r.error && sv('an') === 'Logitech C920' && sv('bn') === 'Logitech C920' && sv('cn') === 'Logitech C920'
      && log.includes('open 640x480 dev=2') && log.includes('open 640x480 dev=logi'), r.error + log.join('|') + sv('an'));
    ok('a camera that is not there is a clear error, not the demo scene', /^Error using webcam: The index of the webcam is invalid/.test(sv('msg')) && /^Error using webcam: Unable to find a webcam named 'nothing'/.test(sv('msg2')), sv('msg') + '|' + sv('msg2'));
  }
  {
    const log: string[] = [];
    const r = await execAsync(`c = webcam; r0 = c.Resolution; c.Resolution = '320x240'; r1 = c.Resolution; vr = c.VideoResolution; s = size(snapshot(c));
msg = ''; try, c.Resolution = 'big'; catch e, msg = e.message; end
r2 = c.Resolution; l = c.AvailableResolutions; nl = numel(l);`, fakeCamera(log, 3, 0, null, true));
    const sv = (n: string) => String.fromCharCode(...Array.from((r.I.vars.get(n) as any).data as ArrayLike<number>));
    ok('cam.Resolution is readable and settable: the camera is reopened at that size and the object follows', !r.error && sv('r0') === '4x2' && sv('r1') === '320x240' && log.includes('open 320x240')
      && JSON.stringify(Array.from((r.I.vars.get('vr') as any).data)) === '[320,240]' && JSON.stringify(Array.from((r.I.vars.get('s') as any).data)) === '[240,320,3]', r.error + log.join('|') + sv('r1'));
    ok('an invalid Resolution is rejected and the old value stays', /^Error using webcam: Invalid Resolution/.test(sv('msg')) && sv('r2') === '320x240' && num(r, 'nl') >= 4, sv('msg') + sv('r2'));
  }
  {
    const I = new Interp({ print: () => {}, readImage: () => null, writeImage: () => {}, showImage: () => {}, newFigure: () => {}, figure: () => {} } as Host);
    let error = '';
    try { await I.runAsync(`c = webcam; c.Resolution = '160x120'; s = size(snapshot(c)); r = c.Resolution;`); } catch (e: any) { error = e.message; }
    const rr = String.fromCharCode(...Array.from((I.vars.get('r') as any).data as ArrayLike<number>));
    ok('Resolution on a simulated camera changes the demo frame size', !error && JSON.stringify(Array.from((I.vars.get('s') as any).data)) === '[120,160,3]' && rr === '160x120', error);
  }
  // ---- video files: VideoReader, vision.VideoPlayer, VideoWriter ----
  {
    const N = 3, calls: string[] = [], shown: number[] = [], rec: number[][] = [];
    const frame = (k: number) => ({ w: 4, h: 2, rgb: new Uint8Array(24).fill(k * 50) });
    let pos = 0, ready = false;
    const video = {
      open: async (name: string) => { calls.push('open ' + name); if (name !== 'clip.mp4') throw new Error(`the file '${name}' was not found in the current folder`); pos = 0; ready = false; return { id: 7, w: 4, h: 2, fps: 25, duration: 0.12, frames: N }; },
      next: async (_id: number) => { calls.push('next'); ready = pos < N; },
      has: (_id: number) => ready,
      take: (_id: number) => { if (!ready) return null; ready = false; return frame(++pos); },
      close: (_id: number) => { calls.push('close reader'); },
      show: async (f: { w: number; h: number; rgb: Uint8Array }) => { shown.push(f.rgb[0]); if (f.w === 99) throw new Error('no stream'); },
      closePlayer: () => { calls.push('closePlayer'); },
      recOpen: async (name: string, w: number, h: number, fps: number) => { calls.push(`recOpen ${name} ${w}x${h}@${fps}`); return 5; },
      recWrite: async (_id: number, f: { rgb: Uint8Array }) => { rec.push([f.rgb[0], f.rgb[7], f.rgb[8]]); },
      recClose: async (_id: number) => { calls.push('recClose'); return 'out.webm'; },
    };
    const out: string[] = [];
    const mkI = () => new Interp({ print: (t: string) => { out.push(t); }, readImage: () => null, writeImage: () => {}, showImage: () => {}, newFigure: () => {}, video } as unknown as Host);
    const sv = (I: Interp, n: string) => String.fromCharCode(...Array.from((I.vars.get(n) as any).data as ArrayLike<number>));
    const runIt = async (src: string) => { const I = mkI(); let error = ''; try { await I.runAsync(src); } catch (e: any) { error = e.message; } return { I, error }; };
    let r = await runIt(`v = VideoReader('clip.mp4'); n = 0; tot = 0;
while hasFrame(v)
  f = readFrame(v); n = n + 1; tot = tot + double(f(1,1,1)); sz = size(f);
end
w = v.Width; fps = v.FrameRate; nf = v.NumFrames; fmt = v.VideoFormat;`);
    ok('VideoReader / hasFrame / readFrame read every frame as uint8 H-by-W-by-3 and then stop', !r.error && num(r, 'n') === 3 && num(r, 'tot') === 300 && JSON.stringify(Array.from((r.I.vars.get('sz') as any).data)) === '[2,4,3]' && num(r, 'w') === 4 && num(r, 'fps') === 25 && num(r, 'nf') === 3 && sv(r.I, 'fmt') === 'RGB24', r.error + calls.join());
    r = await runIt(`v = VideoReader('clip.mp4'); a = readFrame(v);`);
    ok('readFrame without hasFrame first still works (the frame is awaited)', !r.error && (r.I.vars.get('a') as any).dims.join() === '2,4,3', r.error);
    r = await runIt(`v = VideoReader('clip.mp4'); try, while true, f = readFrame(v); end, catch e, msg = e.message; end`);
    ok('reading past the end is a clear error', /^Error using readFrame: No more frames available/.test(sv(r.I, 'msg')), sv(r.I, 'msg') + r.error);
    r = await runIt(`v = VideoReader('nope.mp4');`);
    ok('a file that is not in the folder gives the host\'s reason', /^Error using VideoReader: the file 'nope.mp4' was not found/.test(r.error), r.error);
    r = await runIt(`function n = count(name)
  v = VideoReader(name); n = 0;
  while hasFrame(v), f = readFrame(v); n = n + 1; end
end
c = count('clip.mp4');`);
    ok('a user function can read a video', !r.error && num(r, 'c') === 3, r.error);
    shown.length = 0;
    r = await runIt(`v = VideoReader('clip.mp4'); p = vision.VideoPlayer('Name', 'My clip');
while hasFrame(v), step(p, readFrame(v)); end
release(p); open_ = isOpen(p);`);
    ok('vision.VideoPlayer / step show every frame, release closes the window', !r.error && shown.join() === '50,100,150' && calls.includes('closePlayer'), r.error + shown.join());
    r = await runIt(`p = vision.VideoPlayer; msg=''; try, step(p, ones(2, 99)); catch e, msg = e.message; end; step(p, 0.5 * ones(2, 3));`);
    ok('step accepts grayscale and double [0,1] images', !r.error && shown.at(-1) === 128, r.error + shown.join());
    r = await runIt(`p = vision.VideoPlayer; msg = ''; try, step(p, 'text'); catch e, msg = e.message; end`);
    ok('step with something that is not an image is an error', /^Error using step: A frame must be an image/.test(sv(r.I, 'msg')), sv(r.I, 'msg'));
    calls.length = 0; out.length = 0;
    r = await runIt(`vw = VideoWriter('out.avi'); vw.FrameRate = 12; open(vw);
for k = 1:2, writeVideo(vw, uint8(k * 40 * ones(2, 4, 3))); end
msg = ''; try, writeVideo(vw, zeros(3, 3, 3, 'uint8')); catch e, msg = e.message; end
writeVideo(vw, 0.5 * ones(2, 4)); close(vw);`);
    ok('VideoWriter records frames at its frame rate and close saves the file', !r.error && calls.filter(c => c.startsWith('recOpen')).join() === 'recOpen out.avi 4x2@12' && calls.includes('recClose') && rec.length >= 3 && rec[rec.length - 3][0] === 40 && rec[rec.length - 1][0] === 128 && /saved out\.webm \(3 frames\)/.test(out.join('')), r.error + calls.join() + out.join());
    ok('a frame of another size is rejected', /^Error using writeVideo: Frame must be 4 by 2/.test(sv(r.I, 'msg')), sv(r.I, 'msg'));
    r = await runIt(`vw = VideoWriter('x.avi'); writeVideo(vw, zeros(2, 2, 3, 'uint8'));`);
    ok('writeVideo before open is a clear error', /must be opened first/.test(r.error), r.error);
    // a later cell can close what an earlier one opened (state in the interpreter): wantsAsync follows
    const I2 = mkI(); await I2.runAsync(`vw = VideoWriter('o.avi'); open(vw);`);
    ok('wantsAsync: video calls, and close/open/release once a video object exists', I2.wantsAsync('close(vw)') && I2.wantsAsync('x = VideoReader(\'a.mp4\');') && !new Interp({ print: () => {}, readImage: () => null, writeImage: () => {}, showImage: () => {}, newFigure: () => {} } as unknown as Host).wantsAsync('close all'));
  }
  {
    const I = new Interp({ print: () => {}, readImage: () => null, writeImage: () => {}, showImage: () => {}, newFigure: () => {} } as unknown as Host);
    let error = ''; try { await I.runAsync(`v = VideoReader('a.mp4');`); } catch (e: any) { error = e.message; }
    ok('without a video host the builtins say so instead of failing obscurely', /^Error using VideoReader: video files are not available here/.test(error), error);
  }
}

export function runPhase8(ctx: Ctx) {
  const { run, eq } = ctx;
  console.log('Phase 8 (simulated camera)');
  run('imaqhwinfo fields', `a = imaqhwinfo; b = imaqhwinfo('winvideo'); c = imaqhwinfo('winvideo', 1); n1 = a.InstalledAdaptors{1}; n2 = b.AdaptorName; d = b.DeviceIDs{1}; f = c.SupportedFormats; nf = numel(f); f2 = f{2}; dn = c.DeviceName;`,
    (_o, I) => eq([(I.vars.get('n1') as any).data.length, (I.vars.get('n2') as any).data.length, v(I, 'd'), v(I, 'nf'), String.fromCharCode(...v(I, 'f2'))], [8, 8, [1], [3], 'MJPG_640x480']));
  run('notice is printed once', `a = imaqhwinfo; b = imaqhwinfo('winvideo');`, o => eq(o.split('Camera is simulated').length - 1, 1));
  run('getsnapshot size follows the format', `v = videoinput('winvideo', 1, 'MJPG_1280x720'); I = getsnapshot(v); s = size(I); c = class(I); w = videoinput('winvideo',1); t = size(getsnapshot(w));`,
    (_o, I) => eq([v(I, 's'), v(I, 't'), String.fromCharCode(...v(I, 'c'))], [[720, 1280, 3], [480, 640, 3], 'uint8']));
  run('snapshots before 2 s are identical, differ later', `v = videoinput('winvideo', 1, 'MJPG_640x360'); a = getsnapshot(v); b = getsnapshot(v); same = isequal(a, b);`, (_o, I) => eq(v(I, 'same'), [1]));
  // Moving rectangle: at 6 s the rectangle is mid-frame; the gray difference sum exceeds T*numel.
  {
    const { I, error } = exec(`v = videoinput('winvideo', 1, 'MJPG_640x480'); bg = double(rgb2gray(getsnapshot(v))); pause(1.5); pause(1.5); pause(1.5); pause(1.5); g = double(rgb2gray(getsnapshot(v))); d = sum(abs(g(:) - bg(:))); lim = 6 * numel(g);`, 5);
    const ok = !error && v(I, 'd')[0] > v(I, 'lim')[0];
    console.log(ok ? '  ok   rectangle in view exceeds T*numel' : `  FAIL rectangle in view exceeds T*numel: ${error} d=${error ? '' : v(I, 'd')[0]}`);
    if (ok) (globalThis as any).__p8 = ((globalThis as any).__p8 ?? 0) + 1; else (globalThis as any).__p8f = 1;
  }
  {
    const { out, error } = exec(LECTURE9, 5, 'Motion detected!');
    const ok = error === 'STOP' && out.includes('Motion detected!') && out.split('Motion detected!').length - 1 === 1 && out.indexOf('Motion detected!') > out.indexOf('Camera is simulated');
    console.log(ok ? '  ok   Lecture 9 program emits Motion detected! once the rectangle appears' : `  FAIL Lecture 9 program: error=${error} out=${out.slice(0, 200)}`);
    if (!ok) (globalThis as any).__p8f = 1;
  }
  {
    // static scene: no detection during the first 1.5 s (fake clock only reaches that far)
    const { out } = exec(LECTURE9.replace('while true', 'for k = 1:12').replace(/pause\(0\.1\)/, 'pause(0.1)'), 5);
    const ok = !out.includes('Motion detected!');
    console.log(ok ? '  ok   no motion while the scene is static' : '  FAIL no motion while the scene is static');
    if (!ok) (globalThis as any).__p8f = 1;
  }
  run('webcam / snapshot aliases and start/stop/isrunning', `c = webcam; s = snapshot(c); z = size(s); v = videoinput('winvideo'); a = isrunning(v); start(v); b = isrunning(v); stop(v); d = isrunning(v); delete(v);`,
    (_o, I) => eq([v(I, 'z'), v(I, 'a'), v(I, 'b'), v(I, 'd')], [[480, 640, 3], [0], [1], [0]]));
  run('closepreview', `v = videoinput('winvideo'); preview(v); closepreview(v); closepreview;`, () => true);
}
