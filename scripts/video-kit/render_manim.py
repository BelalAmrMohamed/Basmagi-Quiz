# Manim backend, step 3: one scene per process (SID=<id> manim ... render_manim.py Sc). Timing comes from timeline.json:
# every item fades in at its audio start, the board is wiped (FadeOut of everything but the title) in the silence before a new page.
import json, os
from manim_lib import *
TL = json.load(open("timeline.json")); LAY = json.load(open("layout.json"))
SID = os.environ["SID"]
SC = [s for s in IN["scenes"] if s["id"] == SID][0]
T = [s for s in TL["scenes"] if s["id"] == SID][0]; L = LAY["scenes"][SID]
ERASE = 0.9
config.background_color = SC["colors"]["bg"]

class Sc(Scene):
    def construct(self):
        with register_font(FONTS[0]), register_font(FONTS[1]):
            ms = [build(it, SC["colors"]) for it in SC["items"]]
            for i, m in enumerate(ms):
                s = fit(m, float(L["scale"].get(str(i), 1.0)))
                if s != 1.0: m.scale(s)
            t = 0.0
            def at(x):
                nonlocal t
                if x > t + 1e-3: self.wait(x - t); t = x
            title = ms[0]
            for pi, pg in enumerate(L["pages"]):
                body = [ms[i] for i in pg["items"][1:]]
                g = VGroup(title, *body).arrange(DOWN, buff=0.3, aligned_edge=RIGHT if RTL else LEFT)
                place(g, SC["colors"])
                if pi == 0: self.add(title)   # the title stays on the board when the body is wiped
                for i in pg["items"][1:]:
                    it = T["items"][i]; at(it["t0"])
                    self.play(FadeIn(ms[i], shift=UP * 0.12), run_time=min(0.5, max(0.2, it["dur"])))
                    t += min(0.5, max(0.2, it["dur"]))
                if pi < len(L["pages"]) - 1:
                    nxt = T["items"][L["pages"][pi + 1]["items"][1]]["t0"]
                    at(max(t, nxt - ERASE))
                    self.play(*[FadeOut(m) for m in body], run_time=ERASE); t += ERASE
            at(T["clip"])
