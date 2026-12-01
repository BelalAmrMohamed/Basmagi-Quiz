// =============================================================================
// public/src/features/notebook/notebook-agent-tools.js
// Pure (DOM-free) part of the notebook AI agent: the context text sent every turn and the
// client-side tool dispatcher. Every change is validated with the shared content rules and
// applied through the runtime handle (getCells / setCells / describe / runCellAt).
// =============================================================================
import { checkNotebook, normalizeChallenge } from "../../shared/content-rules.js";
import { fingerprint, isUnchangedSince } from "../../components/ai-agent/core/undo.js";

export const NOTEBOOK_AGENT_TOOLS = [
  "notebook_add_cell",
  "notebook_edit_cell",
  "notebook_delete_cell",
  "notebook_set_cells",
  "notebook_search_cells",
  "notebook_run_cell",
  "notebook_run_all",
  "notebook_clear_outputs",
  "notebook_export_file",
  "notebook_list_files",
  "notebook_read_file",
  "notebook_write_file",
  "notebook_delete_file",
  "notebook_rename_file",
  "notebook_list_samples",
  "notebook_add_from_samples",
];

const SOURCE_CAP = 1500;
const CONTEXT_CAP = 14000;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n…[truncated ${s.length - n} chars]` : s);
const fail = (message) => Object.assign(new Error(message), { userMessage: message });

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
  if (!Number.isInteger(n) || n < 1 || n > count) throw fail(`رقم الخلية غير صالح: ${value}. المتاح من 1 إلى ${count}.`);
  return n;
}

const plain = (c) => ({ type: c.type, source: c.source, ...(typeof c.stdin === "string" ? { stdin: c.stdin } : {}), ...(c.challenge ? { challenge: c.challenge } : {}) });

function normalizeInputCell(raw, runtime) {
  const type = raw?.type === "code" ? "code" : "markdown";
  const cell = { type, source: String(raw?.source ?? "") };
  if (type === "code" && typeof raw?.stdin === "string") cell.stdin = raw.stdin;
  if (raw?.challenge !== undefined && raw?.challenge !== null) {
    if (type !== "code") throw fail("التحدي مسموح لخلايا الكود فقط.");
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
  if (!p || p.includes("..") || p.includes("/")) throw fail("اسم الملف غير صالح: يجب أن يكون اسماً مباشراً بدون مسارات فرعية.");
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
  if (!handle) throw fail("الدفتر غير جاهز بعد.");
  const input = toolCall?.input || {};
  const name = toolCall?.name;
  const rtApi = mlweb || globalThis.window?.__mlweb || null;
  const rtFiles = getRuntimeFilesMap(runtimeFiles ?? rtApi?.files);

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
    return lines.length ? `ملفات الدفتر (${lines.length}):\n${lines.join("\n")}` : "لا توجد ملفات في مساحة عمل الدفتر.";
  }

  if (name === "notebook_read_file") {
    const path = cleanFilePath(input.path);
    const rt = rtFiles?.get(path);
    if (rt) {
      if (typeof rt.width === "number" && typeof rt.height === "number") {
        return `الملف "${path}" صورة (${rt.width}×${rt.height}, ${rt.channels === 1 ? "grayscale" : "RGB"}, ${rt.fileSize ?? 0} bytes).`;
      }
      if (typeof rt.text === "string") return `محتوى "${path}":\n${clip(rt.text, 8000)}`;
      if (rt.data instanceof Uint8Array) return `محتوى "${path}":\n${clip(new TextDecoder().decode(rt.data), 8000)}`;
    }
    const wsFiles = bridge ? await bridge.list().catch(() => []) : [];
    const ws = wsFiles.find((f) => f.path === path);
    if (ws) {
      if (!isTextMime(ws.mime, path)) return `الملف "${path}" ملف ثنائي/صورة (${ws.mime || "binary"}, ${ws.size ?? ws.blob?.size ?? 0} bytes).`;
      const text = await ws.blob.text();
      return `محتوى "${path}":\n${clip(text, 8000)}`;
    }
    const pub = (assets || []).find((a) => a.path === path);
    if (pub) {
      if (!isTextMime(pub.mime, path)) return `الملف "${path}" ملف ثنائي/صورة منشور (${pub.mime || "binary"}, ${pub.size ?? 0} bytes).`;
      const res = await fetch(pub.url);
      if (!res.ok) throw fail(`تعذر قراءة الملف "${path}".`);
      return `محتوى "${path}":\n${clip(await res.text(), 8000)}`;
    }
    throw fail(`الملف "${path}" غير موجود في مساحة عمل الدفتر.`);
  }

  if (name === "notebook_write_file") {
    const addRtFile = rtApi?.addFile;
    if (!bridge?.addFiles && !addRtFile) throw fail("مساحة عمل الملفات غير متاحة حالياً.");
    const path = cleanFilePath(input.path);
    const content = String(input.content ?? "");
    const mime = String(input.mime || "text/plain");
    const file = new File([content], path, { type: mime });
    if (bridge?.addFiles) await bridge.addFiles([file]);
    else await addRtFile(file);
    return `✅ تم حفظ الملف "${path}" (${file.size} bytes) في مساحة عمل الدفتر.`;
  }

  if (name === "notebook_delete_file") {
    const path = cleanFilePath(input.path);
    if (!rtApi?.removeFile) throw fail("أداة حذف الملفات غير متاحة في هذه الصفحة.");
    const ok = rtApi.removeFile(path);
    if (!ok) throw fail(`الملف "${path}" غير موجود في المجلد الحالي.`);
    return `✅ تم حذف الملف "${path}" من المجلد الحالي.`;
  }

  if (name === "notebook_rename_file") {
    const from = cleanFilePath(input.from);
    const to = cleanFilePath(input.to);
    if (!rtApi?.renameFile) throw fail("أداة إعادة تسمية الملفات غير مدعومة في بيئة التشغيل هذه.");
    if (!rtFiles?.has(from)) throw fail(`الملف "${from}" غير موجود في المجلد الحالي.`);
    if (rtFiles?.has(to)) throw fail(`يوجد ملف باسم "${to}" بالفعل.`);
    const ok = rtApi.renameFile(from, to);
    if (!ok) throw fail(`تعذرت إعادة تسمية "${from}" إلى "${to}".`);
    return `✅ تم تغيير اسم الملف من "${from}" إلى "${to}".`;
  }

  if (name === "notebook_list_samples") {
    if (!rtApi?.listSamples) throw fail("قائمة الصور الجاهزة غير متاحة في بيئة التشغيل هذه.");
    const allSamples = await rtApi.listSamples();
    if (!allSamples.length) return "لا توجد صور جاهزة متاحة في بيئة التشغيل هذه.";
    const lines = allSamples.map((s) => `- ${s}${rtFiles?.has(s) ? " (موجودة بالفعل في المجلد)" : " (متاحة للإضافة)"}`);
    return `الصور الجاهزة في Samples (${allSamples.length}):\n${lines.join("\n")}`;
  }

  if (name === "notebook_add_from_samples") {
    if (!rtApi?.listSamples || !rtApi?.addSamples) throw fail("إضافة الصور الجاهزة غير متاحة في بيئة التشغيل هذه.");
    const allSamples = await rtApi.listSamples();
    if (!allSamples.length) throw fail("لا توجد صور جاهزة متاحة في بيئة التشغيل هذه.");
    const requested = input.all
      ? allSamples.filter((s) => !rtFiles?.has(s))
      : (Array.isArray(input.names) ? input.names : [input.names]).filter(Boolean).map(cleanFilePath);
    if (!requested.length) return input.all ? "كل الصور الجاهزة موجودة بالفعل في المجلد الحالي." : "يرجى تحديد اسم صورة واحد على الأقل أو تمرير all: true.";
    const invalid = requested.filter((n) => !allSamples.includes(n));
    if (invalid.length) throw fail(`صور غير موجودة في Samples: ${invalid.join(", ")}. المتاح: ${allSamples.join(", ")}`);
    await rtApi.addSamples(requested);
    return `✅ أُضيفت الصور الجاهزة إلى المجلد الحالي: ${requested.join(", ")}.`;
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
      return `✅ أُضيفت خلية ${cell.type === "code" ? "كود" : "نص"}${cell.challenge ? " (تحدي)" : ""} برقم ${at + 1}.`;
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
        if (cell.type !== "code") throw fail("إدخال stdin مسموح لخلايا الكود فقط.");
        cell.stdin = String(input.stdin);
      }
      if (input.removeChallenge) delete cell.challenge;
      else if (input.challenge !== undefined && input.challenge !== null) {
        if (cell.type !== "code") throw fail("التحدي مسموح لخلايا الكود فقط.");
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
      return `✅ عُدّلت الخلية ${n}${targetIdx !== n - 1 ? ` ونُقلت إلى الموضع ${targetIdx + 1}` : ""}.`;
    }
    case "notebook_delete_cell": {
      const before = cells.map((c) => structuredClone(c));
      const n = cellNumber(input.cell, cells.length);
      if (cells.length === 1) throw fail("لا يمكن حذف الخلية الوحيدة في الدفتر.");
      cells.splice(n - 1, 1);
      handle.setCells(cells);
      registerCellsUndo(ctx, handle, before, cells, `استعادة الخلية ${n}`);
      return `✅ حُذفت الخلية ${n}.`;
    }
    case "notebook_set_cells": {
      const rawCells = Array.isArray(input.cells) ? input.cells : [];
      if (!rawCells.length) throw fail("يجب أن يحتوي الدفتر على خلية واحدة على الأقل.");
      const before = cells.map((c) => structuredClone(c));
      const next = rawCells.map((c) => normalizeInputCell(c, runtime));
      validateCells(runtime, next);
      handle.setCells(next);
      registerCellsUndo(ctx, handle, before, next, `التراجع عن تحديث الدفتر (${before.length} خلية)`);
      return `✅ تم تحديث الدفتر بالكامل (${next.length} خلية).`;
    }
    case "notebook_search_cells": {
      const q = String(input.query ?? "");
      if (!q) throw fail("يرجى إدخال نص للبحث.");
      const cellType = input.cellType === "code" || input.cellType === "markdown" ? input.cellType : "all";
      const flags = input.caseSensitive ? "g" : "gi";
      let re;
      try {
        re = new RegExp(input.regexp ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
      } catch (e) {
        throw fail(`تعبير بحثي غير صالح: ${e.message}`);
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
        if (matched.length) hits.push(`خلية ${idx + 1} [${c.type}] (${matched.length} سطر):\n${matched.slice(0, 8).join("\n")}${matched.length > 8 ? `\n  … +${matched.length - 8} أسطر أخرى` : ""}`);
      });
      return hits.length ? `نتائج البحث عن "${q}" (${hits.length} خلية):\n${hits.join("\n")}` : `لا توجد نتائج مطابقة لـ "${q}".`;
    }
    case "notebook_export_file": {
      const allowed = new Set(["ipynb", "json", "html", "script", "zip"]);
      const format = allowed.has(input.format) ? input.format : "ipynb";
      const includeOutputs = input.includeOutputs !== false;
      if (!handle.exportFile) throw fail("التصدير غير متاح في هذه الصفحة حالياً.");
      const fileName = await handle.exportFile(format, includeOutputs);
      return `✅ تم تصدير الدفتر وتنزيله بصيغة ${format.toUpperCase()}: "${fileName}".`;
    }
    case "notebook_run_cell": {
      const n = cellNumber(input.cell, cells.length);
      const r = await handle.runCellAt(n);
      if (!r) throw fail(`الخلية ${n} ليست خلية كود.`);
      const status = r.challenge ? `\nحالة التحدي: ${r.challenge.status}` : "";
      return `▶ شُغّلت الخلية ${n}${r.failed ? " (فيها أخطاء)" : ""}.${status}\nالناتج:\n${r.output || "(لا يوجد ناتج)"}`;
    }
    case "notebook_run_all": {
      const results = [];
      for (let i = 0; i < cells.length; i++) {
        if (cells[i].type !== "code") continue;
        const r = await handle.runCellAt(i + 1);
        if (!r) continue;
        const status = r.challenge ? ` [${r.challenge.status}]` : "";
        results.push(`خلية ${i + 1}${r.failed ? " (خطأ)" : ""}${status}: ${clip(r.output || "(لا يوجد ناتج)", 300)}`);
      }
      return results.length ? `▶ تم تشغيل ${results.length} خلية كود:\n${results.join("\n")}` : "لا توجد خلايا كود في الدفتر.";
    }
    case "notebook_clear_outputs": {
      if (input.cell !== undefined && input.cell !== null) {
        const n = cellNumber(input.cell, cells.length);
        if (handle.clearOutputs) handle.clearOutputs(n);
        else handle.setCells(cells);
        return `✅ تم مسح مخرجات الخلية ${n}.`;
      }
      if (handle.clearOutputs) handle.clearOutputs();
      else handle.setCells(cells);
      return "✅ تم مسح مخرجات جميع الخلايا.";
    }
    default:
      throw fail(`أداة غير معروفة: ${name}`);
  }
}

