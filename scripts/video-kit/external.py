# External (professional) voice-over: audio the user made elsewhere (ElevenLabs, another TTS, a recording) from the VOICE SCRIPT.
# Pure helpers + ExternalProvider; imported by audio.py (voice == "external") and unit-tested from scripts/video-engine.test.mjs.
#
# Files in ext/ (segment id = p{part}-{scene id}-i{item}, see formatVoiceScript in video-engine.ts):
#   {id}.{mp3|wav|m4a|ogg|flac}     one file per segment, optional {id}.json / {id}.srt  (times in seconds, relative to that file)
#   part{N}.{mp3|wav|...}           one file for the whole part (segments in script order), optional part{N}.json / part{N}.srt
# Timings (all optional; the best one present is used):
#   words.json : [{"w":"word","s":0.12,"e":0.40},...] | {"words":[...]} (keys w|word|text, s|start, e|end) | [[s,e],...]
#                | ElevenLabs {"characters":[...],"character_start_times_seconds":[...],"character_end_times_seconds":[...]} (also under "alignment")
#   .srt       : standard captions; a cue is spread over its words by letter count (phrase-level accuracy)
#   nothing    : the pauses of the audio are matched with the punctuation of the script (what the offline voice does too)
# Several errors are reported together (ExtError.errors) so the user can fix everything in one go.
import json, os, re, glob, subprocess, tempfile
import numpy as np, soundfile as sf

SR = 22050
EXTS = ("mp3", "wav", "m4a", "ogg", "flac", "aac", "opus")
SEC_PER_LETTER = {"en": 0.075, "ar": 0.09}
RATIO_MIN, RATIO_MAX = 0.35, 3.0            # voiced seconds / expected seconds (plus a fixed slack for short segments): outside -> the audio does not belong to this script
LEAD_KEEP, TAIL_KEEP = 0.12, 0.35           # silence kept around a segment

class ExtError(Exception):
    def __init__(self, errors):
        self.errors = errors if isinstance(errors, list) else [errors]
        super().__init__("; ".join(self.errors))

def letters(s): return len(re.findall(r"[^\W_]", str(s)))

def segments(sb):
    """Same rule as voiceSegments() in video-engine.ts: one segment per item that has spoken text."""
    out = []
    for sc in sb["scenes"]:
        for i, it in enumerate(sc["items"]):
            say = [r for r in it.get("say", []) if r.get("text", "").strip()]
            text = " ".join(r["text"].strip() for r in say)
            if not letters(text): continue
            ar = any(r.get("lang") == "ar" for r in say)
            out.append({"id": f"p{sb['part']['i']}-{sc['id']}-i{i}", "scene": sc["id"], "item": i, "text": text, "letters": letters(text),
                        "words": len(text.split()), "lang": "ar" if ar else "en", "sec": letters(text) * SEC_PER_LETTER["ar" if ar else "en"]})
    return out

# ------------------------------------------------------------------ timings
def _num(v): return float(v)

def parse_timed(src, ext):
    """words.json / SRT text -> [(start, end, word_or_None), ...] in seconds."""
    if ext == "json":
        d = json.loads(src)
        if isinstance(d, dict):
            al = d.get("alignment") or d.get("normalized_alignment") or d
            if "characters" in al and "character_start_times_seconds" in al:
                ch, a, b = al["characters"], al["character_start_times_seconds"], al["character_end_times_seconds"]
                if not (len(ch) == len(a) == len(b)): raise ValueError("characters / start / end arrays have different lengths")
                out, cur = [], None
                for c, s, e in zip(ch, a, b):
                    if c.isspace():
                        if cur: out.append(tuple(cur)); cur = None
                    elif cur is None: cur = [_num(s), _num(e), c]
                    else: cur[1] = _num(e); cur[2] += c
                if cur: out.append(tuple(cur))
                return out
            d = d.get("words", d.get("segments"))
            if d is None: raise ValueError('expected a list, or an object with "words"')
        out = []
        for w in d:
            if isinstance(w, dict):
                s = w.get("s", w.get("start")); e = w.get("e", w.get("end")); t = w.get("w", w.get("word", w.get("text")))
                if s is None or e is None: raise ValueError(f"a word has no start/end: {json.dumps(w, ensure_ascii=False)[:80]}")
                out.append((_num(s), _num(e), str(t).strip() if t is not None else None))
            else: out.append((_num(w[0]), _num(w[1]), None))
        return out
    out = []
    for blk in re.split(r"\n\s*\n", src.strip().replace("\r", "").lstrip("﻿")):
        ln = [l for l in blk.split("\n") if l.strip()]; tm = next((l for l in ln if "-->" in l), None)
        if not tm: continue
        def sec(t): return sum(float(p) * m for p, m in zip(reversed(t.strip().replace(",", ".").split(":")), (1, 60, 3600)))
        a, b = [sec(t.split()[0]) for t in tm.split("-->")]
        ws = re.sub(r"<[^>]+>", "", " ".join(ln[ln.index(tm) + 1:])).split(); L = [max(1, letters(w)) for w in ws]; S = sum(L); c = 0
        for w, l in zip(ws, L): out.append((round(a + (b - a) * c / S, 3), round(a + (b - a) * (c + l) / S, 3), w)); c += l
    return out

