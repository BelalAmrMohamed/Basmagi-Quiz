// Whiteboard / chalkboard explainer renderer: builds ONE html page per scene.
// Page API (used by paginate.mjs and render.mjs):  window.measure() -> item heights;  window.setT(t) -> state signature (string)
import katex from "katex";

export const STYLES = {
  chalk:      { bg: "chalk",      ink: "#f4f3ec", accent: "#ffd966", title: "#8fe3ff", math: "#ffe58a", hi: "#ff9ec4", pen: "chalk",  frame: "wood" },
  whiteboard: { bg: "white",      ink: "#1c2b3f", accent: "#d7263d", title: "#1565c0", math: "#0b6e4f", hi: "#e67e22", pen: "marker", frame: "metal" },
  notebook:   { bg: "paper",      ink: "#173a8c", accent: "#c0392b", title: "#0b2a6f", math: "#1a237e", hi: "#2e7d32", pen: "pencil", frame: "none" },
  blueprint:  { bg: "blueprint",  ink: "#eaf4ff", accent: "#ffd166", title: "#9fe3ff", math: "#fff3b0", hi: "#7ef0c0", pen: "chalk",  frame: "thin" },
  blackboard: { bg: "black",      ink: "#efefef", accent: "#ff8fab", title: "#ffe066", math: "#a5f3fc", hi: "#b5f5a0", pen: "chalk",  frame: "dark" },
};
export const STYLE_ORDER = ["chalk", "whiteboard", "notebook", "blueprint", "blackboard"];
/** Board style of every page of a lesson: the rotation runs over PAGES (not scenes) and continues across parts: `ordinal` = number of pages before this one in the whole lesson. */
export const pageStyle = (ordinal) => STYLE_ORDER[((ordinal % STYLE_ORDER.length) + STYLE_ORDER.length) % STYLE_ORDER.length];

