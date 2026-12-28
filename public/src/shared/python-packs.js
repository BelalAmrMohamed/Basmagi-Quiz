// =============================================================================
// public/src/shared/python-packs.js
// The optional Python (Pyodide) download, shared by the notebook runtime and (later) the AI Agent plugin,
// so a pack downloaded in one place is never downloaded again. Nothing here runs without a user click.
// Sizes and file names come from the Pyodide release of PY_VERSION: regenerate them when changing it.
// =============================================================================
export const PY_VERSION = "314.0.8";
export const PY_BASE = `https://cdn.jsdelivr.net/pyodide/v${PY_VERSION}/full/`;
export const PY_CACHE = `basmagi-python-${PY_VERSION}`;

/** download = bytes over the network (approximate for Python itself), unpacked = bytes once unzipped. */
export const PY_PACKS = {
 "basic": {
  "label": "Python, NumPy, Matplotlib, Pillow",
  "labelAr": "Python مع NumPy وMatplotlib وPillow",
  "requires": [],
  "download": 19610015,
  "unpacked": 51903976,
  "files": [
   [
    "pyodide.mjs",
    17758
   ],
   [
    "pyodide.asm.mjs",
    1250259
   ],
   [
    "pyodide.asm.wasm",
    9597892
   ],
   [
    "python_stdlib.zip",
    2545550
   ],
   [
    "pyodide-lock.json",
    119077
   ],
   [
    "contourpy-1.3.3-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    118874
   ],
   [
    "cycler-0.12.1-py3-none-any.whl",
    8321
   ],
   [
    "fonttools-4.62.1-py3-none-any.whl",
    1152647
   ],
   [
    "kiwisolver-1.5.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    36616
   ],
   [
    "matplotlib-3.10.8-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    6982033
   ],
   [
    "numpy-2.4.6-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    2960568
   ],
   [
    "packaging-26.1-py3-none-any.whl",
    95852
   ],
   [
    "pillow-12.2.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    1037806
   ],
   [
    "pyparsing-3.3.2-py3-none-any.whl",
    122781
   ],
   [
    "python_dateutil-2.9.0.post0-py2.py3-none-any.whl",
    229892
   ],
   [
    "pytz-2026.1.post1-py2.py3-none-any.whl",
    510489
   ],
   [
    "six-1.17.0-py2.py3-none-any.whl",
    11050
   ]
  ]
 },
 "science": {
  "label": "SciPy, scikit-image",
  "labelAr": "SciPy وscikit-image",
  "requires": [
   "basic"
  ],
  "download": 26651653,
  "unpacked": 73406176,
  "files": [
   [
    "decorator-5.2.1-py3-none-any.whl",
    9167
   ],
   [
    "imageio-2.37.3-py3-none-any.whl",
    317646
   ],
   [
    "lazy_loader-0.5-py3-none-any.whl",
    8044
   ],
   [
    "networkx-3.6.1-py3-none-any.whl",
    1084840
   ],
   [
    "pywavelets-1.9.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    926489
   ],
   [
    "scikit_image-0.26.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    9518861
   ],
   [
    "scipy-1.18.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    14029750
   ],
   [
    "setuptools-82.0.1-py3-none-any.whl",
    756856
   ]
  ]
 },
 "opencv": {
  "label": "OpenCV (cv2)",
  "labelAr": "OpenCV (cv2)",
  "requires": [
   "basic"
  ],
  "download": 10675764,
  "unpacked": 37572512,
  "files": [
   [
    "opencv_python-4.11.0.86-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    10675764
   ]
  ]
 },
 "ml": {
  "label": "pandas, scikit-learn",
  "labelAr": "pandas وscikit-learn",
  "requires": [
   "science"
  ],
  "download": 8825908,
  "unpacked": 33136116,
  "files": [
   [
    "joblib-1.5.3-py3-none-any.whl",
    180317
   ],
   [
    "pandas-3.0.2-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    4177749
   ],
   [
    "scikit_learn-1.8.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl",
    4449204
   ],
   [
    "threadpoolctl-3.6.0-py3-none-any.whl",
    18638
   ]
  ]
 }
};

/** The pack and everything it needs, dependencies first. */
export const withRequired = (id) => [...PY_PACKS[id].requires.flatMap(withRequired), id];
/** The pack and every pack that needs it. */
export const withDependents = (id) => Object.keys(PY_PACKS).filter((other) => withRequired(other).includes(id));

export async function installedPacks() {
  if (typeof caches === "undefined") return [];
  try {
    const cache = await caches.open(PY_CACHE);
    const have = new Set((await cache.keys()).map((r) => r.url));
    const full = (id) => PY_PACKS[id].files.every(([name]) => have.has(PY_BASE + name));
    return Object.keys(PY_PACKS).filter((id) => withRequired(id).every(full));
  } catch {
    return [];
  }
}

/** Downloads a pack (and what it needs). onProgress gets 0..100. Finished files are kept if it is cancelled. */
export async function downloadPack(id, onProgress, signal) {
  if (typeof caches === "undefined") throw new Error("This browser cannot store the download (try outside private browsing).");
  const cache = await caches.open(PY_CACHE);
  const files = withRequired(id).flatMap((p) => PY_PACKS[p].files);
  const total = files.reduce((sum, [, size]) => sum + size, 0);
  let done = 0;
  for (const [name, size] of files) {
    const url = PY_BASE + name;
    if (!(await cache.match(url))) {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
      const chunks = [];
      let got = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        chunks.push(value);
        got += value.byteLength;
        onProgress?.(Math.min(99, Math.round(((done + got) / total) * 100)));
      }
      const type = response.headers.get("content-type") || "application/octet-stream";
      await cache.put(url, new Response(new Blob(chunks), { headers: { "content-type": type } }));
    }
    done += size;
    onProgress?.(Math.min(99, Math.round((done / total) * 100)));
  }
  onProgress?.(100);
}

export async function deletePack(id) {
  const cache = await caches.open(PY_CACHE);
  const ids = withDependents(id);
  await Promise.all(ids.flatMap((p) => PY_PACKS[p].files.map(([name]) => cache.delete(PY_BASE + name))));
  return ids;
}
