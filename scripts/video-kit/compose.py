# Draws the frames of one scene at the full frame rate from the layers captured by render.mjs (numpy only; ffmpeg decodes the PNGs and encodes the video).
#   python3 -I compose.py <dir> <fps> <frames> <seg_frames> <w> <h>        exit 75 = out of time budget (render.mjs/run.sh resume)
# Writing styles (geom.writing): "pencil"    a pen writes every word as it is spoken (soft write-on edge, eased pen, small hand wobble)
#                                "highlight" the text is visible (dim) and the spoken word is highlighted, already spoken words are bright
# Between pages a wiping tool sweeps the board (see erase_frame): eased motion, tilt, shadow, soft wipe edge, smear / dust, second pass for chalk.
# Every page has its own board style (geom.pages[i].style): background, colours, pen and tool follow the NEW page, i.e. the sweep reveals the next style.
# geom.cont (whole-part audio played untouched): pages cannot get silent gaps, so the sweep + title are fitted into the real pause between the pages (erase_plan).
import sys, os, json, math, time, subprocess
import numpy as np

D, FPS, N, SEG, OW, OH = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])
G = json.load(open(f"{D}/geom.json")); W, H = G["w"], G["h"]; RTL = G["rtl"]; MODE = G["writing"]; CONT = bool(G.get("cont"))
DEADLINE = float(os.environ.get("RUN_DEADLINE") or 0); F32 = np.float32
LEAD_VIS = 0.05            # the word appears this long before the voice says it
FEATHER = 18.0             # soft edge of the write-on (px)
ERASE_PRE, ERASE_END, INTRO = 1.55, 0.5, 0.4      # erase starts 1.55 s before the first item of the next page, board is clean 0.5 s before; title written in 0.4 s
STYLES = {"chalk": dict(passes=2, smear=.34, dust=(255, 255, 255), soft=64, lsm=170), "blackboard": dict(passes=2, smear=.30, dust=(232, 232, 232), soft=64, lsm=170),
          "whiteboard": dict(passes=1, smear=.16, dust=None, soft=48, lsm=130), "notebook": dict(passes=1, smear=.10, dust=(205, 150, 160), soft=40, lsm=90),
          "blueprint": dict(passes=1, smear=.12, dust=None, soft=80, lsm=150)}
BANDS = {"chalk": ((255, 217, 102), .30), "blackboard": ((255, 224, 102), .30), "blueprint": ((255, 209, 102), .30), "whiteboard": ((255, 225, 77), .55), "notebook": ((255, 213, 79), .55)}

def load(path, w, h, ch):
    r = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgba" if ch == 4 else "rgb24", "-"], capture_output=True, check=True).stdout
    if len(r) != w * h * ch: raise SystemExit(f"{path}: unexpected size {len(r)} for {w}x{h}x{ch}")
    return np.frombuffer(r, np.uint8).reshape(h, w, ch)

def sstep(x): x = np.clip(x, 0, 1); return x * x * (3 - 2 * x)

class Layer:
    def __init__(s, it, band):
        s.band = band
        s.x, s.y, s.w, s.h = it["box"]; raw = load(f"{D}/{it['png']}", s.w, s.h, 4)
        s.a = raw[..., 3].astype(F32) / 255; s.rgb = raw[..., :3].astype(F32); s.k = it["k"]; s.sp = it["speech"]
        s.skel = None
        if it.get("skel"): r2 = load(f"{D}/{it['skel']}", s.w, s.h, 4); s.skel = (r2[..., 3].astype(F32) / 255, r2[..., :3].astype(F32))
        s.units = [dict(dir=u["dir"], span=u["span"], rects=[[r[0] - s.x, r[1] - s.y, r[2], r[3]] for r in u["rects"]]) for u in it["units"] if u["rects"]]   # a unit without a box (empty code line) is skipped
        s.t0, s.t1 = (min(u["span"][0] for u in s.units), max(u["span"][1] for u in s.units)) if s.units else (it["t0"], it["t0"] + it["dur"])
    def region(s, base_u8, sk=1.0):   # float copy of the layer area, with the panel / borders (skeleton) of tables and code drawn at strength sk
        reg = base_u8[s.y:s.y + s.h, s.x:s.x + s.w].astype(F32)
        if s.skel is not None and sk > 0: a = (s.skel[0] * sk)[..., None]; reg = reg * (1 - a) + s.skel[1] * a
        return reg
    def put(s, base_u8, reg, A):   # lay the text layer over reg with visibility A (h,w) and write it into a copy of base
        out = base_u8.copy(); a = (s.a * A)[..., None]
        out[s.y:s.y + s.h, s.x:s.x + s.w] = np.clip(reg * (1 - a) + s.rgb * a + .5, 0, 255).astype(np.uint8); return out
    def over(s, base_u8, A, sk=1.0): return s.put(base_u8, s.region(base_u8, sk), A)

