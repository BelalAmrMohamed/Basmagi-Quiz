# Manim backend: merge the @fontsource/cairo Arabic + Latin subsets into Cairo-400.ttf / Cairo-700.ttf (Pango needs one font with both scripts).
import glob, os, sys
from fontTools.ttLib import TTFont
from fontTools.merge import Merger
for w in (400, 700):
    out = f"Cairo-{w}.ttf"
    if os.path.exists(out): continue
    fs = []
    for sub in ("arabic", "latin"):
        src = f"node_modules/@fontsource/cairo/files/cairo-{sub}-{w}-normal.woff2"
        t = TTFont(src); t.flavor = None; tmp = f"_cairo_{sub}_{w}.ttf"; t.save(tmp); fs.append(tmp)
    m = Merger().merge(fs); m.save(out)
    for f in fs: os.remove(f)
    print("font", out)
