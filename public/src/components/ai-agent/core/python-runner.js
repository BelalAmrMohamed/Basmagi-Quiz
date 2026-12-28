// =============================================================================
// core/python-runner.js
// Runs the agent's Python in the notebook runtime's worker (strict CSP, no network, no site storage).
// The code is written by the model, so every message coming back is treated as untrusted.
// One worker per conversation: variables and files stay until the chat changes or a run is stopped.
// =============================================================================
import { PY_PACKS, installedPacks } from "../../../shared/python-packs.js";

const WORKER_URL = "/assets/notebook-runtime-python/worker.js";
const RUN_MS = 120_000;
const BOOT_MS = 240_000;
const MAX_TEXT = 20_000;
const MAX_IMAGES = 8;
const MAX_FILE = 4 * 1024 * 1024;

export const safeName = (name) => String(name || "").split(/[\\/]/).pop().replace(/[\x00-\x1f]/g, "").replace(/^\.+/, "").slice(0, 100) || "file";

export function createPythonRunner({ createWorker = () => new Worker(WORKER_URL), getPacks = installedPacks, runMs = RUN_MS, bootMs = BOOT_MS } = {}) {
  let worker = null, key = null, runId = 0, queue = Promise.resolve();
  const files = new Map(); // name -> bytes: attachments plus what the code wrote

  const kill = () => { worker?.terminate(); worker = null; };

  function exec(code, packs, signal) {
    return new Promise((resolve) => {
      const result = { ok: false, text: "", images: [], files: [], missingPack: "" };
      if (signal?.aborted) return resolve({ ...result, text: "Stopped." });
      let timer;
      const id = ++runId;
      const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); resolve(result); };
      const fail = (message) => { kill(); result.ok = false; result.text += `\n${message}`; finish(); };
      const stop = () => fail("Stopped.");
      signal?.addEventListener("abort", stop);
      try {
        worker ??= createWorker();
      } catch {
        return fail("Python could not start in this browser.");
      }
      timer = setTimeout(() => fail("Python did not start in time."), bootMs);
      worker.onerror = () => fail("Python crashed. This device may not have enough memory.");
      worker.onmessage = ({ data }) => {
        if (data?.id !== id) return;
        if (data.t === "status") {
          clearTimeout(timer);
          timer = setTimeout(() => fail("The run took longer than 2 minutes and was stopped."), runMs);
        } else if (data.t === "out") {
          const o = data.o || {};
          if (o.k === "img") {
            const { w, h, rgb } = o;
            if (result.images.length < MAX_IMAGES && Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w * h <= 16e6 && rgb?.length === w * h * 3) result.images.push({ w, h, rgb });
          } else if (typeof o.s === "string") {
            let s = o.s;
            const missing = /MISSING_PACK:([\w.]+):(\w+)/.exec(s);
            if (missing && PY_PACKS[missing[2]]) {
              result.missingPack = missing[2];
              s = `"${missing[1]}" needs the "${PY_PACKS[missing[2]].label}" pack, which is not downloaded.\n`;
            }
            if (result.text.length < MAX_TEXT) result.text += s.slice(0, MAX_TEXT - result.text.length);
          }
        } else if (data.t === "done") {
          result.ok = data.ok === true;
          for (const f of Array.isArray(data.files) ? data.files.slice(0, 10) : []) {
            if (!(f?.bytes instanceof Uint8Array) || f.bytes.length > MAX_FILE) continue;
            const name = safeName(f.name);
            files.set(name, f.bytes);
            result.files.push({ name, bytes: f.bytes });
          }
          finish();
        }
      };
      worker.postMessage({ id, code, stdin: "", packs, files: [...files].map(([name, bytes]) => ({ name, bytes })) });
    });
  }

  return {
    /** `attachments`: [{name, bytes}] placed in the working folder. Runs one at a time. */
    run(code, { conversation, attachments = [], signal } = {}) {
      const job = queue.then(async () => {
        if (conversation !== key) { kill(); files.clear(); key = conversation; }
        const packs = await getPacks();
        if (!packs.includes("basic")) return { notInstalled: true };
        for (const a of attachments) if (!files.has(a.name)) files.set(a.name, a.bytes);
        const result = await exec(String(code || ""), packs, signal);
        return { ...result, available: [...files.keys()] };
      });
      queue = job.catch(() => {});
      return job;
    },
    dispose: kill,
  };
}
