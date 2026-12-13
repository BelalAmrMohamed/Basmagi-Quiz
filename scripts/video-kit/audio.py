# Voice-over: storyboard.json + layout.json -> audio/*.wav, master.wav, timeline.json
# Provider interface (the storyboard never holds audio): a provider turns runs [{lang,text,role?}] into samples.
#   LocalProvider   : offline sherpa-onnx (Kokoro male for English, Piper kareem + mishkal for Arabic)
#   RemoteProvider  : storyboard["audio"] = {provider, voice, base, ext}: for every run the audio file is
#                     {base}/{sha256(provider|voice|lang|text)}.{ext} (public raw.githubusercontent.com); an item whose files are not all
#                     there is spoken by the local voice instead (one summary WARNING line).
# Resumable: when RUN_DEADLINE (epoch s) is near, exit code 75 (run.sh prints CONTINUE); finished runs are cached in audio/.
import json, os, re, sys, hashlib, subprocess, tempfile, time, warnings
warnings.filterwarnings("ignore")
import numpy as np, soundfile as sf
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from external import ExternalProvider, ExtError, parse_words

SR = 22050
# CPU use (measured on a 1-core sandbox: Kokoro with 2 threads is 30% SLOWER than with 1; 4 threads is 2x slower). One synthesis process per
# core with 1 thread each; env TTS_WORKERS / TTS_THREADS override. With 1 core nothing changes except the thread count.
def _ncpu():
    try: return len(os.sched_getaffinity(0))
    except Exception: return os.cpu_count() or 1
NCPU = _ncpu()
TTS_WORKERS = max(1, int(os.environ.get("TTS_WORKERS", min(NCPU, 4) if NCPU >= 2 else 1)))
TTS_THREADS = max(1, int(os.environ.get("TTS_THREADS", min(2, NCPU) if (TTS_WORKERS == 1 and NCPU >= 2) else 1)))
LEAD, TAIL, GAP, PAGE_GAP, MIN_ITEM = 0.6, 0.5, 0.35, 1.7, 1.2   # PAGE_GAP: silence before the first item of a new page = eraser sweep + clean board + title
CODE_CPS, CODE_MIN, CODE_MAX = 32, 3.0, 14.0                     # code is written at a fixed speed (keep equal to sync.mjs)
MODELS = os.path.expanduser(os.environ.get("MODELS", "~/lessonvideo/models"))
SB = json.load(open("storyboard.json", encoding="utf-8"))
LAY = json.load(open("layout.json"))
os.makedirs("audio", exist_ok=True)
WARN = []
DEADLINE = float(os.environ.get("RUN_DEADLINE", 0) or 0)

def check_time():
    if DEADLINE and time.time() > DEADLINE - 12:
        print("CONTINUE: audio paused at the time budget (cached; run again)", flush=True); sys.exit(75)

def ffmpeg_filter(x, sr, chain):
    with tempfile.TemporaryDirectory() as d:
        sf.write(d + "/i.wav", x, sr)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", d + "/i.wav", "-af", chain, d + "/o.wav"], check=True)
        y, sr2 = sf.read(d + "/o.wav", dtype="float32")
    return y, sr2

def resample(x, sr, to=SR):
    if sr == to: return x
    n = int(len(x) * to / sr)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)

def silence(sec): return np.zeros(int(SR * sec), dtype=np.float32)

def profile(x, sr=SR):
    """Where the voice really is inside one run: (ls, le, pauses) in seconds from the start of x. 10 ms energy frames, threshold 38 dB under the loud parts."""
    h = int(sr * 0.01); n = len(x) // h
    if n < 3: return 0.0, len(x) / sr, []
    db = 20 * np.log10(np.sqrt((x[:n * h].reshape(n, h) ** 2).mean(1)) + 1e-7)
    thr = max(np.percentile(db, 95) - 38, -62); v = db > thr
    idx = np.flatnonzero(v)
    if not len(idx): return 0.0, len(x) / sr, []
    a, b = idx[0], idx[-1] + 1; pauses = []; i = a
    while i < b:
        if v[i]: i += 1; continue
        j = i
        while j < b and not v[j]: j += 1
        if (j - i) * 0.01 >= 0.12: pauses.append([round(i * 0.01, 3), round(j * 0.01, 3)])
        i = j
    return round(a * 0.01, 3), round(b * 0.01, 3), pauses

