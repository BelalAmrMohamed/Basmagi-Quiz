# Manim backend, step 2: measure every item with Manim itself (no rendering) and split each scene into board pages.
# Writes layout.json in the same shape layout.mjs writes. Run with the micromamba env's python.
import json
from manim_lib import *
GAP = 0.3
avail = config.frame_height - TOP - BOTTOM
out = {"scenes": {}}
with register_font(FONTS[0]), register_font(FONTS[1]):
    for sc in IN["scenes"]:
        ms = [build(it, sc["colors"]) for it in sc["items"]]
        H = [m.height for m in ms]
        pages = [{"items": [0]}]; used = H[0]; scale = {}
        room = avail - H[0] - GAP
        for i in range(1, len(ms)):
            h = H[i]
            if h > room: scale[i] = max(0.5, room / h); h = min(h, room)
            if used + GAP + h > avail and len(pages[-1]["items"]) > 1: pages.append({"items": [0]}); used = H[0]
            pages[-1]["items"].append(i); used += GAP + h
        out["scenes"][sc["id"]] = {"pages": pages, "scale": {str(k): v for k, v in scale.items()}}
        print(f"layout {sc['id']} manim: {len(ms)} items, {len(pages)} page(s)")
json.dump(out, open("layout.json", "w"))