TF, TPAD = 116, 34
def tip_of(img):
    al = img[..., 3] > 40; ys = np.flatnonzero(al.any(1)); y = ys.max(); xs = np.flatnonzero(al[max(0, y - 3):y + 1].any(0)); return float(xs.mean()), float(y)
_img = {}
def cached(path, w, h, ch):
    if path not in _img: _img[path] = load(f"{D}/{path}", w, h, ch)
    return _img[path]
PAGES = []
for pg in G["pages"]:
    st = pg.get("style") or G["style"]
    pens = {d: (lambda im: (im.astype(F32), tip_of(im)))(cached(pg["pen"][d] if isinstance(pg.get("pen"), dict) else "pen.png", 80, 80, 4)) for d in ("ltr", "rtl")}
    tool = np.pad(cached(pg.get("tool", "tool.png"), 116, 720, 4), ((0, 0), (TPAD, TPAD), (0, 0))).astype(F32)       # room for the tilt
    PAGES.append(dict(start=pg["start"], style=st, st=STYLES[st], band=BANDS[st], bg=cached(pg.get("bg", "bg.png"), W, H, 3), pens=pens, tool=tool, layers=[]))
    PAGES[-1]["layers"] = [Layer(i, BANDS[st]) for i in pg["items"]]; PAGES[-1]["ids"] = [i["i"] for i in pg["items"]]
COUNTDOWNS = G.get("countdowns") or []
def BG_of(c): return PAGES[c]["bg"]
def page_end(c): return max((L.t1 for L in PAGES[c]["layers"][(1 if c else 0):]), default=PAGES[c]["start"])          # when the pen finished (legacy timing)
def voice_end(c): return max((L.sp[1] for L in PAGES[c]["layers"][(1 if c else 0):]), default=PAGES[c]["start"])      # when the voice finished the last item of the page
def voice_start(c): return min((L.sp[0] for L in PAGES[c]["layers"][1:]), default=PAGES[c]["start"])                # when the voice starts the first item after the repeated title
# Erase plan between page c and c+1: sweep [es, ee], then the title of the next page is written in INTRO_DUR.
#  legacy (audio with silence between the pages): the sweep starts 1.55 s before the first item, the board is clean 0.5 s before it, the title takes 0.4 s.
#  whole-part audio (no silence was added): the sweep and the title are fitted into the REAL pause between the voice of page c and page c+1. A long pause: as before,
#  just before the next page. A short pause: the sweep gets shorter (never below 0.35 s) and, if even that does not fit, it overlaps the first words of the next page
#  (they are written as soon as the board is clean; nothing of the voice is ever delayed or stretched).
def erase_plan(c):
    if not CONT:
        T = PAGES[c + 1]["start"]; ee = T - ERASE_END; es = max(T - ERASE_PRE, page_end(c) + 0.15); es = min(es, ee - 0.6); return es, ee, INTRO
    T, pe = voice_start(c + 1), voice_end(c); avail = T - pe; intro = 0.4 if avail > 1.6 else (0.3 if avail > 0.8 else 0.22)
    ee = T - 0.1 - intro; S = min(1.05, max(0.35, ee - (pe + 0.05))); es = ee - S
    if es < pe + 0.05: es = pe + 0.05; ee = es + S
    return es, ee, intro
