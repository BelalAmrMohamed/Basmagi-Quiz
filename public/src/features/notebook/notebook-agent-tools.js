// =============================================================================
// public/src/features/notebook/notebook-agent-tools.js
// Pure (DOM-free) part of the notebook AI agent: the context text sent every turn and the
// client-side tool dispatcher. Every change is validated with the shared content rules and
// applied through the runtime handle (getCells / setCells / describe / runCellAt).
// =============================================================================
import { extractImageRefs, pickImage } from "../../components/ai-agent/core/image-view.js";
import { checkNotebook, normalizeChallenge } from "../../shared/content-rules.js";
import { fingerprint, isUnchangedSince } from "../../components/ai-agent/core/undo.js";

export const NOTEBOOK_AGENT_TOOLS = [
  "run_subagent",
  "view_image",
  "notebook_add_cell",
  "notebook_edit_cell",
  "notebook_delete_cell",
  "notebook_set_cells",
  "notebook_search_cells",
  "notebook_run_cell",
  "notebook_run_all",
  "notebook_clear_outputs",
  "notebook_list_files",
  "notebook_read_file",
  "notebook_write_file",
  "notebook_delete_file",
  "notebook_rename_file",
  "notebook_list_samples",
  "notebook_add_from_samples",
  "create_file",
  "create_pdf",
  "edit_pdf",
  "update_plan",
  "save_memory",
  "delete_memory",
];

