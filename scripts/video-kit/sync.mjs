// Board words <-> voice time. Pure functions (no Chromium, no files): used by render.mjs and unit-tested in scripts/video-engine.test.mjs.
//
// The voice is made run by run (one wav per language/math run, see audio.py). audio.py measures for every run the voiced span [ls, le] and the
// pauses inside it (and, for external audio that comes with word timings, the words). Here a LETTER axis is laid over the spoken text of the item:
//   run j covers letters [A_j, A_j + L_j]; anchors (letter position -> time) come from the run's voiced span, its matched pauses and, if present, its words.
// Every board unit (a word, a formula, a table cell, a code line) has a spoken weight (sw, from the engine: letters of what is SAID for that
// display token), so a formula that is displayed with 5 characters but spoken as "two to the power eight" gets the time of its spoken form,
// a blank "______" gets the time of "blank one", "ACS352" the time of "A C S three five two", and so on.
// Code is not tied to the voice (the voice says one short sentence): it is written at a fixed speed.

export const CODE_CPS = 32;           // code characters written per second
export const CODE_MIN = 3, CODE_MAX = 14;
// The pen writes a word in WRITE_FRAC of the time the voice needs for it, so it finishes just before the voice does (it used to linger on every word).
// ONE constant: render.mjs applies it to every unit span of the voice-timed items (code is fixed-speed and is not touched).
export const WRITE_FRAC = 0.85, WRITE_MIN = 0.12;   // seconds a word takes at least
// Countdown before an answer reveal (an item with pauseBefore): drawn by compose.py inside the existing silence, so it changes no timing.
export const COUNT_MAX = 3, COUNT_MIN_WINDOW = 1;
/**
 * items: storyboard items of one scene; times: their timeline entries ({t0, speech}); pages: layout pages ([{items:[indexes]}], index 0 of a page is the title).
 * -> [{page, item, start, end, n}] : n one-second digits ending just before the answer appears. A window shorter than 1 s is skipped.
 */
export function countdownPlan(items, times, pages, writing = "highlight") {
  const out = [];
  items.forEach((it, i) => {
    if (!(it.pauseBefore > 0) || i === 0) return;
    let page = pages.findIndex((p, k) => p.items.slice(k ? 1 : 0).includes(i));
    if (page < 0) return;
    const from = times[i - 1].speech[1] + 0.15;
    let end = times[i].speech[0] - (writing === "highlight" ? 0.45 : 0.1);   // the answer starts to show
    if (page > 0 && pages[page].items[1] === i) { page--; end = Math.min(end, times[i].t0 - 1.6); }   // new page: finish before the eraser
    const n = Math.min(COUNT_MAX, Math.floor(end - from + 0.05));
    if (end - from < COUNT_MIN_WINDOW || n < 1) return;
    out.push({ page, item: i, start: +Math.max(from, end - n).toFixed(3), end: +end.toFixed(3), n });
  });
  return out;
}

export const letters = (s) => (String(s).match(/[\p{L}\p{N}]/gu) || []).length;
const PUNCT = /[،,.;:؛؟?!]/;

/** Letter positions (in the run text) after which the voice is expected to pause (punctuation), not counting the end of the run. */
export function expectedPauses(text) {
  const out = []; let n = 0; const L = letters(text);
  for (const ch of String(text)) {
    if (/[\p{L}\p{N}]/u.test(ch)) n++;
    else if (PUNCT.test(ch) && n > 0 && n < L && out[out.length - 1] !== n) out.push(n);
  }
  return out;
}