PLAN = [erase_plan(c) for c in range(len(PAGES) - 1)]
INTRO_AT = [-1e9] + [pl[1] for pl in PLAN]
INTRO_DUR = [INTRO] + [pl[2] for pl in PLAN]
def erase_win(c): return PLAN[c][0], PLAN[c][1]   # erase of page c (before page c+1)

_bases = {}
def base_at(c, k):
    key = (c, k)
    if key in _bases: return _bases[key]
    b = BG_of(c) if k == 0 else PAGES[c]["layers"][k - 1].over(base_at(c, k - 1), 1.0)
    if len(_bases) > 8: _bases.pop(next(iter(_bases)))
    _bases[key] = b; return b

# ------------------------------------------------------------------ pen / highlight geometry
def unit_len(u): return sum(r[2] for r in u["rects"])
def point_on(u, f, off=0.0):   # position along the writing path of a unit; f in 0..1 (+ off px beyond)
    tot = unit_len(u); d = min(tot, max(0.0, f * (tot + off))); d = min(d, tot)
    for r in u["rects"]:
        if d <= r[2] + 1e-6: return (r[0] + d, r[1] + r[3] * .70) if u["dir"] == "ltr" else (r[0] + r[2] - d, r[1] + r[3] * .70)
        d -= r[2]
    r = u["rects"][-1]; return (r[0] + r[2], r[1] + r[3] * .70) if u["dir"] == "ltr" else (r[0], r[1] + r[3] * .70)
def unit_end(u): return point_on(u, 1.0)
def unit_start(u): return point_on(u, 0.0)

def pen_raw(L, tau):   # (x, y) local to the layer, alpha; analytic, so any frame can be drawn on its own
    us = L.units
    if tau < us[0]["span"][0]: x, y = unit_start(us[0]); return x, y, float(sstep((tau - (us[0]["span"][0] - .18)) / .18)), us[0]["dir"]
    j = 0
    while j + 1 < len(us) and us[j + 1]["span"][0] <= tau: j += 1
    u = us[j]; ts, te = u["span"]
    if tau < te: f = (tau - ts) / max(1e-6, te - ts); x, y = point_on(u, f, FEATHER * .65); return x, y, 1.0, u["dir"]
    ex, ey = unit_end(u)
    if j + 1 < len(us):
        nx, ny = unit_start(us[j + 1]); ns = us[j + 1]["span"][0]; k = float(sstep((tau - max(te, ns - .14)) / max(.02, ns - max(te, ns - .14)))); return ex + (nx - ex) * k, ey + (ny - ey) * k, 1.0, (us[j + 1]["dir"] if k > .5 else u["dir"])
    return ex, ey, float(1 - sstep((tau - te - .25) / .2)), u["dir"]

def pen_at(L, t):
    tau = t + LEAD_VIS; xs = ys = al = 0.0; dirn = "ltr"
    for k in range(-3, 4):   # 7-tap smoothing: row changes become a quick glide instead of a jump
        x, y, a, d = pen_raw(L, tau + k * .0125); xs += x; ys += y; al += a
        if k == 0: dirn = d
    x, y, a = xs / 7, ys / 7, al / 7
    x += 1.3 * math.sin(2 * math.pi * 7.1 * t) + .7 * math.sin(2 * math.pi * 13.3 * t + 1); y += 1.5 * math.sin(2 * math.pi * 5.3 * t + .7) + .8 * math.sin(2 * math.pi * 11.9 * t)
    return x, y, a, dirn

