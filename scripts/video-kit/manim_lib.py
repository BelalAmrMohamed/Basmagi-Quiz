# Manim backend, shared builders (used by layout_manim.py and render_manim.py). Plain look: the style's colours only.
# Arabic workarounds: LRM prefix (an RTL-base Text renders EMPTY), one Text per script run placed right-to-left,
# trailing punctuation as its own run, fonts via `with register_font(...)`. Every Text is asserted non-empty (width > 0).
import json, os, re
from manim import *
W0 = os.getcwd()
IN = json.load(open(W0 + "/manim_in.json", encoding="utf-8"))
config.pixel_width, config.pixel_height, config.frame_rate = IN["w"], IN["h"], IN["fps"]
config.verbosity = "WARNING"
AR = re.compile(r"[؀-ۿ]")
LRM = "‎"
RTL = IN["lang"] == "ar"
WRAP = 44       # characters per line at the body size (the frame is ~14.2 units wide)
FONTS = [W0 + "/Cairo-400.ttf", W0 + "/Cairo-700.ttf"]
TOP, BOTTOM, SIDE = 0.45, 0.45, 0.8

def txt(s, size, color, weight=NORMAL, font="Cairo"):
    t = Text(s, font=font, font_size=size, color=color, weight=weight)
    if t.width <= 0: raise RuntimeError("Manim produced an EMPTY Text for: " + repr(s))   # the silent-empty Arabic bug
    return t

def line(s, size, color, weight=NORMAL):
    """one visual line: split into Arabic / Latin runs, shape each alone, place them in reading order"""
    s = s.strip()
    m = re.search(r"[:،,.؛؟?!]+$", s)
    tail = m.group(0) if m and len(s) > len(m.group(0)) else ""
    if tail: s = s[: -len(tail)].rstrip()
    runs = []
    for tok in s.split(" "):
        if not tok: continue
        k = "ar" if AR.search(tok) else "en"
        if runs and runs[-1][0] == k: runs[-1][1].append(tok)
        else: runs.append([k, [tok]])
    parts = [txt((LRM + " ".join(w)) if k == "ar" else " ".join(w), size, color, weight) for k, w in runs]
    if tail: parts.append(txt((LRM + tail) if AR.search(tail) else tail, size, color, weight))
    if not parts: parts = [txt(".", size, color, weight)]
    return VGroup(*parts).arrange(LEFT if RTL else RIGHT, buff=0.16)

def wrap(s, n=WRAP):
    lines, cur = [], ""
    for w in s.split():
        if cur and len(cur) + 1 + len(w) > n: lines.append(cur); cur = w
        else: cur = (cur + " " + w).strip()
    if cur: lines.append(cur)
    return lines or [""]

def stack(ms, buff=0.14):
    g = VGroup(*ms).arrange(DOWN, buff=buff, aligned_edge=RIGHT if RTL else LEFT)
    return g

def mathobj(svg, c):
    m = SVGMobject(W0 + "/" + svg); m.set_color(c["math"])
    if m.height > 0.9: m.set_height(0.9)
    if m.width > 11: m.scale_to_fit_width(11)
    return m

def parts_lines(parts, c, bullet=""):
    ls = []
    for p in parts:
        if p["t"] == "m": ls.append(mathobj(p["svg"], c))
        else:
            for l in wrap(p["v"]):
                ls.append(line(bullet + l, 30, c["ink"])); bullet = ""
    return ls or [line(bullet or ".", 30, c["ink"])]

def build(it, c):
    """storyboard item -> one mobject (math/formulas are their own lines)"""
    k = it["k"]
    if k == "title": return stack([line(l, 46, c["title"], BOLD) for l in wrap(it["v"], 30)])
    if k == "math": return mathobj(it["svg"], c)
    if k == "line": return stack([line(l, 30, c["accent"]) for l in wrap(it["v"], 50)])
    if k == "code": return stack([txt(l or " ", 22, c["accent"], font="Monospace") for l in it["v"].split("\n")], 0.06)
    if k == "text": return stack(parts_lines(it["parts"], c))
    if k == "list": return stack([stack(parts_lines(l, c, "\u2022 "), 0.08) for l in it["items"]], 0.2)
    if k == "table":
        rows = [line("  |  ".join(r), 26, c["accent"] if i == 0 else c["ink"], BOLD if i == 0 else NORMAL) for i, r in enumerate(it["rows"])]
        return stack(rows, 0.18)
    return VGroup()

def fit(m, scale=1.0):
    wmax = config.frame_width - 2 * SIDE
    if m.width * scale > wmax: scale = wmax / m.width
    return scale

def place(g, c):
    g.to_edge(UP, buff=TOP)
    g.to_edge(RIGHT if RTL else LEFT, buff=SIDE)
    return g