/** Match expected pauses (letter fraction) with detected silences (time fraction); monotone DP. Returns [[expectedIdx, detectedIdx], ...]. */
export function matchPauses(exp, det) {
  const K = exp.length, M = det.length;
  if (!K || !M) return [];
  const SKIP_E = 0.06, SKIP_D = 0.03, MAXD = 0.2;
  const C = Array.from({ length: K + 1 }, () => new Float64Array(M + 1)), B = Array.from({ length: K + 1 }, () => new Int8Array(M + 1));
  for (let i = 1; i <= K; i++) { C[i][0] = i * SKIP_E; B[i][0] = 1; }
  for (let j = 1; j <= M; j++) { C[0][j] = j * SKIP_D; B[0][j] = 2; }
  for (let i = 1; i <= K; i++) for (let j = 1; j <= M; j++) {
    const d = Math.abs(exp[i - 1] - det[j - 1]);
    let best = C[i - 1][j] + SKIP_E, bt = 1;
    if (C[i][j - 1] + SKIP_D < best) { best = C[i][j - 1] + SKIP_D; bt = 2; }
    if (d <= MAXD && C[i - 1][j - 1] + d < best) { best = C[i - 1][j - 1] + d; bt = 3; }
    C[i][j] = best; B[i][j] = bt;
  }
  const out = []; let i = K, j = M;
  while (i > 0 || j > 0) { const b = B[i][j]; if (b === 3) { out.push([i - 1, j - 1]); i--; j--; } else if (b === 1) i--; else j--; }
  return out.reverse();
}

/** Anchors [[letterPos, time], ...] (non-decreasing in both) for one run. `run` = {text, ls, le, p:[[a,b]...], w?:[[s,e]...]} (times in scene seconds). */
export function runAnchors(run) {
  const L = letters(run.text);
  if (!L) return [];
  const a = [[0, run.ls]];
  const wordsTxt = String(run.text).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (run.w && run.w.length >= 2 && wordsTxt.length >= 1) {
    // external word timings: one timing per spoken word (when the counts differ the index is scaled)
    let n = 0;
    wordsTxt.forEach((w, k) => {
      const t = run.w[Math.min(run.w.length - 1, Math.round(wordsTxt.length === 1 ? 0 : k * (run.w.length - 1) / (wordsTxt.length - 1)))];
      a.push([n, t[0]]); n += letters(w); a.push([n, t[1]]);
    });
  } else if (run.p && run.p.length) {
    const exp = expectedPauses(run.text), span = Math.max(1e-6, run.le - run.ls);
    const det = run.p.map(([s, e]) => ((s + e) / 2 - run.ls) / span);
    for (const [ei, di] of matchPauses(exp.map((x) => x / L), det)) a.push([exp[ei], run.p[di][0]], [exp[ei], run.p[di][1]]);
  }
  a.push([L, run.le]);
  // enforce monotone time
  for (let i = 1; i < a.length; i++) { if (a[i][1] < a[i - 1][1]) a[i][1] = a[i - 1][1]; if (a[i][0] < a[i - 1][0]) a[i][0] = a[i - 1][0]; }
  return a;
}

/** Global letter->time map over all runs of an item. */
export function buildMap(runs) {
  const anchors = []; let A = 0;
  for (const r of runs) { const L = letters(r.text); if (!L) continue; for (const [p, t] of runAnchors(r)) anchors.push([A + p, t]); A += L; }
  for (let i = 1; i < anchors.length; i++) if (anchors[i][1] < anchors[i - 1][1]) anchors[i][1] = anchors[i - 1][1];
  const T = (c, side) => {   // side "start": time when the voice resumes at letter c; "end": time when the voice reaches c
    if (!anchors.length) return 0;
    if (c <= anchors[0][0]) return anchors[0][1];
    const last = anchors[anchors.length - 1];
    if (c >= last[0]) return last[1];
    let lo = 0, hi = anchors.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (anchors[m][0] <= c) lo = m; else hi = m; }
    // anchors with the same letter position (a pause): pick the side
    let i = lo; if (anchors[i][0] === c) { if (side === "start") while (i + 1 < anchors.length && anchors[i + 1][0] === c) i++; else while (i > 0 && anchors[i - 1][0] === c) i--; return anchors[i][1]; }
    const [p0, t0] = anchors[lo], [p1, t1] = anchors[hi];
    return t0 + (t1 - t0) * (c - p0) / Math.max(1e-9, p1 - p0);
  };
  return { T, total: A, start: anchors[0]?.[1] ?? 0, end: anchors[anchors.length - 1]?.[1] ?? 0 };
}