def pencil_mask(L, t):
    m = np.zeros((L.h, L.w), F32); tau = t + LEAD_VIS
    for u in L.units:
        ts, te = u["span"]
        if tau < ts: break
        tot = unit_len(u); f = 1.0 if tau >= te else (tau - ts) / max(1e-6, te - ts); Dp = f * (tot + FEATHER); off = 0.0
        for r in u["rects"]:
            x0, y0, w, h = r; xa, xb = int(max(0, math.floor(x0 - 3))), int(min(L.w, math.ceil(x0 + w + 3))); ya, yb = int(max(0, y0 - 3)), int(min(L.h, y0 + h + 3))
            if xb <= xa or yb <= ya: off += w; continue
            X = np.arange(xa, xb, dtype=F32)
            s = (X - x0) if u["dir"] == "ltr" else ((x0 + w) - X)          # distance along the writing direction
            m[ya:yb, xa:xb] = np.maximum(m[ya:yb, xa:xb], np.clip((Dp - (off + s)) / FEATHER, 0, 1)[None, :])
            off += w
    tend = max((u["span"][1] for u in L.units), default=0)
    if tau > tend: m = np.maximum(m, float(sstep((tau - tend) / .18)))   # whatever the unit boxes missed fades in
    return m

def highlight_alpha(L, t):
    tau = t + LEAD_VIS; m = np.zeros((L.h, L.w), F32); show = L.t0 - .35
    fade = float(sstep((t - show) / .3)); done = float(sstep((tau - L.t1) / .2))
    for u in L.units:
        ts, te = u["span"]; g = .42 + .58 * float(sstep((tau - ts + .04) / .18))
        for r in u["rects"]:
            xa, xb = int(max(0, r[0] - 4)), int(min(L.w, r[0] + r[2] + 4)); ya, yb = int(max(0, r[1] - 3)), int(min(L.h, r[1] + r[3] + 3))
            if xb > xa and yb > ya: m[ya:yb, xa:xb] = np.maximum(m[ya:yb, xa:xb], g)
    if tau >= L.t1: m = np.maximum(m, done)
    return m * fade

def band_rect(L, t):
    tau = t + LEAD_VIS; us = L.units; j = -1
    for k, u in enumerate(us):
        if u["span"][0] <= tau: j = k
    if j < 0 or tau > L.t1 + .25: return None
    def rect(u, ttau):
        ts, te = u["span"]; x0, y0, w, h = u["rects"][0]
        if len(u["rects"]) > 1:   # wrapped unit: the line being spoken
            f = float(np.clip((ttau - ts) / max(1e-6, te - ts), 0, 1)); d = f * unit_len(u)
            for q in u["rects"]:
                if d <= q[2] + 1e-6: x0, y0, w, h = q; break
                d -= q[2]
        if w > 260:   # long unit (formula, code line): a window follows the writing front
            f = float(np.clip((ttau - ts) / max(1e-6, te - ts), 0, 1)); fx = f * w; a0, a1 = max(0.0, fx - 200), min(w, fx + 40)
            x0 = x0 + a0 if u["dir"] == "ltr" else x0 + w - a1; w = a1 - a0
        return np.array([x0, y0, w, h], dtype=float)
    cur = rect(us[j], tau)
    if j + 1 < len(us):
        ns = us[j + 1]["span"][0]; k = float(sstep((tau - (ns - .09)) / .09)); cur = cur + (rect(us[j + 1], tau) - cur) * k
    fade = 1.0 if tau < L.t1 else float(1 - sstep((tau - L.t1) / .25)); return cur, fade

def draw_band(reg, rect, fade, BAND):    # reg: float image (h,w,3) of the layer area BEFORE the text is laid over it
    x0, y0, w, h = rect; col, al = BAND; H_, W_ = reg.shape[:2]
    xa, xb, ya, yb = int(max(0, x0 - 6)), int(min(W_, x0 + w + 6)), int(max(0, y0 - 1)), int(min(H_, y0 + h * .96 + 1))
    if xb <= xa or yb <= ya: return
    X = np.arange(xa, xb, dtype=F32); Y = np.arange(ya, yb, dtype=F32)
    ax = np.clip(np.minimum(X - (x0 - 4), (x0 + w + 4) - X) / 5, 0, 1); ay = np.clip(np.minimum(Y - (y0 + h * .08), (y0 + h * .94) - Y) / 5, 0, 1)
    a = (ay[:, None] * ax[None, :] * al * fade)[..., None]; reg[ya:yb, xa:xb] = reg[ya:yb, xa:xb] * (1 - a) + np.array(col, F32) * a