def parse_words(src, ext, text=""):
    """[[start, end], ...] only (kept for the remote provider in audio.py)."""
    return [[s, e] for s, e, _ in parse_timed(src, ext)]

def check_timed(tw, dur, label):
    if not tw: raise ExtError(f"{label}: the timings file has no words")
    if any(e < s for s, e, _ in tw): raise ExtError(f"{label}: a word ends before it starts (timings must be seconds, start <= end)")
    if any(tw[i + 1][0] < tw[i][0] - 0.05 for i in range(len(tw) - 1)): raise ExtError(f"{label}: word times are not in increasing order")
    if tw[-1][1] > dur * 20 + 5: raise ExtError(f"{label}: the last word ends at {tw[-1][1]:.0f} s but the audio is {dur:.1f} s long - are the times in milliseconds? Use seconds.")
    if tw[-1][1] > dur + 1.5: raise ExtError(f"{label}: the timings run to {tw[-1][1]:.1f} s but the audio is only {dur:.1f} s long (the timings belong to another file?)")

# ------------------------------------------------------------------ audio
def load_audio(path):
    with tempfile.TemporaryDirectory() as d:
        r = subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", path, "-ar", str(SR), "-ac", "1", d + "/o.wav"], capture_output=True)
        if r.returncode != 0: raise ExtError(f"{os.path.basename(path)}: cannot be decoded as audio ({r.stderr.decode(errors='ignore').strip()[:120]})")
        x, _ = sf.read(d + "/o.wav", dtype="float32")
    return x.astype(np.float32)

def energy_db(x, sr=SR):
    h = int(sr * 0.01); n = len(x) // h
    if n < 3: return np.zeros(0)
    return 20 * np.log10(np.sqrt((x[:n * h].reshape(n, h) ** 2).mean(1)) + 1e-7)

def voiced(x, sr=SR):
    """(start, end) in seconds of the voice, and the silences >= min_sil inside it as [(s, e), ...] (10 ms frames, 38 dB under the loud parts)."""
    db = energy_db(x, sr)
    if not len(db): return 0.0, len(x) / sr
    v = db > max(np.percentile(db, 95) - 38, -62); idx = np.flatnonzero(v)
    return (idx[0] * 0.01, (idx[-1] + 1) * 0.01) if len(idx) else (0.0, len(x) / sr)

def silences(x, a, b, min_sil=0.3, sr=SR):
    db = energy_db(x, sr); v = db > max(np.percentile(db, 95) - 38, -62); out = []; i = int(a * 100); end = int(b * 100)
    while i < end:
        if v[i]: i += 1; continue
        j = i
        while j < end and not v[j]: j += 1
        if (j - i) * 0.01 >= min_sil: out.append((i * 0.01, j * 0.01))
        i = j
    return out

def split_points(sil, fracs, a, b, max_off=0.15):
    """Choose one silence per boundary (increasing) so that the boundaries sit where the script's letter fractions say.
    sil: [(s, e)], fracs: expected fraction (0..1) of the voiced span for each of the K-1 boundaries. Returns the chosen silence indices or raises."""
    K, M, span = len(fracs), len(sil), max(1e-6, b - a)
    if K == 0: return []
    if M < K: raise ExtError(f"found {M} pauses of 0.3 s or more but {K} are needed between the {K + 1} segments: leave about 1 s of silence between segments (or the audio is incomplete)")
    cost = lambda j, i: abs(((sil[i][0] + sil[i][1]) / 2 - a) / span - fracs[j]) + 0.15 * max(0.0, 1.0 - (sil[i][1] - sil[i][0]))
    INF = 1e9; dp = [[INF] * M for _ in range(K)]; bk = [[-1] * M for _ in range(K)]
    for i in range(M): dp[0][i] = cost(0, i)
    for j in range(1, K):
        best, bi = INF, -1
        for i in range(M):
            if i > 0 and dp[j - 1][i - 1] < best: best, bi = dp[j - 1][i - 1], i - 1
            if best < INF: dp[j][i] = best + cost(j, i); bk[j][i] = bi
    i = int(np.argmin(dp[K - 1])); pick = [i]
    if dp[K - 1][i] >= INF: raise ExtError("the pauses of the audio cannot be matched with the script (too few usable silences)")
    for j in range(K - 1, 0, -1): i = bk[j][i]; pick.append(i)
    pick.reverse()
    return pick

