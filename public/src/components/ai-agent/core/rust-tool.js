// The run_rust tool: online compiler only (the cpp-run Edge Function, Wandbox).
import { runOnline } from "./cpp-tool.js";
import { createCodeRunCard } from "../components/code-run-card.js";
import { RUST_ONLINE_NOTE } from "./code-plugins.js";

export async function runRustTool(toolCall, { signal, container }) {
  const code = String(toolCall.input?.code || "");
  if (!code.trim()) return "No code was given.";
  let res, error = "";
  try {
    res = await runOnline(code, String(toolCall.input?.stdin || ""), signal, fetch, "rust");
  } catch (e) {
    error = e?.message || String(e);
  }
  const section = res?.sections?.[0] || {};
  const ok = !!res?.ok && !res.exit && !error;
  const output = [error, res?.compile, section.stdout, section.stderr].filter(Boolean).join("\n").trim().slice(0, 20_000);
  const record = { label: "Rust", icon: "🦀", code, ok, output, images: [], files: [], note: RUST_ONLINE_NOTE };
  toolCall.resultMeta = { codeRun: record };
  container.appendChild(createCodeRunCard(record));
  return [ok ? "Ran successfully." : "The program failed.", output ? `Output:\n${output.slice(0, 6000)}` : "No text output."].join("\n");
}