const SOURCE_CAP = 1500;
const CONTEXT_CAP = 14000;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…[truncated ${s.length - n} chars]` : s);
// `message` is what the user sees (Arabic); `agentMessage` is what the model reads (English). Without one, both are `message`.
const fail = (message, agentMessage = message) => Object.assign(new Error(agentMessage), { userMessage: message, agentMessage });

/** Text sent with every turn: what the notebook currently contains. */
export function buildNotebookContext({ title, runtime, language, cells }) {
  const head = `Current notebook: "${title}" · runtime: ${runtime === "cpp" ? "C++17 (online compiler)" : "MATLAB-style (browser subset)"} · language: ${language}\nCells are numbered from 1; use these numbers in tool calls. ${cells.length} cells:`;
  let used = head.length;
  const blocks = [];
  for (const c of cells) {
    const lines = [`--- Cell ${c.n} [${c.type}${c.challenge ? " · CHALLENGE" : ""}] ---`, clip(c.source, SOURCE_CAP)];
    if (c.challenge) lines.push(`Challenge: expected output (${c.challenge.matchMode}):\n${clip(c.challenge.expectedOutput, 400)}\nStatus: ${c.challenge.status}`);
    if (c.output) lines.push(`Latest output${c.failed ? " (HAS ERRORS)" : ""}:\n${clip(c.output, 600)}`);
    else if (c.type === "code") lines.push("(not run yet)");
    const block = lines.join("\n");
    if (used + block.length > CONTEXT_CAP) { blocks.push(`… ${cells.length - blocks.length} more cells omitted (context limit)`); break; }
    used += block.length; blocks.push(block);
  }
  return `${head}\n${blocks.join("\n")}`;
}

function validateCells(runtime, cells) {
  const check = checkNotebook({ title: "x", runtime, cells });
  if (check.errors.length) throw fail(check.errors.slice(0, 3).map((e) => e.message).join(" "));
}

function cellNumber(value, count) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > count) throw fail(`رقم الخلية غير صالح: ${value}. المتاح من 1 إلى ${count}.`, `Invalid cell number: ${value}. Valid range: 1 to ${count}.`);
  return n;
}

const plain = (c) => ({ type: c.type, source: c.source, ...(typeof c.stdin === "string" ? { stdin: c.stdin } : {}), ...(c.challenge ? { challenge: c.challenge } : {}) });

function normalizeInputCell(raw, runtime) {
  const type = raw?.type === "code" ? "code" : "markdown";
  const cell = { type, source: String(raw?.source ?? "") };
  if (type === "code" && typeof raw?.stdin === "string") cell.stdin = raw.stdin;
  if (raw?.challenge !== undefined && raw?.challenge !== null) {
    if (type !== "code") throw fail("التحدي مسموح لخلايا الكود فقط.", "A challenge is allowed on code cells only.");
    cell.challenge = normalizeChallenge(raw.challenge, runtime);
  }
  return cell;
}

function registerCellsUndo(ctx, handle, before, after, label) {
  if (!ctx?.registerUndo) return;
  const afterFp = fingerprint(after);
  ctx.registerUndo({
    label,
    run: () => { handle.setCells(before); },
    isStale: () => !isUnchangedSince(handle.getCells().map(plain), afterFp),
  });
}

function isTextMime(mime, path) {
  if (/^text\/|json|javascript|xml|csv|matlab|x-c/i.test(mime || "")) return true;
  return /\.(m|cpp|cc|cxx|h|hpp|c|txt|md|csv|json|xml|py|js|ts|html|css)$/i.test(path || "");
}

function cleanFilePath(raw) {
  const p = String(raw || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!p || p.includes("..") || p.includes("/")) throw fail("اسم الملف غير صالح: يجب أن يكون اسماً مباشراً بدون مسارات فرعية.", "Invalid file name: it must be a plain name without sub-paths.");
  return p;
}

function getRuntimeFilesMap(runtimeFiles) {
  const m = runtimeFiles ?? globalThis.window?.__mlweb?.files;
  return m && typeof m.entries === "function" ? m : null;
}

function describeRuntimeFile(path, file) {
  if (file && typeof file.width === "number" && typeof file.height === "number") {
    const ch = file.channels === 1 ? "grayscale" : "RGB";
    return `- ${path} (image, ${file.width}×${file.height}, ${ch}, ${file.fileSize ?? 0} bytes)`;
  }
  const size = file?.fileSize ?? file?.data?.length ?? file?.text?.length ?? 0;
  return `- ${path} (${file?.mime || "file"}, ${size} bytes)`;
}

/**
 * Tool dispatcher. `handle` is the runtime handle (getCells/setCells/describe/runCellAt/clearOutputs).
 * Pure with respect to the DOM so it can be unit-tested with a fake handle.
 */
export async function runNotebookTool(toolCall, { handle, runtime, bridge = null, assets = [], runtimeFiles = null, mlweb = null, ctx = null } = {}) {
  if (!handle) throw fail("الدفتر غير جاهز بعد.", "The notebook is not ready yet.");
  const input = toolCall?.input || {};
  const name = toolCall?.name;
  const rtApi = mlweb || globalThis.window?.__mlweb || null;
  const rtFiles = getRuntimeFilesMap(runtimeFiles ?? rtApi?.files);

  if (name === "view_image") {
    const cell = handle.getCells()[Number(input.cell) - 1];
    if (!cell) throw fail(`الخلية ${input.cell} غير موجودة.`, `Cell ${input.cell} does not exist.`);
    let candidates;
    if (input.source === "notebook_output") {
      const figures = (await handle.figureImages?.(Number(input.cell))) || [];
      candidates = figures.map((f) => ({ src: f.src, label: `Cell ${input.cell} · Figure ${f.fig}` }));
    } else {
      const wsFiles = bridge ? await bridge.list().catch(() => []) : [];
      candidates = extractImageRefs(cell.source).map((ref) => {
        const path = ref.replace(/^\.?\//, "");
        const rt = rtFiles?.get(path);
        const local = wsFiles.find((f) => f.path === path)?.blob || (rt?.data instanceof Uint8Array ? new Blob([rt.data]) : null);
        return { src: local || (assets || []).find((a) => a.path === path)?.url || ref, label: `Cell ${input.cell}` };
      });
    }
    const { text, view } = await pickImage(input, candidates);
    ctx?.setImage?.(view);
    return text;
  }

  if (name === "notebook_list_files") {
    const seen = new Set();
    const lines = [];
    if (rtFiles) {
      for (const [path, file] of rtFiles.entries()) {
        seen.add(path);
        lines.push(describeRuntimeFile(path, file));
      }
    }
    const wsFiles = bridge ? await bridge.list().catch(() => []) : [];
    for (const f of wsFiles) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      lines.push(`- ${f.path} (${f.mime || "unknown"}, ${f.size ?? f.blob?.size ?? 0} bytes)`);
    }
    for (const a of assets || []) {
      if (seen.has(a.path)) continue;
      seen.add(a.path);
      lines.push(`- ${a.path} (${a.mime || "unknown"}, ${a.size ?? 0} bytes, published asset)`);
    }
    return lines.length ? `Notebook files (${lines.length}):\n${lines.join("\n")}` : "There are no files in the notebook workspace.";
  }

  if (name === "notebook_read_file") {
    const path = cleanFilePath(input.path);
    const rt = rtFiles?.get(path);
    if (rt) {
      if (typeof rt.width === "number" && typeof rt.height === "number") {
        return `The file "${path}" is an image (${rt.width}×${rt.height}, ${rt.channels === 1 ? "grayscale" : "RGB"}, ${rt.fileSize ?? 0} bytes).`;
      }
      if (typeof rt.text === "string") return `Content of "${path}":\n${clip(rt.text, 8000)}`;
      if (rt.data instanceof Uint8Array) return `Content of "${path}":\n${clip(new TextDecoder().decode(rt.data), 8000)}`;
    }
    const wsFiles = bridge ? await bridge.list().catch(() => []) : [];
    const ws = wsFiles.find((f) => f.path === path);
    if (ws) {
      if (!isTextMime(ws.mime, path)) return `The file "${path}" is a binary file/image (${ws.mime || "binary"}, ${ws.size ?? ws.blob?.size ?? 0} bytes).`;
      const text = await ws.blob.text();
      return `Content of "${path}":\n${clip(text, 8000)}`;
    }
    const pub = (assets || []).find((a) => a.path === path);
    if (pub) {
      if (!isTextMime(pub.mime, path)) return `The file "${path}" is a published binary file/image (${pub.mime || "binary"}, ${pub.size ?? 0} bytes).`;
      const res = await fetch(pub.url);
      if (!res.ok) throw fail(`تعذر قراءة الملف "${path}".`, `Could not read the file "${path}".`);
      return `Content of "${path}":\n${clip(await res.text(), 8000)}`;
    }
    throw fail(`الملف "${path}" غير موجود في مساحة عمل الدفتر.`, `The file "${path}" does not exist in the notebook workspace.`);
  }

  if (name === "notebook_write_file") {
    const addRtFile = rtApi?.addFile;
    if (!bridge?.addFiles && !addRtFile) throw fail("مساحة عمل الملفات غير متاحة حالياً.", "The file workspace is not available right now.");
    const path = cleanFilePath(input.path);
    const content = String(input.content ?? "");
    const mime = String(input.mime || "text/plain");
    const file = new File([content], path, { type: mime });
    if (bridge?.addFiles) await bridge.addFiles([file]);
    else await addRtFile(file);
    return `Saved the file "${path}" (${file.size} bytes) in the notebook workspace.`;
  }

  if (name === "notebook_delete_file") {
    const path = cleanFilePath(input.path);
    if (!rtApi?.removeFile) throw fail("أداة حذف الملفات غير متاحة في هذه الصفحة.", "The delete-file tool is not available on this page.");
    const ok = rtApi.removeFile(path);
    if (!ok) throw fail(`الملف "${path}" غير موجود في المجلد الحالي.`, `The file "${path}" does not exist in the current folder.`);
    return `Deleted the file "${path}" from the current folder.`;
  }

  if (name === "notebook_rename_file") {
    const from = cleanFilePath(input.from);
    const to = cleanFilePath(input.to);
    if (!rtApi?.renameFile) throw fail("أداة إعادة تسمية الملفات غير مدعومة في بيئة التشغيل هذه.", "Renaming files is not supported in this runtime.");
    if (!rtFiles?.has(from)) throw fail(`الملف "${from}" غير موجود في المجلد الحالي.`, `The file "${from}" does not exist in the current folder.`);
    if (rtFiles?.has(to)) throw fail(`يوجد ملف باسم "${to}" بالفعل.`, `A file named "${to}" already exists.`);
    const ok = rtApi.renameFile(from, to);
    if (!ok) throw fail(`تعذرت إعادة تسمية "${from}" إلى "${to}".`, `Could not rename "${from}" to "${to}".`);
    return `Renamed the file "${from}" to "${to}".`;
  }

  if (name === "notebook_list_samples") {
    if (!rtApi?.listSamples) throw fail("قائمة الصور الجاهزة غير متاحة في بيئة التشغيل هذه.", "The sample image list is not available in this runtime.");
    const allSamples = await rtApi.listSamples();
    if (!allSamples.length) return "No sample images are available in this runtime.";
    const lines = allSamples.map((s) => `- ${s}${rtFiles?.has(s) ? " (already in the folder)" : " (available to add)"}`);
    return `Sample images in Samples (${allSamples.length}):\n${lines.join("\n")}`;
  }

  if (name === "notebook_add_from_samples") {
    if (!rtApi?.listSamples || !rtApi?.addSamples) throw fail("إضافة الصور الجاهزة غير متاحة في بيئة التشغيل هذه.", "Adding sample images is not available in this runtime.");
    const allSamples = await rtApi.listSamples();
    if (!allSamples.length) throw fail("لا توجد صور جاهزة متاحة في بيئة التشغيل هذه.", "No sample images are available in this runtime.");
    const requested = input.all
      ? allSamples.filter((s) => !rtFiles?.has(s))
      : (Array.isArray(input.names) ? input.names : [input.names]).filter(Boolean).map(cleanFilePath);
    if (!requested.length) return input.all ? "All sample images are already in the current folder." : "Specify at least one image name or pass all: true.";
    const invalid = requested.filter((n) => !allSamples.includes(n));
    if (invalid.length) throw fail(`صور غير موجودة في Samples: ${invalid.join(", ")}. المتاح: ${allSamples.join(", ")}`, `Images not found in Samples: ${invalid.join(", ")}. Available: ${allSamples.join(", ")}`);
    await rtApi.addSamples(requested);
    return `Added the sample images to the current folder: ${requested.join(", ")}.`;
  }

  const cells = handle.getCells().map(plain);
  switch (name) {
    case "notebook_add_cell": {
      const before = cells.map((c) => structuredClone(c));
      const cell = normalizeInputCell(input, runtime);
      const at = input.position === undefined || input.position === null ? cells.length : cellNumber(input.position, cells.length + 1) - 1;
      cells.splice(at, 0, cell);
      validateCells(runtime, cells);
      handle.setCells(cells);
      registerCellsUndo(ctx, handle, before, cells, `التراجع عن إضافة خلية ${at + 1}`);
      return `Added a ${cell.type === "code" ? "code" : "text"} cell${cell.challenge ? " (challenge)" : ""} as cell ${at + 1}.`;
    }
    case "notebook_edit_cell": {
      const before = cells.map((c) => structuredClone(c));
      const n = cellNumber(input.cell, cells.length);
      const cell = { ...cells[n - 1] };
      if (input.type === "code" || input.type === "markdown") {
        cell.type = input.type;
        if (cell.type === "markdown") { delete cell.stdin; delete cell.challenge; }
      }
      if (input.source !== undefined) cell.source = String(input.source);
      if (input.stdin !== undefined) {
        if (cell.type !== "code") throw fail("إدخال stdin مسموح لخلايا الكود فقط.", "stdin input is allowed on code cells only.");
        cell.stdin = String(input.stdin);
      }
      if (input.removeChallenge) delete cell.challenge;
      else if (input.challenge !== undefined && input.challenge !== null) {
        if (cell.type !== "code") throw fail("التحدي مسموح لخلايا الكود فقط.", "A challenge is allowed on code cells only.");
        cell.challenge = normalizeChallenge(input.challenge, runtime);
      }
      let targetIdx = n - 1;
      if (input.position !== undefined && input.position !== null) {
        targetIdx = cellNumber(input.position, cells.length) - 1;
        cells.splice(n - 1, 1);
        cells.splice(targetIdx, 0, cell);
      } else {
        cells[n - 1] = cell;
      }
      validateCells(runtime, cells);
      handle.setCells(cells);
      registerCellsUndo(ctx, handle, before, cells, `التراجع عن تعديل خلية ${n}`);
      return `Edited cell ${n}${targetIdx !== n - 1 ? ` and moved it to position ${targetIdx + 1}` : ""}.`;
    }
    case "notebook_delete_cell": {
      const before = cells.map((c) => structuredClone(c));
      const n = cellNumber(input.cell, cells.length);
      if (cells.length === 1) throw fail("لا يمكن حذف الخلية الوحيدة في الدفتر.", "The only cell in the notebook cannot be deleted.");
      cells.splice(n - 1, 1);
      handle.setCells(cells);
      registerCellsUndo(ctx, handle, before, cells, `استعادة الخلية ${n}`);
      return `Deleted cell ${n}.`;
    }
    case "notebook_set_cells": {
      const rawCells = Array.isArray(input.cells) ? input.cells : [];
      if (!rawCells.length) throw fail("يجب أن يحتوي الدفتر على خلية واحدة على الأقل.", "The notebook must contain at least one cell.");
      const before = cells.map((c) => structuredClone(c));
      const next = rawCells.map((c) => normalizeInputCell(c, runtime));
      validateCells(runtime, next);
      handle.setCells(next);
      registerCellsUndo(ctx, handle, before, next, `التراجع عن تحديث الدفتر (${before.length} خلية)`);
      return `Replaced the whole notebook (${next.length} cells).`;
    }
    case "notebook_search_cells": {
      const q = String(input.query ?? "");
      if (!q) throw fail("يرجى إدخال نص للبحث.", "Please enter text to search for.");
      const cellType = input.cellType === "code" || input.cellType === "markdown" ? input.cellType : "all";
      const flags = input.caseSensitive ? "g" : "gi";
      let re;
      try {
        re = new RegExp(input.regexp ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
      } catch (e) {
        throw fail(`تعبير بحثي غير صالح: ${e.message}`, `Invalid search expression: ${e.message}`);
      }
      const hits = [];
      cells.forEach((c, idx) => {
        if (cellType !== "all" && c.type !== cellType) return;
        const lines = String(c.source || "").split("\n");
        const matched = [];
        lines.forEach((line, li) => {
          re.lastIndex = 0;
          if (re.test(line)) matched.push(`  L${li + 1}: ${clip(line.trim(), 120)}`);
        });
        if (matched.length) hits.push(`Cell ${idx + 1} [${c.type}] (${matched.length} lines):\n${matched.slice(0, 8).join("\n")}${matched.length > 8 ? `\n  … +${matched.length - 8} more lines` : ""}`);
      });
      return hits.length ? `Search results for "${q}" (${hits.length} cells):\n${hits.join("\n")}` : `No matches for "${q}".`;
    }
    case "notebook_run_cell": {
      const n = cellNumber(input.cell, cells.length);
      const r = await handle.runCellAt(n);
      if (!r) throw fail(`الخلية ${n} ليست خلية كود.`, `Cell ${n} is not a code cell.`);
      const status = r.challenge ? `\nChallenge status: ${r.challenge.status}` : "";
      return `Ran cell ${n}${r.failed ? " (with errors)" : ""}.${status}\nOutput:\n${r.output || "(no output)"}`;
    }
    case "notebook_run_all": {
      const results = [];
      for (let i = 0; i < cells.length; i++) {
        if (cells[i].type !== "code") continue;
        const r = await handle.runCellAt(i + 1);
        if (!r) continue;
        const status = r.challenge ? ` [${r.challenge.status}]` : "";
        results.push(`Cell ${i + 1}${r.failed ? " (error)" : ""}${status}: ${clip(r.output || "(no output)", 300)}`);
      }
      return results.length ? `Ran ${results.length} code cells:\n${results.join("\n")}` : "There are no code cells in the notebook.";
    }
    case "notebook_clear_outputs": {
      if (input.cell !== undefined && input.cell !== null) {
        const n = cellNumber(input.cell, cells.length);
        if (handle.clearOutputs) handle.clearOutputs(n);
        else handle.setCells(cells);
        return `Cleared the output of cell ${n}.`;
      }
      if (handle.clearOutputs) handle.clearOutputs();
      else handle.setCells(cells);
      return "Cleared the outputs of all cells.";
    }
    default:
      throw fail(`أداة غير معروفة: ${name}`, `Unknown tool: ${name}`);
  }
}

