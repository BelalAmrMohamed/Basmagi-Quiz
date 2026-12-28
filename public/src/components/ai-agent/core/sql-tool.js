// The run_sql tool. The database lasts for the chat; after a reload it is rebuilt by rerunning.
import { chatFiles } from "./python-tool.js";
import { createCodeRunCard } from "../components/code-run-card.js";
import { cachedSqlWasm } from "../../../shared/sql-engine.js";

const TIMEOUT_MS = 30_000;
const databases = new WeakMap(); // chat history -> { db, loaded file names }

function run(message, signal) {
  return new Promise((resolve) => {
    const worker = new Worker("/assets/sql/worker.js");
    const done = (value) => { clearTimeout(timer); signal?.removeEventListener("abort", stop); worker.terminate(); resolve(value); };
    const stop = () => done({ ok: false, output: "Stopped." });
    const timer = setTimeout(() => done({ ok: false, output: "The query took too long and was stopped." }), TIMEOUT_MS);
    signal?.addEventListener("abort", stop);
    worker.onerror = () => done({ ok: false, output: "SQLite could not start." });
    worker.onmessage = ({ data }) => done(data);
    worker.postMessage(message);
  });
}

export async function runSqlTool(toolCall, { history, attachments, signal, container }) {
  const code = String(toolCall.input?.code || "");
  if (!code.trim()) return "No code was given.";
  const wasm = await cachedSqlWasm();
  if (!wasm) return "The SQLite engine is not downloaded. The user must download it from the plugin page.";
  const saved = databases.get(history);
  const files = chatFiles(history, attachments).filter((f) => /\.(csv|sql|db|sqlite3?)$/i.test(f.name) && !saved?.loaded.has(f.name));
  const replay = saved ? [] : history.filter((m) => m?.codeRun?.label === "SQL" && m.codeRun.ok).map((m) => m.codeRun.code);
  const res = await run({ wasm, db: saved?.db, files, replay, code }, signal);
  if (res.db) databases.set(history, { db: res.db, loaded: new Set([...(saved?.loaded || []), ...files.map((f) => f.name)]) });
  const output = String(res.output || "").slice(0, 20_000);
  const record = { label: "SQL", icon: "🗄️", code, ok: res.ok, output, images: [], files: [], note: "" };
  toolCall.resultMeta = { codeRun: record };
  container.appendChild(createCodeRunCard(record));
  return [res.ok ? "Ran successfully." : "The query failed.", output ? `Output:\n${output.slice(0, 6000)}` : "No rows returned."].join("\n");
}