# ------------------------------------------------------------------ sprites
LEAD_X = 92 + TPAD                                                       # x of the leading edge inside TOOLP (left-to-right sweep)

def blit(frame, spr, x, y):    # spr float (h,w,4) straight alpha; frame uint8 (H,W,3); integer position, clipped
    h, w = spr.shape[:2]; x0, y0 = max(0, x), max(0, y); x1, y1 = min(W, x + w), min(H, y + h)
    if x1 <= x0 or y1 <= y0: return
    s = spr[y0 - y:y1 - y, x0 - x:x1 - x]; a = (s[..., 3:4] / 255.0)
    frame[y0:y1, x0:x1] = np.clip(frame[y0:y1, x0:x1].astype(F32) * (1 - a) + s[..., :3] * a + .5, 0, 255).astype(np.uint8)

def shear(spr, ang):   # lean the tool: horizontal shift proportional to the distance from the middle (linear interpolation per row)
    h, w = spr.shape[:2]; sh = math.tan(ang) * (np.arange(h, dtype=F32) - h / 2)
    X = np.arange(w, dtype=F32)[None, :] - sh[:, None]; i0 = np.floor(X).astype(int); f = (X - i0)[..., None]; r = np.arange(h)[:, None]
    a = np.where(((i0 >= 0) & (i0 < w))[..., None], spr[r, np.clip(i0, 0, w - 1)], 0); b = np.where(((i0 + 1 >= 0) & (i0 + 1 < w))[..., None], spr[r, np.clip(i0 + 1, 0, w - 1)], 0)
    return a * (1 - f) + b * f

# ------------------------------------------------------------------ eraser
_er = {}
def erase_state(c):
    if _er.get("c") == c: return _er
    P = base_at(c, len(PAGES[c]["layers"])).astype(F32); diff = P - BG_of(c).astype(F32); Bf = BG_of(c + 1).astype(F32)     # the wiped board shows the NEXT page's background
    k = 61; cs = np.cumsum(np.pad(diff, ((0, 0), (k, k), (0, 0)), mode="edge"), axis=1); sm = (cs[:, 2 * k:] - cs[:, :-2 * k]) / (2 * k)   # horizontal streak of the content
    sm = sm[:, :W]; _er.update(c=c, P=P, B=Bf, Q=Bf + sm * 1.6)
    lo = min(L.y for L in PAGES[c]["layers"]); hi = max(L.y + L.h for L in PAGES[c]["layers"])
    rng = np.random.RandomState(c * 7 + 3); n = 90 if PAGES[c + 1]["st"]["dust"] else 0
    _er["dust"] = [(rng.rand(), rng.uniform(-30, 30), rng.uniform(lo, hi), rng.uniform(-25, 35), rng.uniform(45, 130), rng.uniform(.45, .9), rng.choice([1, 2, 2, 3])) for _ in range(n)]
    return _er

def sweep_x(p, a, b):   # leading-edge position in u-space for pass progress p (0..1); starts and ends fully outside the frame
    return a + (b - a) * float(p * p * (3 - 2 * p))