AR_FX = "highpass=f=70,equalizer=f=250:t=q:w=1:g=2,equalizer=f=3200:t=q:w=1.2:g=3,acompressor=threshold=-22dB:ratio=3:attack=5:release=90,loudnorm=I=-17:TP=-1.5"
EN_FX = "highpass=f=60,acompressor=threshold=-22dB:ratio=2.5:attack=5:release=90,loudnorm=I=-17:TP=-1.5"

# Arabic voice tuning (measured with scripts/video-asr-check.py, see the plan "Arabic voice quality"):
#  GLOSS   : loanwords that mishkal gets wrong are spoken from a hand-vowelled form (storyboard text stays plain)
#  PAUSAL  : words end without case vowels (Egyptian/pausal reading: "سالبة" not "سالبتُ"), which Whisper/people understand better
GLOSS = {"سمبلكس": "سِمْبْلِكْس", "سيمبلكس": "سِمْبْلِكْس", "ميدتيرم": "مِيدْتِيرْم", "فاينل": "فَايْنَلْ", "كويز": "كْوِيزْ", "ديوال": "دُوَالْ"}
PFX = {"": "", "ال": "اَلْ", "وال": "وَالْ", "بال": "بِالْ", "كال": "كَالْ", "فال": "فَالْ", "لل": "لِلْ", "و": "وَ", "ب": "بِ", "ل": "لِ", "ف": "فَ", "ك": "كَ"}
GLOSS_RE = re.compile(r"(?<!\w)(" + "|".join(sorted(PFX, key=len, reverse=True)) + r")(" + "|".join(GLOSS) + r")(?!\w)")
FINAL_VOWEL = re.compile(r"[\u064B-\u0650]+(?=\s|[،,.:;؛؟?!]|$)")
TASH_MODE = os.environ.get("AR_TASH", "none")

class LocalProvider:
    name = "offline"
    def __init__(self, cfg):
        import sherpa_onnx as so
        self.so = so; self.cfg = cfg; self._en = None; self._ar = None; self._tash = None
    def en(self):
        if self._en is None:
            d = MODELS + "/kokoro-en-v0_19"; so = self.so
            self._en = so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(kokoro=so.OfflineTtsKokoroModelConfig(model=d + "/model.onnx", voices=d + "/voices.bin", tokens=d + "/tokens.txt", data_dir=d + "/espeak-ng-data"), num_threads=TTS_THREADS)))
        return self._en
    def ar(self):
        if self._ar is None:
            d = MODELS + "/vits-piper-ar_JO-kareem-medium"; so = self.so
            self._ar = so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(vits=so.OfflineTtsVitsModelConfig(model=d + "/ar_JO-kareem-medium.onnx", tokens=d + "/tokens.txt", data_dir=d + "/espeak-ng-data", noise_scale=float(os.environ.get("AR_NOISE", 0.667)), noise_scale_w=float(os.environ.get("AR_NOISE_W", 0.8)), length_scale=1.0), num_threads=TTS_THREADS)))
        return self._ar
    def _mishkal(self, t):
        if self._tash is None:
            import mishkal.tashkeel as T
            self._tash = T.TashkeelClass()
        return self._tash.tashkeel(t) if re.search(r"[\u0621-\u064A]", t) else t
    def tashkeel(self, t):
        if "gloss" in TASH_MODE:
            out, pos = [], 0
            for m in GLOSS_RE.finditer(t):
                out += [self._mishkal(t[pos:m.start()]), PFX[m.group(1)] + GLOSS[m.group(2)]]; pos = m.end()
            out.append(self._mishkal(t[pos:])); r = " ".join(x.strip() for x in out if x.strip())
        else: r = self._mishkal(t)
        return FINAL_VOWEL.sub("", r) if "pausal" in TASH_MODE else r
    def key(self, run): return f"offline|kokoro{self.cfg.get('en_sid',6)}+kareem|{TASH_MODE}|{run['lang']}|{self.cfg.get('speed',1.0)}|{run['text']}"
    def synth(self, run):
        txt = run["text"].replace("،", ",").replace("؛", ";").replace("؟", "?") if run["lang"] == "en" else run["text"].replace(",", "،").replace("?", "؟")
        txt = re.sub(r"[،,.:;]+\s*\.?$", "", txt).strip()
        if not re.search(r"\w", txt): return silence(0.1)
        if run["lang"] == "ar":
            g = self.ar().generate(self.tashkeel(txt.replace("الـ", "ال")), sid=0, speed=1.0)  # diacritics are added HERE, not in the storyboard
            x, sr = ffmpeg_filter(np.array(g.samples, dtype=np.float32), g.sample_rate, AR_FX)
        else:
            g = self.en().generate(txt, sid=self.cfg.get("en_sid", 6), speed=self.cfg.get("speed", 1.0))
            x, sr = ffmpeg_filter(np.array(g.samples, dtype=np.float32), g.sample_rate, EN_FX)
        return resample(x, sr)

