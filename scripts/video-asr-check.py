# ASR round trip for the offline Arabic voice (test tool, NOT part of the kit; needs the 640 MB whisper-small model).
#   node --experimental-strip-types scripts/video-asr-check.mjs > runs.json
#   python3 -I scripts/video-asr-check.py runs.json WHISPER_DIR [--raw] [--limit N]
# Synthesizes every Arabic run with the kit's own LocalProvider (code taken from scripts/video-kit/audio.py), transcribes it
# with Whisper-small and prints the word error rate per run and on average. --raw skips mishkal (baseline).
import json, os, re, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
runs = json.load(open(sys.argv[1], encoding="utf-8")); wd = sys.argv[2]
raw = "--raw" in sys.argv
lim = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else len(runs)
src = open(os.path.join(here, "video-kit", "audio.py"), encoding="utf-8").read()
src = src[:src.index("voice = SB.get(")]
os.chdir(tempfile.mkdtemp()); json.dump({}, open("storyboard.json", "w")); json.dump({}, open("layout.json", "w"))
ns = {"__name__": "kit_audio"}; exec(compile(src, "audio.py", "exec"), ns)
import sherpa_onnx as so, numpy as np
P = ns["LocalProvider"]({"en_sid": 6, "speed": 1.0})
if raw: P.tashkeel = lambda t: t
rec = so.OfflineRecognizer.from_whisper(encoder=wd + "/small-encoder.int8.onnx", decoder=wd + "/small-decoder.int8.onnx", tokens=wd + "/small-tokens.txt", language="ar", task="transcribe", num_threads=2)

def norm(t):
    t = re.sub(r"[ً-ٰٟـ]", "", t)
    t = t.translate(str.maketrans("أإآٱىة", "ااااىه".replace("ى", "ي")))
    t = re.sub(r"[^\w\s]", " ", t)
    return t.split()
def wer(ref, hyp):
    d = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        p, d[0] = d[0], i
        for j, h in enumerate(hyp, 1):
            p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (r != h))
    return d[-1] / max(1, len(ref))
if "--join" in sys.argv:  # diagnostic: glue consecutive prose runs into ~25-word paragraphs (shows the effect of run length)
    j, cur = [], []
    for r in [r for r in runs[:lim] if r.get("mathLang") == "en"]:
        cur.append(r["text"])
        if sum(len(c.split()) for c in cur) >= 25: j.append({"text": " ".join(cur), "mathLang": "join"}); cur = []
    if cur: j.append({"text": " ".join(cur), "mathLang": "join"})
    runs = j; lim = len(j)
tot = []; errs = 0; words = 0
for r in runs[:lim]:
    x = P.synth({"lang": "ar", "text": r["text"]})
    s = rec.create_stream(); s.accept_waveform(ns["SR"], x); rec.decode_stream(s)
    ref, hyp = norm(r["text"]), norm(s.result.text)
    e = wer(ref, hyp); tot.append(e); errs += e * len(ref); words += len(ref)
    print(f"{e*100:5.0f}%  [{r.get('mathLang','')}] {' '.join(ref)}\n        -> {' '.join(hyp)}", flush=True)
print(f"MEAN WER {sum(tot)/len(tot)*100:.1f}% | POOLED WER {errs/max(1,words)*100:.1f}% ({words} words) over {len(tot)} runs ({'raw' if raw else 'mishkal'}); worst {max(tot)*100:.0f}%")