# ------------------------------------------------------------------ provider
class ExternalProvider:
    def __init__(self, sb, ext_dir="ext", profile=None, allow_missing=False):
        self.sb, self.dir, self.profile, self.allow_missing = sb, ext_dir, profile, allow_missing
        self.segs = segments(sb); self.part = sb["part"]["i"]; self.items = {}; self.warn = []

    def _find(self, stem):
        for e in EXTS:
            p = os.path.join(self.dir, f"{stem}.{e}")
            if os.path.exists(p): return p
        return None

    def _timing(self, stem):
        for e in ("json", "srt"):
            p = os.path.join(self.dir, f"{stem}.{e}")
            if os.path.exists(p):
                try: return parse_timed(open(p, encoding="utf-8-sig").read(), e), e, os.path.basename(p)
                except (ValueError, KeyError, TypeError, json.JSONDecodeError) as ex: raise ExtError(f"{os.path.basename(p)}: cannot be read as {'words.json' if e == 'json' else 'SRT'} ({ex})")
        return None, None, None

    def prepare(self):
        """Read everything and validate it; fills self.items[(scene, item)] = (samples, run_meta). Raises ExtError with ALL problems."""
        errors = []
        if not os.path.isdir(self.dir): raise ExtError(f"the folder ~/lessonvideo/{self.dir}/ does not exist: copy the voice-over files into it")
        files = sorted(os.listdir(self.dir)); stems = {os.path.splitext(f)[0] for f in files if os.path.splitext(f)[1][1:].lower() in EXTS}
        mine = f"part{self.part}"
        whole = self._find(mine); per = {s["id"]: self._find(s["id"]) for s in self.segs}
        other = sorted(s for s in stems if re.fullmatch(r"part\d+", s) and s != mine) + sorted(s for s in stems if re.fullmatch(r"p\d+-.+", s) and not s.startswith(f"p{self.part}-"))
        if not whole and not any(per.values()):
            raise ExtError([f"no audio for part {self.part} in ~/lessonvideo/{self.dir}/: expected {mine}.mp3 (one file) or {self.segs[0]['id']}.mp3 ... (one per segment)"] +
                           ([f"found files of another part: {', '.join(other[:6])} - this is part {self.part}; call create_lesson_video with the matching part"] if other else []))
        if other: self.warn.append(f"ignored files of other parts: {', '.join(other[:6])}")
        if whole and any(per.values()): self.warn.append(f"both {mine} and per-segment files found: the per-segment files are used where they exist, {mine} for the rest")
        ids = {s["id"] for s in self.segs}
        extra = [s for s in stems if s not in ids and s != mine and s not in other]
        if extra: self.warn.append(f"ignored files that match no segment of part {self.part}: {', '.join(sorted(extra)[:6])}")
        todo = [s for s in self.segs if not per[s["id"]]]
        res = {}
        for s in self.segs:                                       # one file per segment
            if not per[s["id"]]: continue
            try:
                x = load_audio(per[s["id"]]); tw, te, tn = self._timing(s["id"])
                if tw: check_timed(tw, len(x) / SR, tn)
                res[s["id"]] = (x, [(a, b) for a, b, _ in tw] if tw else None)
            except ExtError as e: errors += e.errors
        if todo and whole:                                        # one file for the part: split it
            try: res.update(self._split(whole, todo))
            except ExtError as e: errors += e.errors
        elif todo and not whole:
            miss = [s["id"] for s in todo]
            if self.allow_missing: self.warn.append(f"{len(miss)} segment(s) have no audio and use the offline voice: {', '.join(miss[:8])}")
            else: errors.append(f"{len(miss)} of {len(self.segs)} segments have no audio file: {', '.join(miss[:8])}{' ...' if len(miss) > 8 else ''} (name each file exactly like its id, or give one {mine}.mp3)")
        for s in self.segs:                                       # validate + trim every segment
            if s["id"] not in res: continue
            x, w = res[s["id"]]
            try: self.items[(s["scene"], s["item"])] = self._finish(s, x, w)
            except ExtError as e: errors += e.errors
        if errors: raise ExtError(errors)
        return self

    def _split(self, path, todo):
        name = os.path.basename(path); x = load_audio(path); dur = len(x) / SR
        a, b = voiced(x); tw, te, tn = self._timing(f"part{self.part}")
        if len(todo) != len(self.segs): raise ExtError(f"{name}: a whole-part file cannot be combined with per-segment files for only some segments; give all segments in {name} or one file per segment")
        total = sum(s["letters"] for s in todo); cum = np.cumsum([s["letters"] for s in todo]) / total
        exp = total * np.mean([SEC_PER_LETTER[s["lang"]] for s in todo])
        if not (max(0.2, exp * RATIO_MIN - 1) <= b - a <= exp * (RATIO_MAX + 0.5) + 3): raise ExtError(f"{name}: the voice is {b - a:.0f} s long but the script of part {self.part} needs about {exp:.0f} s ({len(todo)} segments)")
        cuts = []                                                 # time of the cut between segment k and k+1
        if tw:
            check_timed(tw, dur, tn)
            L = [letters(t) if t else 1 for _, _, t in tw]; tl = np.cumsum(L) / max(1, sum(L))
            if sum(L) and abs(sum(L) / total - 1) > 0.25 and all(t for _, _, t in tw): raise ExtError(f"{tn}: {len(tw)} words / {sum(L)} letters but the script of part {self.part} has {sum(len(s['text'].split()) for s in todo)} words / {total} letters (timings of another text?)")
            if not all(t for _, _, t in tw) and abs(len(tw) / sum(s["words"] for s in todo) - 1) > 0.2: raise ExtError(f"{tn}: {len(tw)} words but the script of part {self.part} has {sum(s['words'] for s in todo)}")
            for j, f in enumerate(cum[:-1]):
                idx = int(np.searchsorted(tl, f + 1e-9, side="right")) - 1; idx = max(0, min(idx, len(tw) - 2))   # last word whose cumulative letters <= the boundary (a trailing "." goes with its segment)
                cuts.append((tw[idx][1] + tw[idx + 1][0]) / 2 if tw[idx + 1][0] > tw[idx][1] else tw[idx][1])
            if te == "srt" or any(s_[2] is None for s_ in tw):   # phrase-level timings: a cue can span two segments, so snap each cut to the real pause nearby
                sil = silences(x, a, b, 0.25)
                try:                                              # one increasing assignment of silences to cuts (keeps tiny segments between two cuts apart)
                    pick = split_points(sil, [(c - a) / max(1e-6, b - a) for c in cuts], a, b)
                    cuts = [(sil[i][0] + sil[i][1]) / 2 if abs((sil[i][0] + sil[i][1]) / 2 - c) <= 3.0 else c for i, c in zip(pick, cuts)]
                except ExtError: pass                             # not enough pauses: keep the estimated cuts
            ranges = [(0 if j == 0 else cuts[j - 1], dur if j == len(todo) - 1 else cuts[j]) for j in range(len(todo))]
        else:
            sil = silences(x, a, b, 0.3); pick = split_points(sil, list(cum[:-1]), a, b)
            for j, i in enumerate(pick):
                mid = (sil[i][0] + sil[i][1]) / 2
                if abs((mid - a) / max(1e-6, b - a) - cum[j]) > 0.15: raise ExtError(f"{name}: cannot find the pause after segment {todo[j]['id']} (expected near {a + cum[j] * (b - a):.0f} s): leave about 1 s of silence between segments, or give words.json / .srt")
                cuts.append(mid)
            ranges = [(0 if j == 0 else cuts[j - 1], dur if j == len(todo) - 1 else cuts[j]) for j in range(len(todo))]
        out = {}
        for s, (t0, t1) in zip(todo, ranges):
            seg = x[int(t0 * SR):int(t1 * SR)]
            ws = [(max(0.0, ws_ - t0), max(0.0, we - t0)) for ws_, we, _ in tw if t0 - 1e-6 <= (ws_ + we) / 2 < t1] if tw else None
            out[s["id"]] = (seg, ws or None)
        return out

    def _finish(self, s, x, words):
        ls, le = voiced(x)
        if le - ls < 0.2: raise ExtError(f"{s['id']}: the audio is silent or too short ({le - ls:.1f} s)")
        lo, hi = max(0.2, s["sec"] * RATIO_MIN - 0.3), s["sec"] * RATIO_MAX + 2.5
        if not (lo <= le - ls <= hi): raise ExtError(f"{s['id']}: the voice is {le - ls:.1f} s but the script ({s['letters']} letters) needs about {max(1, round(s['sec']))} s - audio too {'short' if le - ls < lo else 'long'}; is it the right segment?")
        st = max(0.0, ls - LEAD_KEEP); en = min(len(x) / SR, le + TAIL_KEEP)
        y = x[int(st * SR):int(en * SR)].astype(np.float32)
        w = [(max(0.0, a - st), max(0.0, b - st)) for a, b in words] if words else None
        return y, w

    def has(self, scene, item): return (scene, item) in self.items

    def item(self, scene, item, text, run_meta):
        x, w = self.items[(scene, item)]
        return x, [run_meta({"text": text}, x, 0.0, [list(p) for p in w] if w else None)]
