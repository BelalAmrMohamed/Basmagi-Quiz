#!/usr/bin/env python3
# Word timings for the user's own voice-over (ElevenLabs Forced Alignment). Writes ext/part<i>.json.
# Key: ELEVENLABS_API_KEY or ext/elevenlabs.key. Needs api.elevenlabs.io in the allowed domains. Never fatal.
import json, os, urllib.request, uuid

def main():
    kf = "ext/elevenlabs.key"
    key = os.environ.get("ELEVENLABS_API_KEY") or (open(kf).read().strip() if os.path.exists(kf) else "")
    if not key:
        return
    sb = json.load(open("storyboard.json", encoding="utf-8"))
    base = "ext/part%d" % sb["part"]["i"]
    audio = next((base + e for e in (".mp3", ".wav", ".m4a", ".ogg", ".flac") if os.path.exists(base + e)), None)
    if not audio or os.path.exists(base + ".json") or os.path.exists(base + ".srt"):
        return
    words = [w for s in sb["scenes"] for i in s["items"] for r in i["say"] for w in r["text"].split()]
    text, b = " ".join(words), uuid.uuid4().hex
    body = (("--%s\r\nContent-Disposition: form-data; name=\"text\"\r\n\r\n%s\r\n" % (b, text)).encode()
            + ("--%s\r\nContent-Disposition: form-data; name=\"file\"; filename=\"%s\"\r\n\r\n" % (b, os.path.basename(audio))).encode()
            + open(audio, "rb").read() + ("\r\n--%s--\r\n" % b).encode())
    req = urllib.request.Request("https://api.elevenlabs.io/v1/forced-alignment", body,
                                 {"xi-api-key": key, "Content-Type": "multipart/form-data; boundary=" + b})
    res = json.load(urllib.request.urlopen(req, timeout=240))
    chars = res["characters"]
    if "".join(c["text"] for c in chars) != text:
        raise ValueError("aligned text differs from the script")
    out, p = [], 0
    for w in words:
        out.append({"word": w, "start": chars[p]["start"], "end": chars[p + len(w) - 1]["end"]})
        p += len(w) + 1
    json.dump(out, open(base + ".json", "w", encoding="utf-8"), ensure_ascii=False)
    print("ALIGN: %s.json (%d words)" % (base, len(out)))

try:
    main()
except Exception as e:
    print("ALIGN: skipped (%s); timings come from the pauses in the audio" % e)
