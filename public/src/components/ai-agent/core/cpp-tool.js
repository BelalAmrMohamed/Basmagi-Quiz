// The run_cpp tool: the downloaded compiler when present, otherwise (or for exceptions) the online one.
import { chatFiles } from "./python-tool.js";
import { createCodeRunCard } from "../components/code-run-card.js";
import { isWasmCached } from "../../../shared/cpp-wasm-cache.js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../../../shared/public-config.js";
import { CPP_ONLINE_NOTE } from "./code-plugins.js";

const LOCAL_MS = 120_000;
const ONLINE_MS = 60_000;
const TRAPS = { stack: "Stack overflow.", memory: "Out of memory or bad memory access." };

function runLocal(code, stdin, files, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/assets/notebook-runtime-cpp/worker.js");
    const id = "agent";
    const done = (fn, value) => { clearTimeout(timer); signal?.removeEventListener("abort", stop); worker.terminate(); fn(value); };
    const stop = () => done(reject, new Error("Stopped."));
    const timer = setTimeout(() => done(reject, new Error("The run took too long and was stopped.")), LOCAL_MS);
    signal?.addEventListener("abort", stop);
    worker.onerror = () => done(reject, new Error("The local compiler could not start."));
    worker.onmessage = ({ data }) => { if (data?.t === "done" && data.id === id) done(resolve, data.result); };
    worker.postMessage({ t: "run", id, cells: [{ src: code, stdin, live: false }], target: 0, files });
  });
}

export async function runOnline(code, stdin, signal, fetchImpl = fetch, language) {
  // A manual controller: AbortSignal.any() is missing on older phones.
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  const timer = setTimeout(abort, ONLINE_MS);
  signal?.addEventListener("abort", abort);
  if (signal?.aborted) abort();
  try {
    return await request(code, stdin, ctrl.signal, fetchImpl, language);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

async function request(code, stdin, signal, fetchImpl, language) {
  const response = await fetchImpl(`${SUPABASE_URL}/functions/v1/cpp-run`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ cells: [{ src: code, stdin }], target: 0, language }),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : `The online compiler returned HTTP ${response.status}.`);
  return data;
}

export async function runCppTool(toolCall, { history, attachments, signal, container }) {
  const code = String(toolCall.input?.code || "");
  if (!code.trim()) return "No code was given.";
  const stdin = String(toolCall.input?.stdin || "");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const files = chatFiles(history, attachments).flatMap(({ name, bytes }) => {
    try { return [{ name, content: decoder.decode(bytes) }]; } catch { return []; }
  });
  let res, online = !(await isWasmCached()), error = "";
  try {
    if (!online) {
      res = await runLocal(code, stdin, files, signal);
      online = !res.ok && /exceptions disabled/.test(res.compile || "");
    }
    if (online) res = await runOnline(code, stdin, signal);
  } catch (e) {
    error = e?.message || String(e);
  }
  const section = res?.sections?.[0] || {};
  const ok = !!res?.ok && !res.trap && !error;
  const output = [error, res?.compile, section.stdout, section.stderr, res?.trap && TRAPS[res.trap]].filter(Boolean).join("\n").trim().slice(0, 20_000);
  // Files the program wrote (local compiler only).
  const written = (res?.files || []).filter((f) => !files.some((g) => g.name === f.name && g.content === f.content)).slice(0, 6);
  const record = {
    label: "C++", icon: "⚙️", code, ok, output, images: [], note: online ? CPP_ONLINE_NOTE : "",
    files: written.map((f) => {
      const bytes = new TextEncoder().encode(f.content);
      let binary = "";
      for (const b of bytes) binary += String.fromCharCode(b);
      return { name: f.name, size: bytes.length, base64: btoa(binary) };
    }),
  };
  toolCall.resultMeta = { codeRun: record };
  container.appendChild(createCodeRunCard(record));
  return [
    ok ? "Ran successfully." : "The program failed.",
    online ? "Ran with the online compiler; chat files are not available there." : "Ran with the local compiler.",
    output ? `Output:\n${output.slice(0, 6000)}` : "No text output.",
    Number.isFinite(res?.exit) ? `Exit code: ${res.exit}` : "",
  ].filter(Boolean).join("\n");
}
