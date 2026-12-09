# Voice-over: storyboard.json + layout.json -> audio/*.wav, master.wav, timeline.json
# Provider interface (the storyboard never holds audio): a provider turns runs [{lang,text,role?}] into samples.
#   LocalProvider   : offline sherpa-onnx (Kokoro male for English, Piper kareem + mishkal for Arabic)
#   RemoteProvider  : storyboard["audio"] manifest {provider, items:[{scene,item,runs:[{url|file,dur}]}]} (AI voice)
# Unknown or failing provider -> automatic fallback to local, with a warning line.
import json, os, re, sys, hashlib, subprocess, tempfile, urllib.request, warnings
warnings.filterwarnings("ignore")
import numpy as np, soundfile as sf

SR = 22050
LEAD, TAIL, GAP, PAGE_GAP, MIN_ITEM = 0.6, 0.5, 0.35, 1.4, 1.2
MODELS = os.path.expanduser(os.environ.get("MODELS", "~/lessonvideo/models"))
SB = json.load(open("storyboard.json", encoding="utf-8"))
LAY = json.load(open("layout.json"))
os.makedirs("audio", exist_ok=True)
WARN = []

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

AR_FX = "highpass=f=70,equalizer=f=250:t=q:w=1:g=2,equalizer=f=3200:t=q:w=1.2:g=3,acompressor=threshold=-22dB:ratio=3:attack=5:release=90,loudnorm=I=-17:TP=-1.5"
EN_FX = "highpass=f=60,acompressor=threshold=-22dB:ratio=2.5:attack=5:release=90,loudnorm=I=-17:TP=-1.5"

class LocalProvider:
    name = "offline"
    def __init__(self, cfg):
        import sherpa_onnx as so
        self.so = so; self.cfg = cfg; self._en = None; self._ar = None; self._tash = None
    def en(self):
        if self._en is None:
            d = MODELS + "/kokoro-en-v0_19"; so = self.so
            self._en = so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(kokoro=so.OfflineTtsKokoroModelConfig(model=d + "/model.onnx", voices=d + "/voices.bin", tokens=d + "/tokens.txt", data_dir=d + "/espeak-ng-data"), num_threads=2)))
        return self._en
    def ar(self):
        if self._ar is None:
            d = MODELS + "/vits-piper-ar_JO-kareem-medium"; so = self.so
            self._ar = so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(vits=so.OfflineTtsVitsModelConfig(model=d + "/ar_JO-kareem-medium.onnx", tokens=d + "/tokens.txt", data_dir=d + "/espeak-ng-data", noise_scale=0.667, noise_scale_w=0.8, length_scale=1.0), num_threads=2)))
        return self._ar
    def tashkeel(self, t):
        if self._tash is None:
            import mishkal.tashkeel as T
            self._tash = T.TashkeelClass()
        return self._tash.tashkeel(t)
    def key(self, run): return f"offline|kokoro{self.cfg.get('en_sid',6)}+kareem|{run['lang']}|{self.cfg.get('speed',1.0)}|{run['text']}"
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

class RemoteProvider:
    """Audio was produced server-side; the manifest lists {url|file, dur} per run (raw.githubusercontent.com URLs)."""
    def __init__(self, manifest):
        self.name = manifest.get("provider", "remote")
        self.m = {(i["scene"], i["item"]): i for i in manifest.get("items", [])}
    def has(self, scene, idx): return (scene, idx) in self.m
    def item(self, scene, idx):
        outs = []
        for r in self.m[(scene, idx)]["runs"]:
            src = r.get("file")
            if not src:
                src = "audio/dl_" + hashlib.sha256(r["url"].encode()).hexdigest()[:20] + ".bin"
                if not os.path.exists(src): urllib.request.urlretrieve(r["url"], src)
            with tempfile.TemporaryDirectory() as d:
                subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", src, "-ar", str(SR), "-ac", "1", d + "/o.wav"], check=True)
                x, _ = sf.read(d + "/o.wav", dtype="float32")
            outs += [x, silence(0.12)]
        return np.concatenate(outs) if outs else silence(0)

voice = SB.get("voice", "offline")
remote = None
if voice != "offline":
    try:
        if not SB.get("audio"): raise RuntimeError("no audio manifest in storyboard")
        remote = RemoteProvider(SB["audio"])
    except Exception as e:
        WARN.append(f"voice '{voice}' unavailable ({e}); falling back to offline voice")
speed = 0.9 if SB["lesson"].get("type") == "math" else 1.0
local = None
def get_local():
    global local
    if local is None: local = LocalProvider({"en_sid": int(os.environ.get("EN_SID", 6)), "speed": speed})
    return local

def local_item(runs):
    p = get_local(); parts = []
    for r in runs:
        h = hashlib.sha256(p.key(r).encode()).hexdigest()[:24]; f = f"audio/{h}.npy"
        if os.path.exists(f): x = np.load(f)
        else: x = p.synth(r); np.save(f, x)
        pause = 0.26 if re.search(r"[،.,:]\s*\.?$", r["text"]) else 0.12
        parts += [x, silence(pause)]
    return np.concatenate(parts) if parts else silence(0)

def item_audio(scene_id, idx, it):
    if remote and remote.has(scene_id, idx):
        try: return remote.item(scene_id, idx)
        except Exception as e: WARN.append(f"remote audio failed for {scene_id}/{idx} ({e}); used offline voice")
    return local_item(it.get("say", []))

timeline = {"scenes": [], "warnings": WARN, "voice": remote.name if remote else "offline"}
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
        x = item_audio(sc["id"], idx, it)
        d = len(x) / SR
        floor = 3.0 if it["k"] == "code" else MIN_ITEM
        if d < floor: x = np.concatenate([x, silence(floor - d)]); d = floor
        parts.append(x); items[idx] = {"t0": round(t, 3), "dur": round(d, 3)}; t += d
    parts.append(silence(TAIL)); t += TAIL
    wav = np.concatenate(parts)
    sf.write(f"audio/{sc['id']}.wav", wav, SR)
    master.append(wav)
    timeline["scenes"].append({"id": sc["id"], "audio": round(len(wav) / SR, 3), "clip": round(len(wav) / SR + 0.6, 3), "items": items})
    print(f"audio {sc['id']}: {len(wav)/SR:.1f}s", flush=True)
sf.write("master.wav", np.concatenate(master), SR)
json.dump(timeline, open("timeline.json", "w"))
for w in WARN: print("WARNING:", w)