def run_key(provider, voice, lang, text): return hashlib.sha256(f"{provider}|{voice}|{lang}|{text}".encode("utf-8")).hexdigest()

class RemoteProvider:
    """Pre-made AI-voice audio on a public raw.githubusercontent.com folder, addressed by run_key(). Any miss -> the caller falls back."""
    def __init__(self, a):
        self.provider, self.voice, self.base, self.ext = a["provider"], a.get("voice", "default"), a["base"].rstrip("/"), a.get("ext", "mp3")
        self.timings = a.get("timings", ""); self.name = f"{self.provider}:{self.voice}"
    def fetch(self, run):
        k = run_key(self.provider, self.voice, run["lang"], run["text"]); dst = f"audio/dl_{k[:24]}.{self.ext}"
        if not os.path.exists(dst) or os.path.getsize(dst) < 200:
            r = subprocess.run(["curl", "-sfL", "--retry", "2", "--connect-timeout", "10", "--max-time", "40", "-o", dst + ".part", f"{self.base}/{k}.{self.ext}"], capture_output=True)
            if r.returncode != 0 or not os.path.exists(dst + ".part") or os.path.getsize(dst + ".part") < 200:
                if os.path.exists(dst + ".part"): os.remove(dst + ".part")
                raise RuntimeError(f"curl {r.returncode} for {k[:10]}")
            os.rename(dst + ".part", dst)
        return dst
    def words(self, run):
        """Optional external timings next to the audio ({key}.json = [{"w","s","e"}] / [[s,e]], or {key}.srt): [[s,e],...] per word, or None."""
        if not self.timings: return None
        k = run_key(self.provider, self.voice, run["lang"], run["text"]); base = f"audio/dl_{k[:24]}"
        for ext in ("json", "srt"):
            if ext not in self.timings and self.timings != "all": continue
            dst = f"{base}.{ext}"
            if not os.path.exists(dst):
                r = subprocess.run(["curl", "-sfL", "--connect-timeout", "10", "--max-time", "20", "-o", dst, f"{self.base}/{k}.{ext}"], capture_output=True)
                if r.returncode != 0:
                    if os.path.exists(dst): os.remove(dst)
                    continue
            try: return parse_words(open(dst, encoding="utf-8").read(), ext, run["text"])
            except Exception: continue
        return None
    def item(self, runs):
        outs = []; meta = []; off = 0.0
        for r in runs:
            if not re.search(r"\w", r["text"]): continue
            src = self.fetch(r)
            with tempfile.TemporaryDirectory() as d:
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", src, "-ar", str(SR), "-ac", "1", d + "/o.wav"], check=True)
                x, _ = sf.read(d + "/o.wav", dtype="float32")
            pause = 0.26 if re.search(r"[،.,:]\s*\.?$", r["text"]) else 0.12
            outs += [x.astype(np.float32), silence(pause)]
            meta.append(run_meta(r, x, off, self.words(r))); off += len(x) / SR + pause
        return (np.concatenate(outs) if outs else silence(0)), meta

def run_meta(r, x, off, words=None):
    ls, le, p = profile(x)
    m = {"text": r["text"], "ls": round(off + ls, 3), "le": round(off + le, 3), "p": [[round(off + a, 3), round(off + b, 3)] for a, b in p]}
    if words: m["w"] = [[round(off + a, 3), round(off + b, 3)] for a, b in words]
    return m