def erase_frame(c, t):
    E = erase_state(c); es, ee = erase_win(c); tot = ee - es; ST = PAGES[c + 1]["st"]; TOOLP = PAGES[c + 1]["tool"]      # tool, dust and smear follow the new style
    x_out0, x_out1, x_back = -30.0, W + 96 + 60.0, -(TOOLP.shape[1] + 30.0)   # the tool starts and ends completely outside the frame (its body is TOOLP.shape[1] px wide)
    if ST["passes"] == 2: p1 = (es, es + .58 * tot); p2 = (es + .58 * tot, ee)
    else: p1 = (es, es + .85 * tot); p2 = None
    xs = np.arange(W, dtype=F32)[None, :]; ys = np.arange(H, dtype=F32)[:, None]
    # --- pass 1
    p = (t - p1[0]) / (p1[1] - p1[0]); p = min(1.0, max(0.0, p)); xe = sweep_x(p, x_out0, x_out1)
    ang = math.radians(3.2) * (1 if p < 1 else 0) * math.sin(math.pi * min(1, p) ) + math.radians(.8) * math.sin(t * 9)     # leans into the stroke, small tremor
    edge = xe + math.tan(ang) * (ys - H / 2)
    ux = xs if not RTL else (W - 1 - xs)
    M = sstep((edge - ux) / ST["soft"]) if p > 0 else np.zeros((H, W), F32)
    if p >= 1.0: M = np.ones((H, W), F32)
    # smear (chalk dust haze / ink streak) left behind the edge
    s = ST["smear"] * np.exp(-np.clip(edge - ux, 0, None) / ST["lsm"]) * (edge > ux)
    tool = None
    if p2 is None:
        s = s * float(1 - sstep((t - p1[1]) / .4)); tool = (xe, ang, +1) if 0 < p < 1 or t < p1[1] + .001 else None
    else:
        q = (t - p2[0]) / (p2[1] - p2[0]); q = min(1.0, max(0.0, q))
        if q > 0:   # pass 2: back across the board, wipes the haze away
            xe2 = sweep_x(q, x_out1, x_back); ang2 = math.radians(-2.4) * math.sin(math.pi * q) + math.radians(.8) * math.sin(t * 11); edge2 = xe2 + math.tan(ang2) * (ys - H / 2)
            M2 = sstep((ux - edge2) / ST["soft"]); s = s * (1 - M2)
            if q >= 1: s = s * 0
            tool = (xe2, ang2, -1) if q < 1 else None
        else: tool = (xe, ang, +1) if p < 1 else None
    if p >= 1 and p2 is None and t >= p1[1] + .4: s = s * 0
    T = E["B"] + (E["Q"] - E["B"]) * s[..., None]
    out = np.clip(E["P"] + (T - E["P"]) * M[..., None] + .5, 0, 255).astype(np.uint8)
    # dust / crumbs fall from the edge
    if ST["dust"]:
        for (u0, dx, y0, vx, vy, life, sz) in E["dust"]:
            ts = p1[0] + u0 * (p1[1] - p1[0]) * .9; age = t - ts
            if 0 < age < life:
                xu = sweep_x(min(1, max(0, (ts - p1[0]) / (p1[1] - p1[0]))), x_out0, x_out1) + dx + vx * age; X = int(xu if not RTL else W - 1 - xu); Y = int(y0 + vy * age * (1 + age))
                if 0 <= X < W - 3 and 0 <= Y < H - 3:
                    a = .8 * (1 - age / life); out[Y:Y + sz, X:X + sz] = (out[Y:Y + sz, X:X + sz] * (1 - a) + np.array(ST["dust"], F32) * a).astype(np.uint8)
    if tool:
        xe_t, ang_t, dirn = tool; spr = shear(TOOLP, ang_t)
        flip = (dirn < 0) != RTL                    # sprite is drawn for a left-to-right sweep (leading edge on its right)
        if flip: spr = spr[:, ::-1]
        lead = LEAD_X if not flip else (spr.shape[1] - LEAD_X)
        xp = xe_t if not RTL else W - 1 - xe_t
        y0 = int(-10 + 10 * math.sin(t * 6.1) + 6 * math.sin(math.pi * min(1, max(0, (t - es) / max(.01, tot)))) )
        blit(out, spr, int(round(xp - lead)), y0)
    return out

