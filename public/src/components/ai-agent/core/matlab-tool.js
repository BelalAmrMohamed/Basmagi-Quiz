// The run_matlab tool: the notebook's MATLAB interpreter in its own worker, with the chat's images as files.
import { chatFiles, imageUrl, toBase64 } from "./python-tool.js";
import { createCodeRunCard } from "../components/code-run-card.js";

const BASE = "/assets/notebook-runtime/";
const RUN_MS = 90_000;
const MAX_SIDE = 2048;
const ALIASES = { "peppers.png": "pepper.png", "test5.png": "pepper.png" };

let worker = null, key = null, runId = 0, queue = Promise.resolve(), manifest = null;
const loaded = new Set();
const kill = () => { worker?.terminate(); worker = null; loaded.clear(); };

async function decodeImage({ name, bytes }) {
  const bmp = await createImageBitmap(new Blob([bytes]));
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const g = canvas.getContext("2d");
  g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const data = new Uint8Array(canvas.width * canvas.height * 3);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) data.set([px[j], px[j + 1], px[j + 2]], i);
  const ext = (name.split(".").pop() || "png").toLowerCase();
  return { width: canvas.width, height: canvas.height, channels: 3, data, bitDepth: 24, format: ext === "jpeg" ? "jpg" : ext, fileSize: bytes.length, colorType: "truecolor", filename: `/vfs/${name}` };
}

/** Sample images of the notebook (cameraman.tif, peppers.png, …) that the code mentions by name. */
async function samples(code) {
  manifest ??= await fetch(`${BASE}assets/manifest.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const names = new Map(manifest.map((n) => [n.toLowerCase(), n]));
  const out = [];
  for (const [, quoted] of code.matchAll(/['"]([^'"\n]{1,200})['"]/g)) {
    const lower = quoted.split(/[\\/]/).pop().toLowerCase();
    const real = names.get(lower) ?? names.get(ALIASES[lower] ?? "");
    if (!real || loaded.has(real)) continue;
    const response = await fetch(`${BASE}assets/${encodeURIComponent(real)}.json`);
    if (!response.ok) continue;
    const { b64, ...meta } = await response.json();
    out.push([real, { ...meta, data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }]);
  }
  return out;
}

function exec(code, inputs, signal) {
  return new Promise((resolve) => {
    const result = { ok: false, text: "", figures: new Map(), written: new Map() };
    if (signal?.aborted) return resolve({ ...result, text: "Stopped." });
    const id = ++runId;
    let extra = 0;
    const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); resolve(result); };
    const fail = (message) => { kill(); result.text += `\n${message}`; finish(); };
    const stop = () => fail("Stopped.");
    const timer = setTimeout(() => fail("The run took too long and was stopped."), RUN_MS);
    signal?.addEventListener("abort", stop);
    const say = (s) => { if (result.text.length < 20_000) result.text += String(s).slice(0, 20_000 - result.text.length); };
    worker.onerror = () => fail("MATLAB stopped unexpectedly.");
    worker.onmessage = ({ data: m }) => {
      if (m.t === "print") say(m.s);
      else if (m.t === "warn") say(`Warning: ${m.s}\n`);
      else if (m.t === "img") result.figures.set(m.tool ? `tool${++extra}` : m.fig, { w: m.w, h: m.h, rgb: m.rgb });
      else if (m.t === "figure") result.figures.set(m.id, { spec: m.spec });
      else if (m.t === "closefig") result.figures.delete(m.id);
      else if (m.t === "wrote") result.written.set(m.name, m.img);
      // There is no camera or video in the chat: answer so the script fails instead of waiting.
      else if (m.t === "cam") worker.postMessage(m.op === "open" ? { t: "camopen", ok: false, err: "No camera in the chat." } : m.op === "list" ? { t: "camlist", names: [] } : { t: "camframe", rgb: null });
      else if (m.t === "vid" && m.req) worker.postMessage({ t: "vidres", req: m.req, ok: false, err: "Video is not available in the chat." });
      else if (m.t === "done" && m.id === id) {
        if (m.error) say(`${m.error}\n`);
        result.ok = !m.error;
        finish();
      }
    };
    for (const [name, img] of inputs) worker.postMessage({ t: "putFile", name, img });
    worker.postMessage({ t: "run", id, src: code });
  });
}

/** A gray or RGB interpreter image as RGB for the canvas. */
function toRgb({ width: w, height: h, channels, data }) {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = data[i * channels + (channels === 1 ? 0 : c)];
  return { w, h, rgb };
}

export function runMatlabTool(toolCall, { conversation, history, attachments, signal, container, vision }) {
  const job = queue.then(async () => {
    const code = String(toolCall.input?.code || "");
    if (!code.trim()) return "No code was given.";
    if (conversation !== key) { kill(); key = conversation; }
    worker ??= new Worker(`${BASE}worker.js`);
    const inputs = [];
    for (const file of chatFiles(history, attachments)) {
      if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name) || loaded.has(file.name)) continue;
      try { inputs.push([file.name, await decodeImage(file)]); } catch { /* not a readable image */ }
    }
    inputs.push(...await samples(code));
    inputs.forEach(([name]) => loaded.add(name));
    const result = await exec(code, inputs, signal);

    const images = [];
    for (const figure of [...result.figures.values()].slice(0, 8)) {
      try {
        if (figure.spec) images.push(await (await import(`${BASE}agent.js`)).figureToPng(figure.spec));
        else images.push(imageUrl(figure));
      } catch { result.text += "\nA figure could not be drawn."; }
    }
    const files = [...result.written].slice(0, 6).map(([name, img]) => {
      const png = imageUrl(toRgb(img)).split(",")[1];
      return { name: name.replace(/\.[^.]*$/, "") + ".png", size: png.length, base64: png };
    });
    const output = result.text.trim();
    const record = { label: "MATLAB", icon: "📊", code, ok: result.ok, output, images, files };
    const view = images[0] || (files[0] && `data:image/png;base64,${files[0].base64}`);
    toolCall.resultMeta = { codeRun: record, ...(vision && view ? { imageView: { source: "matlab", label: "MATLAB output", src: view, index: 1, total: 1 } } : {}) };
    container.appendChild(createCodeRunCard(record));
    return [
      result.ok ? "Ran successfully." : "The code failed.",
      output ? `Output:\n${output.slice(0, 6000)}` : "No text output.",
      images.length ? `${images.length} figure(s) are already shown to the user.` : "",
      files.length ? `Images written (shown to the user): ${files.map((f) => f.name).join(", ")}` : "",
      loaded.size ? `Images available to imread: ${[...loaded].slice(0, 30).join(", ")}` : "",
    ].filter(Boolean).join("\n");
  });
  queue = job.catch(() => {});
  return job;
}