voice = SB.get("voice", "offline")
remote = None
if voice not in ("offline", "external"):
    try:
        if not SB.get("audio"): raise RuntimeError("no audio manifest in storyboard")
        remote = RemoteProvider(SB["audio"])
    except Exception as e:
        WARN.append(f"voice '{voice}' unavailable ({e}); falling back to offline voice")
ext = None
if voice == "external":
    try: ext = ExternalProvider(SB, (SB.get("audio") or {}).get("dir", "ext"), allow_missing=os.environ.get("EXT_ALLOW_MISSING") == "1").prepare(); WARN.extend(ext.warn)
    except ExtError as e:
        for m in e.errors: print("ERROR:", m, flush=True)
        print("ERROR: external voice-over rejected (see above). Fix the files in ~/lessonvideo/ext/ and run the same command again.", flush=True); sys.exit(2)
speed = 0.9 if SB["lesson"].get("type") == "math" else 1.0
local = None
def get_local():
    global local
    if local is None: local = LocalProvider({"en_sid": int(os.environ.get("EN_SID", 6)), "speed": speed})
    return local

def local_item(runs):
    p = get_local(); parts = []; meta = []; off = 0.0
    for r in runs:
        h = hashlib.sha256(p.key(r).encode()).hexdigest()[:24]; f = f"audio/{h}.npy"
        if os.path.exists(f): x = np.load(f)
        else: check_time(); x = p.synth(r); np.save(f, x)
        pause = 0.26 if re.search(r"[،.,:]\s*\.?$", r["text"]) else 0.12
        parts += [x, silence(pause)]; meta.append(run_meta(r, x, off)); off += len(x) / SR + pause
    return (np.concatenate(parts) if parts else silence(0)), meta

def prefetch_local():
    """Several cores: synthesize every missing run of the offline voice in parallel worker processes first (cached as audio/<key>.npy); the
    sequential pass below then finds everything in the cache. Only for the plain offline voice (no remote / external audio)."""
    if TTS_WORKERS < 2 or remote or ext: return
    p = get_local(); jobs = {}
    for sc in SB["scenes"]:
        for it in sc["items"]:
            for r in it.get("say", []):
                h = hashlib.sha256(p.key(r).encode()).hexdigest()[:24]; f = f"audio/{h}.npy"
                if not os.path.exists(f) and f not in jobs: jobs[f] = r
    if len(jobs) < 2: return
    todo = sorted(jobs.items(), key=lambda kv: -len(kv[1]["text"]))      # longest first: the workers finish together
    import multiprocessing as mp
    stop_at = (DEADLINE - 12) if DEADLINE else 0
    print(f"[audio] {len(todo)} runs to speak, {TTS_WORKERS} workers", flush=True)
    with mp.get_context("fork").Pool(TTS_WORKERS) as pool:               # fork: the models are loaded lazily, after the fork, once per worker
        for res in pool.imap_unordered(_prefetch_job, [(f, r, stop_at) for f, r in todo], chunksize=1):
            if res is None:
                pool.terminate(); print("CONTINUE: audio paused at the time budget (cached; run again)", flush=True); sys.exit(75)

def _prefetch_job(a):
    f, r, stop_at = a
    if stop_at and time.time() > stop_at: return None
    x = get_local().synth(r); tmp = f[:-4] + ".tmp.npy"; np.save(tmp, x); os.replace(tmp, f); return f

prefetch_local()
STAT = {"remote": 0, "fallback": 0, "total": 0}; FAIL_STREAK = [0]; FIRST_ERR = []
def item_audio(scene_id, idx, it):
    STAT["total"] += 1
    if ext and ext.has(scene_id, idx):
        STAT["remote"] += 1; return ext.item(scene_id, idx, " ".join(r["text"].strip() for r in it.get("say", []) if r.get("text", "").strip()), run_meta)
    if ext: STAT["fallback"] += 1
    if remote and FAIL_STREAK[0] < 3:                         # 3 failed items in a row and nothing succeeded -> stop trying (unreachable / empty library)
        try:
            x = remote.item(it.get("say", [])); STAT["remote"] += 1; FAIL_STREAK[0] = 0; return x
        except Exception as e:
            STAT["fallback"] += 1; FIRST_ERR.append(str(e))
            if not STAT["remote"]: FAIL_STREAK[0] += 1
    elif remote: STAT["fallback"] += 1
    return local_item(it.get("say", []))

