(()=>{var g="314.0.8",d=`https://cdn.jsdelivr.net/pyodide/v${g}/full/`,b=`basmagi-python-${g}`,h={basic:{label:"Python, NumPy, Matplotlib, Pillow",labelAr:"Python \u0645\u0639 NumPy \u0648Matplotlib \u0648Pillow",requires:[],download:19610015,unpacked:51903976,files:[["pyodide.mjs",17758],["pyodide.asm.mjs",1250259],["pyodide.asm.wasm",9597892],["python_stdlib.zip",2545550],["pyodide-lock.json",119077],["contourpy-1.3.3-cp314-cp314-pyemscripten_2026_0_wasm32.whl",118874],["cycler-0.12.1-py3-none-any.whl",8321],["fonttools-4.62.1-py3-none-any.whl",1152647],["kiwisolver-1.5.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",36616],["matplotlib-3.10.8-cp314-cp314-pyemscripten_2026_0_wasm32.whl",6982033],["numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl",2960568],["packaging-26.1-py3-none-any.whl",95852],["pillow-12.2.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",1037806],["pyparsing-3.3.2-py3-none-any.whl",122781],["python_dateutil-2.9.0.post0-py2.py3-none-any.whl",229892],["pytz-2026.1.post1-py2.py3-none-any.whl",510489],["six-1.17.0-py2.py3-none-any.whl",11050]]},science:{label:"SciPy, scikit-image",labelAr:"SciPy \u0648scikit-image",requires:["basic"],download:26651653,unpacked:73406176,files:[["decorator-5.2.1-py3-none-any.whl",9167],["imageio-2.37.3-py3-none-any.whl",317646],["lazy_loader-0.5-py3-none-any.whl",8044],["networkx-3.6.1-py3-none-any.whl",1084840],["pywavelets-1.9.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",926489],["scikit_image-0.26.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",9518861],["scipy-1.18.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",14029750],["setuptools-82.0.1-py3-none-any.whl",756856]]},opencv:{label:"OpenCV (cv2)",labelAr:"OpenCV (cv2)",requires:["basic"],download:10675764,unpacked:37572512,files:[["opencv_python-4.11.0.86-cp314-cp314-pyemscripten_2026_0_wasm32.whl",10675764]]},ml:{label:"pandas, scikit-learn",labelAr:"pandas \u0648scikit-learn",requires:["science"],download:8825908,unpacked:33136116,files:[["joblib-1.5.3-py3-none-any.whl",180317],["pandas-3.0.2-cp314-cp314-pyemscripten_2026_0_wasm32.whl",4177749],["scikit_learn-1.8.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",4449204],["threadpoolctl-3.6.0-py3-none-any.whl",18638]]}};var p=self,j=10*1024*1024,M=`
import os, sys, warnings
from pyodide.code import eval_code_async
from pyodide.ffi import to_js
os.environ['MPLBACKEND'] = 'Agg'
os.makedirs('/work', exist_ok=True)
os.chdir('/work')
warnings.filterwarnings('ignore', message='.*non-interactive.*')
_bm_ns = {'__name__': '__main__'}
_bm_done = set()

def _bm_array(a, bgr=False):
    import numpy as np
    a = np.asarray(a)
    if a.dtype == bool: a = a.astype(np.uint8) * 255
    elif a.dtype != np.uint8:
        a = a.astype(float)
        if a.size and a.max() <= 1.0: a = a * 255
        a = np.clip(a, 0, 255).astype(np.uint8)
    if a.ndim == 2: a = np.stack([a] * 3, axis=-1)
    elif a.shape[2] == 4:
        alpha = a[..., 3:4].astype(float) / 255
        rgb = a[..., :3][..., ::-1] if bgr else a[..., :3]
        a = (rgb * alpha + 255 * (1 - alpha)).astype(np.uint8)
        bgr = False
    a = a[..., :3]
    if bgr: a = a[..., ::-1]
    sys.stdout.flush()
    _bm_img(a.shape[1], a.shape[0], to_js(np.ascontiguousarray(a).tobytes()))

def _bm_figures(*args, **kwargs):
    plt = sys.modules.get('matplotlib.pyplot')
    if not plt: return
    for n in plt.get_fignums():
        canvas = plt.figure(n).canvas
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', DeprecationWarning)
            canvas.draw()
        _bm_array(canvas.buffer_rgba())
    plt.close('all')

def _bm_patch(names):
    if 'matplotlib' in names:
        import matplotlib.pyplot as plt
        plt.show = _bm_figures
    if 'PIL' in names:
        from PIL import Image
        Image.Image.show = lambda self, *a, **k: _bm_array(self.convert('RGBA'))
    if 'cv2' in names:
        import cv2
        cv2.imshow = lambda title, img: _bm_array(img, bgr=True)
        cv2.waitKey = lambda *a: -1
        cv2.destroyAllWindows = lambda: None

async def _bm_run(code):
    try:
        value = await eval_code_async(code, _bm_ns, filename='<cell>')
        if value is not None: print(repr(value))
    finally:
        _bm_figures()
        sys.stdout.flush()
        sys.stderr.flush()
`,r=null,P={},v=0,y="",_="text",x=0,f=e=>p.postMessage({...e,id:v});function m(){y&&f({t:"out",o:{k:_,s:y}}),y="",x=Date.now()}function k(e){let c=new TextDecoder;return i=>(e!==_&&(m(),_=e),y+=c.decode(i,{stream:!0}),(y.length>4e3||Date.now()-x>200)&&m(),i.length)}async function O(){if(r)return;let e=p.caches,c=()=>e.open(b),i=async t=>{let a=String(t?.url??t),l=a.startsWith(d)?await(await c()).match(a):void 0;if(!l)throw new TypeError(`Blocked: ${a} is not part of the downloaded Python packs.`);return l};for(let t=p;t;t=Object.getPrototypeOf(t))(t===p||Object.getOwnPropertyDescriptor(t,"fetch")?.configurable)&&Object.defineProperty(t,"fetch",{value:i,configurable:!1});for(let t of["indexedDB","caches","XMLHttpRequest","WebSocket","EventSource","BroadcastChannel"])for(let a=p;a;a=Object.getPrototypeOf(a))Object.getOwnPropertyDescriptor(a,t)?.configurable&&Object.defineProperty(a,t,{value:void 0,configurable:!1});P=(await(await p.fetch(d+"pyodide-lock.json")).json()).packages;let n=d+"pyodide.mjs",{loadPyodide:o}=await import(n),s=await o({indexURL:d});s.globals.set("_bm_img",(t,a,l)=>{m(),f({t:"out",o:{k:"img",w:t,h:a,rgb:l}})}),await s.runPythonAsync(M),s.setStdout({write:k("text")}),s.setStderr({write:k("warn")}),r=s}async function E(e,c){let i=r.pyimport("pyodide.code").find_imports(e),n=i.toJs();i.destroy();let o=[];for(let a of n){let l=Object.entries(P).find(([,w])=>w.imports.includes(a));if(!l)continue;let[S,A]=l,u=Object.keys(h).find(w=>h[w].files.some(F=>F[0]===A.file_name));if(!u||!c.includes(u))throw new Error(u?`MISSING_PACK:${a}:${u}`:`The package "${a}" is not included in the Python packs.`);o.push(S)}if(n.includes("PIL")&&!o.includes("numpy")&&o.push("numpy"),!o.length)return;await r.loadPackage(o,{messageCallback:()=>{}});let s=r.globals.get("_bm_patch"),t=r.toPy(n.filter(a=>["matplotlib","PIL","cv2"].includes(a)));s(t),t.destroy(),s.destroy()}function C(e){let c=new Map(e.map(n=>[n.name,n.bytes])),i=[];for(let n of r.FS.readdir("/work")){if(n==="."||n==="..")continue;let o=r.FS.stat("/work/"+n);if(!r.FS.isFile(o.mode)||o.size>j)continue;let s=r.FS.readFile("/work/"+n),t=c.get(n);(!t||t.length!==s.length||t.some((a,l)=>a!==s[l]))&&i.push({name:n,bytes:s})}return i}async function I(e){v=e.id;let c=!0,i=[];try{await O();for(let s of e.files)r.FS.writeFile("/work/"+s.name,s.bytes);let n=e.stdin?e.stdin.replace(/\n$/,"").split(`
`):[];r.setStdin({stdin:()=>n.shift()}),await E(e.code,e.packs),f({t:"status"});let o=r.globals.get("_bm_run");try{await o(e.code)}finally{o.destroy()}i=C(e.files)}catch(n){c=!1,m();let o=String(n?.message||n),s=o.indexOf('File "<cell>"');f({t:"out",o:{k:"err",s:(s>0?`Traceback (most recent call last):
  `+o.slice(s):o)+`
`}})}m(),f({t:"done",ok:c,files:i})}p.onmessage=e=>{I(e.data)};})();