# ------------------------------------------------------------------ countdown before an answer reveal (geom.countdowns, see countdownPlan in sync.mjs)
CD_COL = {"chalk": (255, 217, 102), "blackboard": (255, 224, 102), "blueprint": (255, 209, 102), "whiteboard": (215, 38, 61), "notebook": (192, 57, 43)}
DIGITS = {1: [(-.22, -.24), (.06, -.46), (.06, .46)],
          2: [(-.25, -.24), (-.16, -.41), (.02, -.47), (.21, -.38), (.26, -.21), (.17, -.04), (-.26, .46), (.28, .46)],
          3: [(-.24, -.36), (-.06, -.47), (.17, -.42), (.24, -.25), (.13, -.08), (-.06, -.02), (.15, .03), (.27, .22), (.19, .40), (-.02, .47), (-.25, .37)]}

def cd_spot(cd):   # (cx, cy, r) of a spot that no item of the page covers, or None. Bottom corner on the reading-end side first.
    if "spot" in cd: return cd["spot"]
    used = np.zeros((H, W), bool)
    for L, i in zip(PAGES[cd["page"]]["layers"], PAGES[cd["page"]]["ids"]):
        if i < cd["item"]: used[L.y:L.y + L.h, L.x:L.x + L.w] |= L.a > .05
    cd["spot"] = None; k = W / 1280.0
    for r in (34 * k, 24 * k):
        mx, top, bot = 52 * k + r, 40 * k + r, H - 62 * k - r
        end, start = (mx, W - mx) if RTL else (W - mx, mx)
        for cx, cy in ((end, bot), (start, bot), (W / 2, bot), (end, top), (start, top)):
            m = int(r + 8 * k)
            if not used[max(0, int(cy) - m):int(cy) + m, max(0, int(cx) - m):int(cx) + m].any():
                cd["spot"] = (cx, cy, r); return cd["spot"]
    return None

def draw_countdown(frame, cd, t):
    spot = cd_spot(cd)
    if not spot: return frame
    cx, cy, r = spot; left = cd["end"] - t; digit = max(1, min(cd["n"], int(math.ceil(left - 1e-6))))
    frac = min(1.0, max(0.0, left - (digit - 1)))          # ring empties once per second
    fade = float(sstep((t - cd["start"]) / .15) * sstep(left / .15))
    m = int(r + 6); x0, y0 = int(cx) - m, int(cy) - m
    Y, X = np.mgrid[y0:y0 + 2 * m, x0:x0 + 2 * m].astype(F32); dx, dy = X - cx, Y - cy
    ring = np.clip(r * .09 + .5 - np.abs(np.hypot(dx, dy) - r), 0, 1)
    ang = np.mod(np.arctan2(-dx if RTL else dx, -dy), 2 * math.pi)      # 0 at the top; mirrored on right-to-left boards
    alpha = ring * np.where(ang <= frac * 2 * math.pi, 1.0, .22)
    size = r * 1.05; pts = DIGITS[digit]; d = np.full(X.shape, 1e9, F32)
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        vx, vy = (bx - ax) * size, (by - ay) * size; px, py = dx - ax * size, dy - ay * size
        h = np.clip((px * vx + py * vy) / (vx * vx + vy * vy), 0, 1); d = np.minimum(d, np.hypot(px - h * vx, py - h * vy))
    alpha = np.maximum(alpha, np.clip(r * .09 + .5 - d, 0, 1)) * fade
    xa, ya, xb, yb = max(0, x0), max(0, y0), min(W, x0 + 2 * m), min(H, y0 + 2 * m)
    a = alpha[ya - y0:yb - y0, xa - x0:xb - x0][..., None]
    out = frame.copy()     # frames can be cached bases: never draw into them
    col = np.array(CD_COL[PAGES[cd["page"]]["style"]], F32)
    out[ya:yb, xa:xb] = np.clip(out[ya:yb, xa:xb] * (1 - a) + col * a + .5, 0, 255).astype(np.uint8)
    return out