if ext and ext.cont:     # whole-part file: the user's audio is played untouched and continuous (see ExternalProvider.timeline); silence only before answer reveals
    res = ext.timeline(SB, run_meta)
    if res is None: WARN.append("whole-part audio: a scene has no spoken item, the file is cut into segments instead (silences are added between them)")
    else:
        master_x, sr_n, tl = res; c = tl["continuous"]; tl["warnings"] = WARN
        tl["voice"] = f"external (whole file played untouched" + (f", +{c['added']:.1f}s of silence before {len(c['inserted'])} answer reveal(s)" if c["inserted"] else "") + ")"
        sf.write("master.wav", master_x, sr_n, subtype="FLOAT"); json.dump(tl, open("timeline.json", "w"))
        print(f"audio: {c['source']:.1f}s kept untouched, {c['added']:.1f}s of silence added in {len(c['inserted'])} place(s) -> {c['master']:.1f}s", flush=True)
        for w in WARN: print("WARNING:", w)
        sys.exit(0)
timeline = {"scenes": [], "warnings": WARN, "voice": "offline"}
master = []
for sc in SB["scenes"]:
    lay = LAY["scenes"][sc["id"]]
    first_of_page = {pg["items"][1]: pi for pi, pg in enumerate(lay["pages"]) if pi > 0 and len(pg["items"]) > 1}
    parts = [silence(LEAD)]; t = LEAD; items = [None] * len(sc["items"])
    for idx, it in enumerate(sc["items"]):
        gap = 0.0
        if idx in first_of_page: gap = PAGE_GAP               # board is erased during this silence
        elif idx > 0: gap = GAP
        gap += float(it.get("pauseBefore", 0) or 0)
        if gap: parts.append(silence(gap)); t += gap
        x, meta = item_audio(sc["id"], idx, it)
        d = len(x) / SR
        floor = MIN_ITEM
        if it["k"] == "code": floor = min(CODE_MAX, max(CODE_MIN, len(it.get("md") or "") / CODE_CPS)) + 0.5   # written at a fixed speed, not with the voice
        if d < floor: x = np.concatenate([x, silence(floor - d)]); d = floor
        runs = [{**m, "ls": round(m["ls"] + t, 3), "le": round(m["le"] + t, 3), "p": [[round(a + t, 3), round(b + t, 3)] for a, b in m["p"]],
                 **({"w": [[round(a + t, 3), round(b + t, 3)] for a, b in m["w"]]} if m.get("w") else {})} for m in meta]
        sp = [runs[0]["ls"], runs[-1]["le"]] if runs else [round(t, 3), round(t + d, 3)]
        parts.append(x); items[idx] = {"t0": round(t, 3), "dur": round(d, 3), "speech": sp, "runs": runs}; t += d
    parts.append(silence(TAIL)); t += TAIL
    wav = np.concatenate(parts)
    sf.write(f"audio/{sc['id']}.wav", wav, SR)
    master.append(wav)
    timeline["scenes"].append({"id": sc["id"], "audio": round(len(wav) / SR, 3), "clip": round(len(wav) / SR + 0.6, 3), "items": items})
    print(f"audio {sc['id']}: {len(wav)/SR:.1f}s", flush=True)
sf.write("master.wav", np.concatenate(master), SR)
if ext:
    timeline["voice"] = f"external ({STAT['remote']}/{STAT['total']} items" + (", rest offline)" if STAT["fallback"] else ")")
if remote:
    timeline["voice"] = f"{remote.name} ({STAT['remote']}/{STAT['total']} items, rest offline)" if STAT["remote"] else "offline (fallback)"
    if STAT["fallback"]: WARN.append(f"AI voice '{remote.name}': {STAT['fallback']} of {STAT['total']} items were not available ({FIRST_ERR[0] if FIRST_ERR else 'stopped after repeated failures'}) and use the offline voice")
json.dump(timeline, open("timeline.json", "w"))
for w in WARN: print("WARNING:", w)