/**
 * Time span of every board unit of one item.
 *  item   : storyboard item ({k, sw?, md?})
 *  units  : [{n: display tokens covered, len: displayed characters}]  (from the board DOM)
 *  tl     : timeline item ({t0, dur, runs:[{text,ls,le,p,w?}], speech:[a,b]})
 * returns {spans:[[ts,te],...], mode:"voice"|"fixed"|"fallback", speech:[a,b]}
 */
export function unitSpans(item, units, tl) {
  const n = units.length, t0 = tl.t0, end = t0 + tl.dur;
  const speech = tl.speech && tl.speech.length === 2 ? tl.speech : [t0, end];
  if (!n) return { spans: [], mode: "voice", speech };
  if (item.k === "code") {
    const total = units.reduce((a, u) => a + Math.max(1, u.len), 0), dur = Math.min(CODE_MAX, Math.max(CODE_MIN, total / CODE_CPS));
    let c = 0, s0 = t0 + 0.25, d = dur;
    if (Array.isArray(tl.fit)) { s0 = tl.fit[0]; d = Math.max(0.8, Math.min(dur, tl.fit[1] - tl.fit[0])); }   // whole-part audio cannot be stretched: the code is written inside the time the item has
    return { spans: units.map((u) => { const a = s0 + d * c / total; c += Math.max(1, u.len); return [a, s0 + d * c / total]; }), mode: "fixed", speech: [s0, s0 + d] };
  }
  const runs = (tl.runs || []).filter((r) => letters(r.text));
  const map = runs.length ? buildMap(runs) : null;
  if (n === 1 || !map || !map.total) {
    // one unit (formula, line, single word): it takes the whole spoken span
    const s = map ? [map.start, map.end] : speech;
    return { spans: units.map(() => [s[0], s[1]]), mode: map ? "voice" : "fallback", speech: s };
  }
  // weights per unit
  const cover = units.reduce((a, u) => a + (u.n || 1), 0);
  let w;
  if (Array.isArray(item.sw) && item.sw.length === cover) { let i = 0; w = units.map((u) => { let s = 0; for (let k = 0; k < (u.n || 1); k++) s += item.sw[i++]; return s; }); }
  else w = units.map((u) => Math.max(1, u.len));
  const mode = Array.isArray(item.sw) && item.sw.length === cover ? "voice" : "fallback";
  let W = w.reduce((a, b) => a + b, 0);
  if (W <= 0) { w = units.map(() => 1); W = n; }
  const scale = map.total / W; let c = 0; const spans = [];
  for (const x of w) { const c0 = c * scale; c += x; const c1 = c * scale; spans.push([map.T(c0, "start"), map.T(c1, "end")]); }
  for (let i = 0; i < n; i++) {   // monotone, te >= ts
    if (i && spans[i][0] < spans[i - 1][0]) spans[i][0] = spans[i - 1][0];
    if (spans[i][1] < spans[i][0]) spans[i][1] = spans[i][0];
  }
  if (item.k !== "table") for (let i = 0; i < n; i++) {   // faster writing: start with the voice, end WRITE_FRAC of the way through the word (never shorter than WRITE_MIN, never past the next word)
    const [a, b] = spans[i], d = b - a; if (d <= WRITE_MIN) continue;
    spans[i][1] = a + Math.max(WRITE_MIN, d * WRITE_FRAC);
  }
  return { spans, mode, speech: [map.start, map.end] };
}

/** Time the item needs when it contains code written at a fixed speed (audio.py pads the item to this). */
export function codeSeconds(chars) { return Math.min(CODE_MAX, Math.max(CODE_MIN, chars / CODE_CPS)) + 0.5; }