def frame_at(t):
    fr = board_at(t)
    for cd in COUNTDOWNS:
        if cd["start"] <= t < cd["end"] and not any(erase_win(c)[0] <= t < erase_win(c)[1] for c in range(len(PLAN))): return draw_countdown(fr, cd, t)
    return fr

# ------------------------------------------------------------------ frame at time t
def board_at(t):
    c = 0
    for k in range(1, len(PAGES)):
        if t >= INTRO_AT[k]: c = k
    if c + 1 < len(PAGES):
        es, ee = erase_win(c)
        if t >= es: return erase_frame(c, t)
    layers = PAGES[c]["layers"]; frame = None; done = 0; ib = None
    for idx, L in enumerate(layers):
        if c > 0 and idx == 0:   # repeated page title: written fast right after the board was wiped
            a, b = INTRO_AT[c], INTRO_AT[c] + INTRO_DUR[c]
            if t >= b: done = idx + 1; continue
            if t < a: break
            fr = (t - a) / INTRO_DUR[c]; X = np.arange(L.w, dtype=F32)[None, :]; prog = fr * (L.w + 60)
            m = np.clip((prog - (X if not RTL else (L.w - X))) / 60, 0, 1) * np.ones((L.h, 1), F32)
            ib = L.over(base_at(c, 0), m); continue   # the first words of the page may already be spoken (short pause): they are written over the half-written title
        a = L.t0 - (.35 if MODE == "highlight" else 0.0) - LEAD_VIS - (.3 if L.skel is not None else 0); b = L.t1 + (.45 if MODE == "highlight" else .25)
        if t >= b: done = idx + 1; continue
        if t < a: break
        base = ib if (ib is not None and idx == 1) else base_at(c, idx)
        if MODE == "pencil":
            fr = L.over(base, pencil_mask(L, t), float(sstep((t - a) / .25)) if L.skel is not None else 1.0)
            if L.units:
                x, y, al, dn = pen_at(L, t)
                if al > .01:
                    img, tip = PAGES[c]["pens"][dn]; spr = img.copy(); spr[..., 3] *= min(1.0, al); blit(fr, spr, int(round(L.x + x - tip[0])), int(round(L.y + y - tip[1])))
            return fr
        # highlight
        reg = L.region(base, float(sstep((t - a) / .25))); br = band_rect(L, t)
        if br: draw_band(reg, br[0], br[1], L.band)
        A = highlight_alpha(L, t); fr = base.copy(); aa = (L.a * np.clip(A, 0, 1))[..., None]
        fr[L.y:L.y + L.h, L.x:L.x + L.w] = np.clip(reg * (1 - aa) + L.rgb * aa + .5, 0, 255).astype(np.uint8); return fr
    return ib if (ib is not None and done == 0) else base_at(c, done)

def encode_seg(k):
    f0, f1 = k * SEG, min(N, (k + 1) * SEG); tmp = f"{D}/seg{k}.part.mp4"
    vf = [] if (OW, OH) == (W, H) else ["-vf", f"scale={OW}:{OH}:flags=lanczos"]
    p = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", *vf,
                          "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-r", str(FPS), tmp], stdin=subprocess.PIPE)
    last = None; lastb = None
    for f in range(f0, f1):
        fr = frame_at(f / FPS)
        if fr is not last: last = fr; lastb = np.ascontiguousarray(fr).tobytes()
        p.stdin.write(lastb)
    p.stdin.close()
    if p.wait() != 0: raise SystemExit("ffmpeg encode failed")
    os.replace(tmp, f"{D}/seg{k}.mp4")

nseg = math.ceil(N / SEG); did = 0
for k in range(nseg):
    if os.path.exists(f"{D}/seg{k}.mp4"): continue
    if DEADLINE and (did or os.environ.get("DID_WORK")) and DEADLINE - time.time() < 28: sys.exit(75)
    t0 = time.time(); encode_seg(k); did += 1
    print(f"[compose] {os.path.basename(D)} seg {k + 1}/{nseg} {time.time() - t0:.1f}s", flush=True)