// Word tokenizer of the board. The engine (video-engine.ts displayTokens) mirrors it to give every token its spoken weight (`sw`); a test keeps both equal.
const normMd = (md) => String(md).replace(/\$\$([\s\S]+?)\$\$/g, "$$$1$$").replace(/\\\(([\s\S]+?)\\\)/g, "$$$1$$").replace(/\\\[([\s\S]+?)\\\]/g, "$$$1$$");
// markdown marks are stripped OUTSIDE $..$ only: "C>1" inside math must keep its ">"
export const cleanMd = (x) => normMd(x).split(/(\$[^$]+\$)/).map((p) => (p.length > 1 && p.startsWith("$") && p.endsWith("$") ? p : p.replace(/[*_`#>]+/g, (m) => (m.includes("_") ? m : "")))).join("").replace(/\s+/g, " ").trim();
// a word never swallows a following $..$ ("($M\times N$)" is "(" + math + ")"); `gap` = whitespace before the token
export function tokenizeDisplay(md) {
  const toks = []; const re = /\$([^$]+)\$|([^\s$]+)|(\$)/g; let m, end = -1; const src = cleanMd(md);
  while ((m = re.exec(src))) { const gap = m.index > end; end = m.index + m[0].length; toks.push(m[1] != null ? { math: m[1], gap } : { t: m[2] ?? m[3], gap }); }
  return toks;
}

const noiseSVG = (freq, alpha, seed = 3) => `url("data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='600' height='400'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='${freq}' numOctaves='3' seed='${seed}'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 ${alpha} 0'/></filter><rect width='100%' height='100%' filter='url(#n)'/></svg>`)}")`;
const noiseDark = (freq, alpha, seed = 5) => `url("data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='600' height='400'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='${freq}' numOctaves='3' seed='${seed}'/><feColorMatrix values='0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 ${alpha} 0'/></filter><rect width='100%' height='100%' filter='url(#n)'/></svg>`)}")`;

const BG = {
  chalk: `background:${noiseSVG(0.9, 0.10)}, radial-gradient(ellipse 60% 40% at 25% 20%, rgba(255,255,255,.06), transparent 70%), radial-gradient(ellipse 50% 30% at 70% 70%, rgba(255,255,255,.05), transparent 70%), radial-gradient(ellipse at 40% 30%, #2f5f4b, #1f4234 65%, #163226);`,
  black: `background:${noiseSVG(0.8, 0.07)}, radial-gradient(ellipse 55% 35% at 30% 25%, rgba(255,255,255,.05), transparent 70%), radial-gradient(ellipse at 45% 35%, #2a2d30, #1a1c1e 70%, #121315);`,
  white: `background:${noiseDark(0.7, 0.05)}, linear-gradient(115deg, rgba(255,255,255,0) 40%, rgba(255,255,255,.75) 46%, rgba(255,255,255,0) 52%), linear-gradient(#f9fbfd, #eef2f6);`,
  paper: `background:${noiseDark(1.1, 0.06)}, repeating-linear-gradient(#0000 0 55px, #9fc3e8 55px 56px), linear-gradient(#fdf8e8, #f6efd6);`,
  blueprint: `background:repeating-linear-gradient(0deg, rgba(255,255,255,.07) 0 1px, transparent 1px 12px), repeating-linear-gradient(90deg, rgba(255,255,255,.07) 0 1px, transparent 1px 12px), repeating-linear-gradient(0deg, rgba(255,255,255,.16) 0 1px, transparent 1px 60px), repeating-linear-gradient(90deg, rgba(255,255,255,.16) 0 1px, transparent 1px 60px), ${noiseSVG(0.9, 0.05)}, radial-gradient(ellipse at 50% 40%, #1b64a6, #0f4c81 75%);`,
};
const FRAME = {
  wood: `<div class="frame wood"></div><div class="tray"><i style="left:120px;background:#f5f5f0"></i><i style="left:210px;background:#ffd966;width:46px"></i><i style="left:330px;background:#ff9ec4;width:30px"></i><span class="eraser"></span></div>`,
  dark: `<div class="frame darkf"></div><div class="tray dark"><i style="left:160px;background:#eee"></i><i style="left:260px;background:#ffe066;width:40px"></i></div>`,
  metal: `<div class="frame metal"></div><div class="tray metalt"><b style="left:140px;background:#1565c0"></b><b style="left:200px;background:#d7263d"></b><b style="left:260px;background:#0b6e4f"></b><b style="left:320px;background:#222"></b></div>`,
  thin: `<div class="frame thinf"></div>`,
  none: `<div class="spiral"></div><div class="margin"></div>`,
};
const PEN = {
  chalk: `<svg width="46" height="46" viewBox="0 0 46 46"><g transform="rotate(35 23 23)"><rect x="19" y="4" width="9" height="34" rx="2.5" fill="#f7f7f2" stroke="#cfcfc4"/><rect x="19" y="32" width="9" height="6" rx="2" fill="#e9e9df"/></g></svg>`,
  marker: `<svg width="52" height="52" viewBox="0 0 52 52"><g transform="rotate(38 26 26)"><rect x="21" y="3" width="11" height="30" rx="3" fill="#1565c0"/><rect x="22" y="31" width="9" height="9" fill="#e8eaed" stroke="#9aa0a6"/><path d="M23 40h7l-2 5h-3z" fill="#1c2b3f"/></g></svg>`,
  pencil: `<svg width="52" height="52" viewBox="0 0 52 52"><g transform="rotate(38 26 26)"><rect x="21" y="3" width="11" height="32" fill="#f4c542"/><rect x="21" y="3" width="11" height="5" fill="#e57373"/><path d="M21 35h11l-5.5 10z" fill="#f2d3a6"/><path d="M24.5 41h4l-2 4z" fill="#333"/></g></svg>`,
};

// Left-to-right layout (lesson language "en"): appended AFTER boardCSS only for English, so Arabic/mixed lessons are unchanged.
export const EN_CSS = `
body[data-lang=en] #content{direction:ltr}
body[data-lang=en][data-style=notebook] #content{left:132px;right:70px}
body[data-lang=en] .spiral{right:auto;left:14px}
body[data-lang=en] .margin{right:auto;left:104px}
body[data-lang=en] .title{text-align:left}
body[data-lang=en] .it.list .li{padding-right:0;padding-left:46px}
body[data-lang=en] .it.list .li::before{right:auto;left:8px}
body[data-lang=en] .w{margin:0}
body[data-lang=en] .w.mi{margin:0 .12em}
`;

export function boardCSS(fontBase) {
  return `
@font-face{font-family:Hand;font-weight:400;src:url(${fontBase}/playpen-sans-arabic-arabic-400-normal.woff2);unicode-range:U+0600-06FF,U+0750-077F,U+FB50-FDFF,U+FE70-FEFF,U+200C-200E}
@font-face{font-family:Hand;font-weight:400;src:url(${fontBase}/playpen-sans-arabic-latin-400-normal.woff2);unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+2212,U+20AC}
@font-face{font-family:Hand;font-weight:600;src:url(${fontBase}/playpen-sans-arabic-arabic-600-normal.woff2);unicode-range:U+0600-06FF,U+0750-077F,U+FB50-FDFF,U+FE70-FEFF,U+200C-200E}
@font-face{font-family:Hand;font-weight:600;src:url(${fontBase}/playpen-sans-arabic-latin-600-normal.woff2);unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+2212,U+20AC}
@font-face{font-family:Ruqaa;font-weight:700;src:url(${fontBase}/aref-ruqaa-arabic-700-normal.woff2);unicode-range:U+0600-06FF,U+0750-077F,U+FB50-FDFF,U+FE70-FEFF,U+200C-200E}
@font-face{font-family:Ruqaa;font-weight:700;src:url(${fontBase}/aref-ruqaa-latin-700-normal.woff2);unicode-range:U+0000-00FF,U+2000-206F}
html,body{margin:0;width:1280px;height:720px;overflow:hidden;background:#000}
#board{position:absolute;inset:0;overflow:hidden;font-family:Hand,sans-serif;color:var(--ink)}
.frame{position:absolute;inset:0;pointer-events:none}
.frame.wood{box-shadow:inset 0 0 0 22px #8b5a2b, inset 0 0 0 26px #5e3b19, inset 0 0 38px 30px rgba(0,0,0,.35);background:linear-gradient(#0000,#0000)}
.frame.darkf{box-shadow:inset 0 0 0 16px #3a3d42, inset 0 0 0 19px #1e2024, inset 0 0 40px 24px rgba(0,0,0,.45)}
.frame.metal{box-shadow:inset 0 0 0 16px #cfd5db, inset 0 0 0 19px #98a1ab, inset 0 0 30px 14px rgba(0,0,0,.12)}
.frame.thinf{box-shadow:inset 0 0 0 14px transparent, inset 0 0 0 16px rgba(255,255,255,.55), inset 0 0 0 19px transparent}
.tray{position:absolute;left:60px;right:60px;bottom:0;height:20px;background:linear-gradient(#a06a35,#6d441d);border-radius:6px 6px 0 0;box-shadow:0 -2px 6px rgba(0,0,0,.35)}
.tray.dark{background:linear-gradient(#4a4e54,#2a2d31)} .tray.metalt{background:linear-gradient(#e6eaee,#a9b1ba)}
.tray i{position:absolute;top:-9px;width:60px;height:10px;border-radius:5px;transform:rotate(-2deg)}
.tray b{position:absolute;top:-22px;width:26px;height:24px;border-radius:5px}
.tray .eraser{position:absolute;right:140px;top:-14px;width:80px;height:16px;border-radius:3px;background:linear-gradient(#e8d9a8 0 60%,#3b3b3b 60%)}
.spiral{position:absolute;right:14px;top:0;bottom:0;width:26px;background:radial-gradient(circle at 13px 13px,#2a2a2a 0 6px,transparent 7px) 0 0/26px 44px repeat-y}
.margin{position:absolute;right:104px;top:0;bottom:0;width:2px;background:#e57373;opacity:.8}
#content{position:absolute;left:96px;right:96px;top:36px;bottom:60px;direction:rtl}
body[data-style=notebook] #content{left:70px;right:132px}
.page{position:absolute;inset:0;visibility:hidden;color:var(--ink)}
.title{font-family:Ruqaa,Hand,serif;font-weight:700;font-size:calc(64px * var(--z,1));line-height:1.25;color:var(--title);margin:0 0 6px;padding-bottom:8px;border-bottom:3px dashed color-mix(in srgb,var(--title) 55%,transparent);display:block}
.it{margin:0 0 14px;font-size:calc(40px * var(--z,1));line-height:1.55;position:relative}
.it.math{direction:ltr;text-align:center;color:var(--math);font-size:calc(50px * var(--z,1));line-height:1.3;padding:6px 0}
.it.line{direction:ltr;text-align:left;color:var(--accent);font-size:calc(36px * var(--z,1))}
.it.code pre{margin:0;font:600 calc(28px * var(--z,1))/1.35 monospace;white-space:pre-wrap;text-align:left;color:var(--accent);background:rgba(0,0,0,.18);border-radius:10px;padding:10px 16px}
.it.list{padding:0;list-style:none}
.it.list .li{position:relative;padding-right:46px;margin:2px 0}
.it.list .li::before{content:"";position:absolute;right:8px;top:.62em;width:16px;height:16px;border-radius:50%;background:var(--accent)}
.it table{border-collapse:collapse;margin:4px auto;font-size:calc(34px * var(--z,1))}
.it td,.it th{unicode-bidi:isolate}
.it.math .katex-display{margin:.2em 0}
.it td,.it th{border:2.5px solid color-mix(in srgb,var(--ink) 70%,transparent);padding:4px 22px;text-align:center}
.it th{color:var(--accent)}
.w{display:inline-block;white-space:pre}
.w.en{color:var(--accent);margin:0 .28em} .w.mi{margin:0 .22em} .w.hi{color:var(--hi)}
.w .katex{font-size:1.02em;color:var(--math)}
html.cap,html.cap body{background:transparent!important}.cap #board{background:none!important}.cap .frame,.cap .tray,.cap .spiral,.cap .margin{display:none!important}
.cap-skel .it.code .cl,.cap-skel .it table td,.cap-skel .it table th,.cap-skel .it table td *,.cap-skel .it table th *{color:transparent!important}
.cap-text .it.code pre{background:none!important}.cap-text .it table td,.cap-text .it table th{border-color:transparent!important}
.chalk-text{filter:url(#rough)} .title.chalk-text{filter:url(#rough2)}
#pen{position:absolute;left:0;top:0;width:52px;height:52px;visibility:hidden;pointer-events:none;filter:drop-shadow(2px 3px 2px rgba(0,0,0,.35))}
#sponge{position:absolute;top:30px;bottom:50px;width:70px;border-radius:10px;background:linear-gradient(90deg,#e8d38b,#caa96a);box-shadow:0 0 18px rgba(0,0,0,.45);visibility:hidden}
#sponge::after{content:"";position:absolute;inset:6px 0;border-radius:6px;background:repeating-linear-gradient(0deg,rgba(0,0,0,.07) 0 4px,transparent 4px 9px)}
`;
}

// bgUrl (optional file:// image from bgFile()) replaces the procedural background AND the drawn frame (the image carries its own).
// lang: the lesson language (storyboard lesson.lang). "en" lays the board out left-to-right; anything else keeps the Arabic (RTL) layout.
export function sceneHTML(scene, style, fontBase, katexBase, bgUrl = null, lang = "ar", z = 1) {
  const S = STYLES[style];
  const EN = lang === "en";
  const esc = (x) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const tex = (t, display) => katex.renderToString(t, { displayMode: !!display, throwOnError: false });
  const clean = cleanMd;
  const isLat = (t) => /[A-Za-z]/.test(t) && !/[\u0600-\u06FF]/.test(t);
  const wordsHTML = (md) => {
    const toks = tokenizeDisplay(md);
    const bare = (s) => s.replace(/[،؛؟]+$/, "");   // "Rate،" is still part of the English phrase; its Arabic comma is laid out right-to-left
    // consecutive Latin words form ONE left-to-right chunk, so "Simplex Method" is not reversed inside Arabic text
    const out = [];
    if (EN) {
      // English: every word is its own wrappable chunk (an inline-block per word, normal spaces between them), so sentences wrap inside the frame
      const parts = toks.map((k) => (k.math != null
        ? `<span class="w mi" data-wt="${Math.max(3, Math.round(k.math.length * 0.7))}" dir="ltr" style="unicode-bidi:isolate">${tex(k.math)}</span>`
        : `<span class="w" data-wt="${Math.max(1, k.t.length)}" dir="ltr">${esc(k.t)}</span>`));
      return parts.map((p, i) => (i && toks[i].gap ? " " : "") + p).join("");
    }
    for (let i = 0; i < toks.length; i++) {
      const k = toks[i];
      if (k.math != null) { out.push(`<span class="w mi" data-wt="${Math.max(3, Math.round(k.math.length * 0.7))}" dir="ltr" style="unicode-bidi:isolate">${tex(k.math)}</span>`); continue; }
      if (isLat(bare(k.t))) {
        let j = i, g = [];
        while (j < toks.length && toks[j].t != null && isLat(bare(toks[j].t))) { g.push(toks[j].t); if (/[،؛؟]$/.test(toks[j++].t)) break; }
        i = j - 1; const txt = g.join(" ");
        out.push(`<span class="w en" data-n="${g.length}" data-wt="${Math.max(1, txt.length)}" dir="${bare(txt) === txt ? "ltr" : "rtl"}" style="unicode-bidi:isolate">${bare(txt) === txt ? esc(txt) : `<bdi dir="ltr">${esc(bare(txt))}</bdi>${esc(txt.slice(bare(txt).length))} `}</span>`); continue;
      }
      out.push(`<span class="w" data-wt="${Math.max(1, k.t.length)}">${esc(k.t)} </span>`);
    }
    return out.join("");
  };
  const inlineHTML = (md) => clean(md).split(/(\$[^$]+\$)/).map((x) => (/^\$[^$]+\$$/.test(x) ? `<span dir="ltr" style="unicode-bidi:isolate">${tex(x.slice(1, -1))}</span>` : esc(x))).join("");
  const items = scene.items.map((it, i) => {
    const latin = (s) => (/[\u0600-\u06FF]/.test(String(s)) ? "" : 'dir="ltr" ');   // an English-only line in an Arabic lesson must not be laid out right-to-left
    const cls = `it ${it.k}`; const attr = `data-i="${i}" data-k="${it.k}"`;
    if (it.k === "title") return `<h1 class="title it" ${latin(it.md)}${attr}>${wordsHTML(it.md)}</h1>`;
    if (it.k === "text") return `<div class="${cls}" ${latin(it.md)}${attr}>${wordsHTML(it.md)}</div>`;
    if (it.k === "math") return `<div class="${cls}" ${attr}><span class="w" data-wt="${Math.max(6, (it.tex || "").length)}" dir="ltr">${tex(it.tex || "", true)}</span></div>`;
    if (it.k === "line") return `<div class="${cls}" ${attr}><span class="w" data-wt="${(it.md || "").length}" dir="ltr">${esc(it.md)}</span></div>`;
    if (it.k === "code") return `<div class="${cls}" ${attr}><pre dir="ltr">${String(it.md || "").split("\n").map((l) => `<span class="cl">${esc(l)}</span>`).join("\n")}</pre></div>`;
    if (it.k === "list") return `<div class="${cls}" ${attr}>${it.items.map((l) => `<div class="li">${wordsHTML(l)}</div>`).join("")}</div>`;
    if (it.k === "table") return `<div class="${cls}" ${attr}><table dir="${it.rows.some((r) => r.some((c) => /[\u0600-\u06FF]/.test(c))) ? "rtl" : "ltr"}">${it.rows.map((r, ri) => `<tr>${r.map((c) => (ri === 0 ? `<th dir="auto">${inlineHTML(c)}</th>` : `<td dir="auto">${inlineHTML(c)}</td>`)).join("")}</tr>`).join("")}</table></div>`;
    return "";
  }).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${katexBase}/katex.min.css"><style>${boardCSS(fontBase)}${EN ? EN_CSS : ""}
body{--ink:${S.ink};--accent:${S.accent};--title:${S.title};--math:${S.math};--hi:${S.hi};--z:${z}}
#board{${bgUrl ? `background:#000 url("${bgUrl}") center/cover no-repeat;` : BG[S.bg]}}
</style></head><body data-style="${style}"${EN ? ' data-lang="en"' : ""}>
<svg width="0" height="0" style="position:absolute"><filter id="rough"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="2" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2.2"/></filter><filter id="rough2"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="2" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="1.1"/></filter></svg>
<div id="board"><div id="deco" style="display:contents">${bgUrl ? "" : FRAME[S.frame]}</div><div id="content"><div id="measure" style="position:absolute;visibility:hidden;left:0;right:0;top:0">${items}</div><div id="pages"></div></div></div>
<script>
const CFG=${JSON.stringify({ pen: S.pen, chalk: S.pen === "chalk", ...(EN ? { en: true } : {}) })};
// every page has its own style (the style changes at each page / erase): colours are variables on the .page, background + frame are swapped by setStyle()
const STY=${JSON.stringify(Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, { ink: v.ink, accent: v.accent, title: v.title, math: v.math, hi: v.hi, chalk: v.pen === "chalk", bg: BG[v.bg].replace(/^background:/, "").replace(/;\s*$/, ""), frame: FRAME[v.frame] }])))};
window.setStyle=(name,bgUrl)=>{const t=STY[name];if(!t)return;document.body.dataset.style=name;const b=document.getElementById('board');
  b.style.background=bgUrl?('#000 url("'+bgUrl+'") center/cover no-repeat'):t.bg;document.getElementById('deco').innerHTML=bgUrl?'':t.frame};
// Layer capture API (the frames themselves are composed by compose.py: the pen / highlight / eraser are drawn there, 30 times per second).
window.measure=()=>{const out=[];document.querySelectorAll('#measure > .it').forEach(e=>out.push(e.getBoundingClientRect().height+14));return {heights:out,avail:document.getElementById('content').getBoundingClientRect().height}};
// plan = {pages:[{items:[idx..]}], items:[{scale}]}: clones the measured items into one .page per board page (static: no animation state)
window.build=(plan)=>{const pagesEl=document.getElementById('pages');const src=[...document.querySelectorAll('#measure > .it')];
  plan.pages.forEach((p,pi)=>{const el=document.createElement('div');el.className='page';el.dataset.p=pi;
    const st=STY[p.style]||null;if(st){el.dataset.st=p.style;el.style.cssText='--ink:'+st.ink+';--accent:'+st.accent+';--title:'+st.title+';--math:'+st.math+';--hi:'+st.hi}
    p.items.forEach(ii=>{const c=src[ii].cloneNode(true);c.dataset.i=ii;if(st?st.chalk:CFG.chalk)c.classList.add('chalk-text');
      const sc=plan.items[ii]&&plan.items[ii].scale;if(sc&&sc<1){c.style.transformOrigin=CFG.en?'top left':'top right';c.style.transform='scale('+sc+')'}
      el.appendChild(c)});
    pagesEl.appendChild(el)});
  // tiny hand-written wobble, fixed per word
  document.querySelectorAll('#pages .it .w:not(.mi)').forEach((w,k)=>{if(w.closest('.math,.line,.code'))return;w.style.transform='rotate('+((((k*37)%7)-3)*0.35).toFixed(2)+'deg)'});
};
const UNIT_SEL=(it)=>it.classList.contains('table')?'th,td':it.classList.contains('code')?'.cl':'.w';
// geometry of every item of every page, in board pixels: bbox + units (word / cell / code line) with their line rectangles and direction
window.geom=(only)=>{const br=document.getElementById('board').getBoundingClientRect();const R=(r)=>[+(r.left-br.left).toFixed(1),+(r.top-br.top).toFixed(1),+r.width.toFixed(1),+r.height.toFixed(1)];
  return [...document.querySelectorAll('#pages .page')].filter((pg)=>only==null||+pg.dataset.p===only).map(pg=>[...pg.querySelectorAll('.it')].map(it=>{
    const units=[...it.querySelectorAll(UNIT_SEL(it))].map(u=>{let rs;
      if(u.matches('.cl')){const rg=document.createRange();rg.selectNodeContents(u);rs=[...rg.getClientRects()].filter(r=>r.width>1)}
      else if(u.matches('th,td')){rs=[u.getBoundingClientRect()]}
      else{const r=u.getBoundingClientRect();rs=[r];const li=u.closest('.li');   // the first word of a bullet also covers the bullet dot
        if(li&&li.querySelector('.w')===u){const lr=li.getBoundingClientRect();const rtl=getComputedStyle(li).direction==='rtl';   /* the BULLET side is the list's, not the word's (a math word is ltr inside an rtl list) */rs=[{left:rtl?r.left:lr.left,right:rtl?lr.right:r.right,top:r.top,width:(rtl?lr.right-r.left:r.right-lr.left),height:r.height}]}}
      const dir=u.matches('.cl')||u.closest('.math,.line,.code')?'ltr':getComputedStyle(u).direction;
      return {n:+u.dataset.n||1,len:(u.textContent||'').length,dir:dir==='rtl'?'rtl':'ltr',rects:rs.map(R)}});
    return {i:+it.dataset.i,k:it.dataset.k,bbox:R(it.getBoundingClientRect()),units}}))};
// capture helpers: show only page p / item i (or nothing) with the board background removed
window.show=(p,i)=>{document.querySelectorAll('.page').forEach(el=>{const on=+el.dataset.p===p;el.style.visibility=on?'visible':'hidden';el.querySelectorAll('.it').forEach(x=>{x.style.visibility=on&&(i===-1||+x.dataset.i===i)?'visible':'hidden'})})};
window.mode=(m)=>{document.body.classList.toggle('cap-skel',m==='skel');document.body.classList.toggle('cap-text',m==='text')};
window.cap=(on)=>{document.documentElement.classList.toggle('cap',on);document.body.classList.toggle('cap',on)};
</script></body></html>`;
}

// Sprites (transparent PNGs, captured once per scene by render.mjs): the pen and the wiping tool. The tool is drawn for a left-to-right sweep
// (its leading side is the RIGHT one); compose.py mirrors it for right-to-left (Arabic) boards.
export const TOOL_W = 96, TOOL_H = 700;
const TOOLS = {
  felt: `<div style="position:absolute;left:0;top:20px;width:34px;height:660px;border-radius:10px 4px 4px 10px;background:linear-gradient(90deg,#b07a3f,#8b5a2b 60%,#6d441d)"></div>
<div style="position:absolute;left:6px;top:290px;width:22px;height:120px;border-radius:11px;background:linear-gradient(90deg,#c58b4a,#8b5a2b)"></div>
<div style="position:absolute;left:30px;top:20px;width:62px;height:660px;border-radius:4px 14px 14px 4px;background:repeating-linear-gradient(0deg,#4a4f4c 0 5px,#3a3e3c 5px 10px);box-shadow:inset -8px 0 14px rgba(255,255,255,.18)"></div>`,
  sponge: `<div style="position:absolute;left:0;top:20px;width:30px;height:660px;border-radius:8px 3px 3px 8px;background:linear-gradient(90deg,#9aa4ae,#6f7a85)"></div>
<div style="position:absolute;left:4px;top:290px;width:20px;height:120px;border-radius:10px;background:linear-gradient(90deg,#5b9bd5,#2f6fb0)"></div>
<div style="position:absolute;left:26px;top:20px;width:66px;height:660px;border-radius:4px 14px 14px 4px;background:radial-gradient(circle at 30% 20%,#ffe66d 0 3px,transparent 4px) 0 0/16px 16px,linear-gradient(90deg,#f4cf4d,#e0b72f)"></div>`,
  rubber: `<div style="position:absolute;left:0;top:20px;width:92px;height:660px;border-radius:12px 26px 26px 12px;background:linear-gradient(90deg,#f0a1b0,#e57f94 70%,#d96a82);box-shadow:inset -10px 0 16px rgba(255,255,255,.3)"></div>
<div style="position:absolute;left:0;top:20px;width:34px;height:660px;border-radius:12px 0 0 12px;background:linear-gradient(90deg,#2a5ea8,#1c4a8c)"></div>`,
  roller: `<div style="position:absolute;left:0;top:16px;width:92px;height:668px;border-radius:46px/14px;background:linear-gradient(90deg,rgba(255,255,255,.55),rgba(190,225,255,.75) 18%,rgba(255,255,255,.9) 34%,rgba(150,200,240,.7) 62%,rgba(90,150,210,.8));box-shadow:inset 0 0 0 2px rgba(255,255,255,.55)"></div>
<div style="position:absolute;left:36px;top:0;width:20px;height:700px;border-radius:10px;background:linear-gradient(90deg,#ccd5de,#8e9aa6)"></div>`,
};
export const TOOL_OF = { chalk: "felt", blackboard: "felt", whiteboard: "sponge", notebook: "rubber", blueprint: "roller" };
// The pen leans to the right (body up-right of the tip): right for left-to-right writing (the body hangs over what is still blank). For right-to-left
// writing (Arabic words) the sprite is mirrored (`rtl`), otherwise the body covers the words that were just written. The shadow is not mirrored.
export function spriteHTML(style, which, rtl = false) {
  const S = STYLES[style];
  const pen = rtl ? `<div style="display:inline-block;line-height:0;transform:scaleX(-1)">${PEN[S.pen]}</div>` : PEN[S.pen];
  const body = which === "pen" ? `<div id="s" style="position:absolute;left:8px;top:8px;filter:drop-shadow(2px 3px 2px rgba(0,0,0,.35))">${pen}</div>`
    : `<div id="s" style="position:absolute;left:0;top:0;width:${TOOL_W}px;height:${TOOL_H}px;filter:drop-shadow(5px 6px 5px rgba(0,0,0,.4))">${TOOLS[TOOL_OF[style]]}</div>`;
  return `<!doctype html><html style="background:transparent"><body style="margin:0;background:transparent;width:${which === "pen" ? 80 : TOOL_W + 20}px;height:${which === "pen" ? 80 : TOOL_H + 20}px;position:relative">${body}</body></html>`;
}
