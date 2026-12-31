import test from "node:test";
import assert from "node:assert/strict";
import { checkNotebook, LIMITS, normalizeNotebookContent, NOTEBOOK_RUNTIMES } from "../public/src/shared/content-rules.js";
import { validateNotebook as mcpValidate, applyDraftPatch, draftUrl, AUTHORING_GUIDE, outlineNotebook, notebookToDraftInput } from "../supabase/functions/mcp/lib.ts";
import { validateNotebook, validateNotebookContent, validateNotebookRuntime } from "../api/_validateNotebook.js";
import { notebookFromIpynb, notebookFromMScript, notebookFromFile, parseCompilerLesson, compilerLessonToNotebook } from "../public/src/shared/notebook-convert.js";
import { loadSeedNotebooks } from "../scripts/seed-notebooks.mjs";
import { notebookUrl } from "../api/_urls.js";
import { buildNotebookContext, runNotebookTool, NOTEBOOK_AGENT_TOOLS } from "../public/src/features/notebook/notebook-agent-tools.js";
import { NOTEBOOK_PAGE_SYSTEM_PROMPT } from "../public/src/components/ai-agent/ai-agent-default-prompts.js";
import { NOTEBOOK_PAGE_SUGGESTED_PROMPTS } from "../public/src/components/ai-agent/ai-agent-suggested-prompts.js";
import { getPageActions } from "../public/src/components/ai-agent/ai-agent-actions.js";
import * as tools from "../api/ai-agent/_tools.js";
import { rowToNotebook, collectNotebookInfo, notebookToIpynb, notebookToMScript, notebookToHtml, notebookToCppScript, notebookToJson, notebookAttachmentPayload, safeFileName, notebookToPyScript } from "../public/src/shared/notebook-export.js";
import { detectNotebookLang, resolveNotebookLang } from "../public/src/shared/notebook-lang.js";
import { parseNotebookInput, validateNotebookRecord, NOTEBOOK_CREATION_PROMPT, NotebookInputError } from "../public/src/features/home/notebook-input.js";
import { parseNotebookRef, prepareNotebook, parseNotebookRoute } from "../public/src/features/notebook/notebook-data.js";
import * as M from "../public/src/features/notebook/notebook-editor-model.js";
import { routeFile } from "../public/src/shared/runtime-config.js";
import { PY_PACKS, withRequired, withDependents } from "../public/src/shared/python-packs.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchNotebookViewCount, recordNotebookView } from "../public/src/features/home/info-details.js";
import { slotForLabel, orderSlots } from "../public/src/features/home/item-menu-order.js";
import { isGoogleDriveUrl, sourceIconHtml } from "../public/src/shared/source-link.js";
import { classifyDroppedFile, partitionDroppedFiles, dedupeTitle, baseNameOf, buildLocalNotebookEntry, applyCellsToLocalNotebook, undoLocalApply, diffCells } from "../public/src/features/home/local-notebook.js";
import { getFolderContentsCount, formatFolderAndQuizCount } from "../public/src/features/home/folder-counts.js";
import { formatItemCounts } from "../public/src/features/home/upload-counts.js";

// ── notebook ──
{
const cells = [
  { id: "cell-1", type: "markdown", source: "# مرحبا" },
  { id: "cell-2", type: "code", source: "x = 1" },
];
const ok = { title: "t", description: "d", source: "", runtime: "matlab", cells };

// Each fixture must be rejected by the shared rules, the MCP wrapper and the upload API.
const bad = {
  "missing runtime": { ...ok, runtime: "" },
  "unknown runtime": { ...ok, runtime: "ruby" },
  "title too long": { ...ok, title: "x".repeat(LIMITS.notebookTitle + 1) },
  "source not a link": { ...ok, source: "lecture 3" },
  "no cells": { ...ok, cells: [] },
  "unknown cell type": { ...ok, cells: [{ type: "raw", source: "x" }] },
  "non-string source": { ...ok, cells: [{ type: "code", source: 5 }] },
  "cell too long": { ...ok, cells: [{ type: "code", source: "x".repeat(LIMITS.notebookCellSource + 1) }] },
  "too many cells": { ...ok, cells: Array.from({ length: LIMITS.notebookCells + 1 }, () => ({ type: "code", source: "x" })) },
  "duplicate ids": { ...ok, cells: [{ id: "a", type: "code", source: "x" }, { id: "a", type: "code", source: "y" }] },
  "bad id chars": { ...ok, cells: [{ id: "a b", type: "code", source: "x" }] },
  "too large": { ...ok, cells: Array.from({ length: 40 }, () => ({ type: "code", source: "x".repeat(10000) })) },
};
for (const [name, input] of Object.entries(bad)) {
  test(`notebook parity (rejected everywhere): ${name}`, () => {
    assert.ok(checkNotebook(input).errors.length > 0, "shared");
    assert.equal(mcpValidate(input).ok, false, "mcp");
    assert.throws(() => validateNotebook({ ...input, content: { schemaVersion: 1, cells: input.cells } }), undefined, "upload");
  });
}

test("notebook: valid passes everywhere and ids are assigned", () => {
  const input = { ...ok, cells: [{ type: "markdown", source: "a" }, { type: "code", source: "b" }] };
  assert.equal(checkNotebook(input).errors.length, 0);
  const m = mcpValidate(input);
  assert.equal(m.ok, true);
  assert.deepEqual(m.data.cells.map((c) => c.id), ["cell-1", "cell-2"]);
  const u = validateNotebook({ ...input, content: { schemaVersion: 1, cells: input.cells } });
  assert.equal(u.content.schemaVersion, 1);
  assert.equal(u.runtime, "matlab");
});

test("upload validator rejects unknown keys, bad schemaVersion, learner outputs", () => {
  assert.throws(() => validateNotebookContent({ schemaVersion: 2, cells }), /schemaVersion/);
  assert.throws(() => validateNotebookContent({ schemaVersion: 1, cells, extra: 1 }), /غير مسموح/);
  assert.throws(() => validateNotebookContent({ schemaVersion: 1, cells: [{ type: "code", source: "x", outputs: [] }] }), /outputs/);
  assert.throws(() => validateNotebookRuntime(undefined));
  assert.equal(validateNotebookRuntime("matlab"), "matlab");
});

test("ipynb conversion: order kept, raw skipped and reported, outputs dropped and reported", () => {
  const nb = JSON.stringify({
    metadata: { language_info: { name: "julia" } },
    cells: [
      { cell_type: "markdown", source: ["# T\n", "text"] },
      { cell_type: "raw", source: "raw" },
      { cell_type: "code", source: ["a=1;\n", "b=2"], outputs: [{ output_type: "stream" }] },
    ],
  });
  const r = notebookFromIpynb(nb);
  assert.deepEqual(r.content.cells.map((c) => [c.type, c.source]), [["markdown", "# T\ntext"], ["code", "a=1;\nb=2"]]);
  assert.equal(r.warnings.length, 3);
  assert.throws(() => notebookFromIpynb("{"), /JSON/);
  assert.throws(() => notebookFromIpynb(JSON.stringify({ cells: [] })), /لا توجد خلايا/);
  assert.throws(() => notebookFromIpynb(JSON.stringify({})), /cells/);
});

test(".m becomes ONE code cell; file dispatch rejects other types", () => {
  const r = notebookFromMScript("a = 1;\r\n%% part\r\nb = 2;\r\n");
  assert.equal(r.content.cells.length, 1);
  assert.equal(r.content.cells[0].source, "a = 1;\n%% part\nb = 2;");
  assert.equal(notebookFromFile("My_script.m", "x=1").title, "My script");
  assert.throws(() => notebookFromFile("x.rb", "print(1)"), /غير مدعوم/);
  assert.throws(() => notebookFromMScript("   "), /فارغ/);
});

test("C++ seed notebooks validate and are unique/ordered", () => {
  const list = loadSeedNotebooks();
  assert.equal(list.length, 2);
  assert.ok(list.every((n) => n.runtime === "cpp"));
  assert.equal(new Set(list.map((n) => n.migrationKey)).size, 2);
  assert.equal(new Set(list.map((n) => n.slug)).size, 2);
  for (const n of list) assert.equal(checkNotebook({ ...n, content: n.content }).errors.length, 0, n.migrationKey);
});

test("compiler lesson conversion preserves cell order, code and markdown exactly", () => {
  const text = "@id lecture-9\n@title T\n@files a.png\n%% md\n# H\n\nbody\n%% code\nx = imread('a.png');\n%% code\ny = 2\n";
  const n = compilerLessonToNotebook(parseCompilerLesson(text));
  assert.deepEqual(n.content.cells.map((c) => [c.type, c.source]), [["markdown", "# H\n\nbody"], ["code", "x = imread('a.png');"], ["code", "y = 2"]]);
  assert.deepEqual(n.assets, ["a.png"]);
  assert.throws(() => compilerLessonToNotebook(parseCompilerLesson("%% code\nx")), /@id/);
});

test("MCP: draft url, guide, outline, patch ops, round-trip", () => {
  assert.equal(draftUrl("notebook", "abcdefghjk"), "https://basmagi-quiz.vercel.app/my-content?draft=abcdefghjk");
  assert.match(AUTHORING_GUIDE.notebook, /NOT MathWorks MATLAB/);
  const v = mcpValidate(ok);
  assert.match(outlineNotebook(v.data), /cells: 2/);
  const p = applyDraftPatch("notebook", v.data, { ops: [{ op: "append_cells", cells: [{ type: "code", source: "y=2" }] }, { op: "move_cell", at: 3, to: 1 }, { op: "delete_cell", at: 2 }], meta: { runtime: "matlab" } });
  assert.equal(p.error, undefined);
  assert.deepEqual(p.data.cells.map((c) => c.source), ["y=2", "x = 1"]);
  assert.match(applyDraftPatch("notebook", v.data, { ops: [{ op: "set_section", at: 1 }] }).error, /set_cell/);
  const input = notebookToDraftInput({ title: "t", runtime: "matlab", content: { cells } });
  assert.equal(mcpValidate(input).ok, true);
  assert.equal(mcpValidate({ ...input, runtime: "cpp" }).ok, true);
});

test("notebookUrl", () => {
  assert.match(notebookUrl("a b"), /\/notebook\/a%20b$/);
});
}

// ── notebook-agent-tools ──
{
function fakeHandle(cells) {
  const h = {
    cells,
    getCells: () => h.cells.map((c, i) => ({ id: `cell-${i}`, ...c })),
    setCells: (next) => { h.cells = next; },
    describe: () => h.cells.map((c, i) => ({ n: i + 1, type: c.type, source: c.source, output: i === 0 ? "ans = 5\n" : "", ran: i === 0, failed: false, ...(c.challenge ? { challenge: { expectedOutput: c.challenge.expectedOutput, matchMode: "trimmed", status: "fail" } } : {}) })),
    runCellAt: async (n) => (h.cells[n - 1]?.type === "code" ? { n, output: "5\n", failed: false, challenge: { status: "pass" } } : null),
  };
  return h;
}
const call = (name, input, handle, runtime = "matlab") => runNotebookTool({ name, input }, { handle, runtime });

test("every agent tool has a server schema and the page has prompts and slash commands", () => {
  for (const n of NOTEBOOK_AGENT_TOOLS) assert.ok(Object.values(tools).some((t) => t?.name === n), n);
  assert.ok(NOTEBOOK_PAGE_SYSTEM_PROMPT.includes("notebook_edit_cell") && NOTEBOOK_PAGE_SUGGESTED_PROMPTS.length >= 3);
  const cmds = getPageActions("notebook").map((a) => a.command);
  for (const c of ["add-cell", "edit-cell", "delete-cell", "fix-error", "add-challenge"]) assert.ok(cmds.includes(c), c);
});

test("context lists numbered cells with outputs and challenge status, and respects the cap", () => {
  const ctx = buildNotebookContext({ title: "T", runtime: "matlab", language: "ar", cells: fakeHandle([{ type: "code", source: "x=5" }, { type: "code", source: "disp(1)", challenge: { expectedOutput: "1" } }]).describe() });
  assert.match(ctx, /Cell 1 \[code\]/); assert.match(ctx, /Cell 2 \[code · CHALLENGE\]/); assert.match(ctx, /ans = 5/); assert.match(ctx, /Status: fail/);
  const big = Array.from({ length: 60 }, (_, i) => ({ n: i + 1, type: "markdown", source: "x".repeat(1400), output: "", failed: false }));
  const capped = buildNotebookContext({ title: "T", runtime: "cpp", language: "en", cells: big });
  assert.ok(capped.length < 16000 && /omitted/.test(capped));
});

test("add / edit / delete / run work through the handle", async () => {
  const h = fakeHandle([{ type: "markdown", source: "# Hi" }, { type: "code", source: "x=1" }]);
  await call("notebook_add_cell", { type: "code", source: "y=2", position: 2 }, h);
  assert.deepEqual(h.cells.map((c) => c.source), ["# Hi", "y=2", "x=1"]);
  await call("notebook_add_cell", { type: "markdown", source: "end" }, h);
  assert.equal(h.cells.at(-1).source, "end");
  await call("notebook_edit_cell", { cell: 3, source: "x=10" }, h);
  assert.equal(h.cells[2].source, "x=10");
  await call("notebook_delete_cell", { cell: 4 }, h);
  assert.equal(h.cells.length, 3);
  assert.match(await call("notebook_run_cell", { cell: 2 }, h), /Output:\n5/);
  await assert.rejects(call("notebook_run_cell", { cell: 1 }, h), /not a code cell/);
});

test("challenges: add, normalize, edit, remove; invalid input is rejected without touching the notebook", async () => {
  const h = fakeHandle([{ type: "code", source: "x" }]);
  await call("notebook_add_cell", { type: "code", source: "% TODO", challenge: { expectedOutput: "3", hint: " h ", bogus: 1 } }, h);
  assert.deepEqual(h.cells[1].challenge, { expectedOutput: "3", hint: "h" });
  await call("notebook_edit_cell", { cell: 2, challenge: { expectedOutput: "3.14", matchMode: "numeric", tolerance: 0.01 } }, h);
  assert.equal(h.cells[1].challenge.matchMode, "numeric");
  await call("notebook_edit_cell", { cell: 2, removeChallenge: true }, h);
  assert.equal(h.cells[1].challenge, undefined);
  const before = JSON.stringify(h.cells);
  await assert.rejects(call("notebook_add_cell", { type: "code", source: "a", challenge: { expectedOutput: "(", matchMode: "regex" } }, h));
  await assert.rejects(call("notebook_add_cell", { type: "markdown", source: "a", challenge: { expectedOutput: "1" } }, h), /code cells only/);
  await assert.rejects(call("notebook_edit_cell", { cell: 9, source: "z" }, h), /Invalid cell number/);
  assert.equal(JSON.stringify(h.cells), before);
  await call("notebook_add_cell", { type: "code", source: "a", challenge: { expectedOutput: "1", testStdin: "1" } }, h, "matlab");
  assert.equal(h.cells.at(-1).challenge.testStdin, undefined, "stdin is C++ only and dropped for MATLAB");
  await call("notebook_add_cell", { type: "code", source: "cin", challenge: { expectedOutput: "7", testStdin: "3 4" } }, fakeHandle([{ type: "code", source: "a" }]), "cpp");
});

test("the last remaining cell cannot be deleted", async () => {
  await assert.rejects(call("notebook_delete_cell", { cell: 1 }, fakeHandle([{ type: "code", source: "a" }])), /only cell/);
});

test("notebook_set_cells replaces all cells and registers 1-click undo", async () => {
  const h = fakeHandle([{ type: "code", source: "a = 1;" }, { type: "markdown", source: "hi" }]);
  let undoEntry = null;
  const ctx = { registerUndo: (entry) => { undoEntry = entry; } };
  await runNotebookTool(
    { name: "notebook_set_cells", input: { cells: [{ type: "markdown", source: "# New" }, { type: "code", source: "b = 2;" }] } },
    { handle: h, runtime: "matlab", ctx },
  );
  assert.equal(h.cells.length, 2);
  assert.equal(h.cells[0].type, "markdown");
  assert.equal(h.cells[1].source, "b = 2;");
  assert.ok(undoEntry && !undoEntry.isStale());
  await undoEntry.run();
  assert.equal(h.cells[0].source, "a = 1;");
  assert.equal(h.cells[1].source, "hi");
});

test("notebook_edit_cell supports moving position and changing type/stdin", async () => {
  const h = fakeHandle([{ type: "markdown", source: "A" }, { type: "code", source: "B" }]);
  await call("notebook_edit_cell", { cell: 2, position: 1, stdin: "42" }, h, "cpp");
  assert.equal(h.cells[0].source, "B");
  assert.equal(h.cells[0].stdin, "42");
  assert.equal(h.cells[1].source, "A");
  await call("notebook_edit_cell", { cell: 2, type: "code", source: "int x;" }, h, "cpp");
  assert.equal(h.cells[1].type, "code");
});

test("notebook_run_all and notebook_clear_outputs work through the handle", async () => {
  const h = fakeHandle([{ type: "markdown", source: "intro" }, { type: "code", source: "disp(1)" }, { type: "code", source: "disp(2)" }]);
  let cleared = null;
  h.clearOutputs = (n) => { cleared = n ?? "all"; };
  const runMsg = await call("notebook_run_all", {}, h);
  assert.match(runMsg, /Cell 2/);
  assert.match(runMsg, /Cell 3/);
  await call("notebook_clear_outputs", { cell: 2 }, h);
  assert.equal(cleared, 2);
  await call("notebook_clear_outputs", {}, h);
  assert.equal(cleared, "all");
});

test("workspace file tools list, read, and write files", async () => {
  const h = fakeHandle([{ type: "code", source: "a = 1;" }]);
  const stored = new Map();
  const bridge = {
    list: async () => [...stored.values()],
    addFiles: async (files) => {
      for (const f of files) stored.set(f.name, { path: f.name, mime: f.type, size: f.size, blob: f });
    },
  };
  await runNotebookTool({ name: "notebook_write_file", input: { path: "helper.m", content: "function y = f(x)\ny = x + 1;\nend" } }, { handle: h, runtime: "matlab", bridge });
  const rtFiles = new Map([
    ["test.png", { width: 256, height: 256, channels: 3, fileSize: 25300 }],
    ["testgray.png", { width: 256, height: 256, channels: 1, fileSize: 10540 }],
  ]);
  const listOut = await runNotebookTool({ name: "notebook_list_files", input: {} }, { handle: h, runtime: "matlab", bridge, runtimeFiles: rtFiles, assets: [{ path: "lena.png", mime: "image/png", size: 1234, url: "https://example.com/lena.png" }] });
  assert.match(listOut, /test\.png \(image, 256×256, RGB/);
  assert.match(listOut, /testgray\.png \(image, 256×256, grayscale/);
  assert.match(listOut, /helper\.m/);
  assert.match(listOut, /lena\.png/);
  const imgReadOut = await runNotebookTool({ name: "notebook_read_file", input: { path: "testgray.png" } }, { handle: h, runtime: "matlab", bridge, runtimeFiles: rtFiles });
  assert.match(imgReadOut, /256×256, grayscale/);
  const readOut = await runNotebookTool({ name: "notebook_read_file", input: { path: "helper.m" } }, { handle: h, runtime: "matlab", bridge, runtimeFiles: rtFiles });
  assert.match(readOut, /y = x \+ 1/);
  await assert.rejects(runNotebookTool({ name: "notebook_read_file", input: { path: "../secret.txt" } }, { handle: h, runtime: "matlab", bridge }), /Invalid file name/);
});

test("workspace rename/delete, samples, and search_cells work", async () => {
  const h = fakeHandle([
    { type: "markdown", source: "# Zooming\nPixel replication" },
    { type: "code", source: "A = imread('pepper.png');\nimshow(A);" },
  ]);
  const files = new Map([["old.png", { width: 10, height: 10, channels: 3, fileSize: 100 }]]);
  const mlweb = {
    files,
    removeFile: (name) => files.delete(name),
    renameFile: (from, to) => { const v = files.get(from); if (!v) return false; files.delete(from); files.set(to, v); return true; },
    listSamples: async () => ["old.png", "pepper.png", "cameraman.png"],
    addSamples: async (names) => { for (const n of names) files.set(n, { width: 64, height: 64, channels: 3, fileSize: 400 }); },
  };
  await runNotebookTool({ name: "notebook_rename_file", input: { from: "old.png", to: "new.png" } }, { handle: h, runtime: "matlab", mlweb });
  assert.ok(files.has("new.png") && !files.has("old.png"));
  await runNotebookTool({ name: "notebook_delete_file", input: { path: "new.png" } }, { handle: h, runtime: "matlab", mlweb });
  assert.ok(!files.has("new.png"));

  const samplesOut = await runNotebookTool({ name: "notebook_list_samples", input: {} }, { handle: h, runtime: "matlab", mlweb });
  assert.match(samplesOut, /pepper\.png/);
  await runNotebookTool({ name: "notebook_add_from_samples", input: { names: ["pepper.png"] } }, { handle: h, runtime: "matlab", mlweb });
  assert.ok(files.has("pepper.png"));

  const searchOut = await runNotebookTool({ name: "notebook_search_cells", input: { query: "imread" } }, { handle: h, runtime: "matlab" });
  assert.match(searchOut, /Cell 2 \[code\]/);
});
}

// ── notebook-export ──
{
const cells = [
  { type: "markdown", source: "# Intro\n\nSome *text* with $x^2$." },
  { type: "code", source: "x = 1:3;\ny = x.^2\n" },
  { type: "code", source: "disp('hi')" },
];
const local = { id: "user_notebook_1", meta: { type: "notebook", title: "My NB", description: "d", source: "https://e.com", createdAt: "1/1/2026", updatedAt: "2026-01-01T00:00:00Z" }, notebook: { runtime: "matlab", content: { schemaVersion: 1, language: "en", cells } } };
const platform = { id: "uuid-1", slug: "my-nb", title: "My NB", description: "d", source: "", runtime: "matlab", content: { schemaVersion: 1, cells }, created_at: "2026-01-01" };

test("rowToNotebook handles local and platform rows", () => {
  const a = rowToNotebook(local), b = rowToNotebook(platform);
  assert.equal(a.local, true); assert.equal(b.local, false);
  assert.equal(a.cells.length, 3); assert.equal(b.slug, "my-nb");
  assert.equal(a.language, "en"); assert.equal(b.language, "en");
});

test("info counts", () => {
  const i = collectNotebookInfo(local);
  assert.equal(i.cellCount, 3); assert.equal(i.codeCount, 2); assert.equal(i.markdownCount, 1);
});

test(".ipynb export round-trips through the importer", () => {
  const ipynb = notebookToIpynb(local);
  assert.equal(ipynb.nbformat, 4);
  const back = notebookFromIpynb(JSON.stringify(ipynb));
  assert.deepEqual(back.content.cells.map((c) => [c.type, c.source]), cells.map((c) => [c.type, c.source]));
});

test(".ipynb export writes plot outputs as image/svg+xml display data", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg">\n<rect/></svg>';
  const flat = { ...rowToNotebook(local), cells: [{ id: "c1", type: "code", source: "plot(1)", outputs: [{ k: "plot", fig: 1, svg }, { k: "text", s: "x" }, { k: "plot", fig: 2 }] }] };
  const out = notebookToIpynb(flat);
  assert.deepEqual(out.cells[0].outputs, [{ output_type: "display_data", metadata: {}, data: { "image/svg+xml": ['<svg xmlns="http://www.w3.org/2000/svg">\n', "<rect/></svg>"], "text/plain": ["<figure>"] } }]);
  assert.deepEqual(notebookToIpynb(local).cells[1].outputs, [], "saved notebooks have no outputs");
});

test(".m export uses %% sections and keeps code verbatim", () => {
  const m = notebookToMScript(local);
  assert.match(m, /^% My NB/);
  assert.match(m, /%% Intro/);
  assert.match(m, /%%\nx = 1:3;\ny = x\.\^2/);
  assert.match(m, /%%\ndisp\('hi'\)/);
});

test("HTML export escapes, sets direction and uses the injected renderer", () => {
  const html = notebookToHtml({ ...local, notebook: { ...local.notebook, content: { ...local.notebook.content, language: "ar", cells: [{ type: "code", source: "a < b && c" }] } } }, { renderMarkdown: (s) => `<p>${s}</p>` });
  assert.match(html, /dir="rtl"/); assert.match(html, /a &lt; b &amp;&amp; c/);
  assert.match(notebookToHtml(local, { renderMarkdown: (s) => `<b>${s.length}</b>` }), /<b>\d+<\/b>/);
});

test("attachment payload carries every cell", () => {
  const p = notebookAttachmentPayload(platform);
  assert.equal(p.content.cells.length, 3); assert.equal(p.content.type, "notebook");
});

test("language: explicit wins, otherwise detected", () => {
  assert.equal(resolveNotebookLang("ar", { title: "english" }), "ar");
  assert.equal(detectNotebookLang({ title: "مرحبا بك في الدفتر", cells: [{ type: "markdown", source: "شرح" }] }), "ar");
  assert.equal(detectNotebookLang({ title: "Hello", cells: [{ type: "code", source: "تعليق" }] }), "en");
});

test("content.language is kept by normalization and validated", () => {
  assert.equal(normalizeNotebookContent([{ type: "code", source: "x" }], "ar").language, "ar");
  assert.equal(normalizeNotebookContent([{ type: "code", source: "x" }], "fr").language, undefined);
  const bad = checkNotebook({ title: "t", runtime: "matlab", language: "fr", content: { schemaVersion: 1, cells: [{ id: "a", type: "code", source: "x" }] } });
  assert.ok(bad.errors.some((e) => e.code === "NOTEBOOK_LANGUAGE_INVALID"));
});

test("safeFileName", () => {
  assert.equal(safeFileName('a/b:c*"d'), "a b c d");
  assert.equal(safeFileName("   "), "notebook");
  assert.equal(safeFileName("دفتر المصفوفات"), "دفتر المصفوفات");
});

test("C++ notebooks export as .cpp with //%% cells and import back as the same cells", () => {
  const nb = { title: "Pointers", description: "d", source: "https://x.y", runtime: "cpp", language: "en", cells: [
    { type: "markdown", source: "# Intro\ntext" }, { type: "code", source: "#include <iostream>\nint main() { return 0; }" }, { type: "code", source: "int x = 1;" } ], assets: [] };
  const cpp = notebookToCppScript(nb);
  assert.match(cpp, /^\/\/ Pointers/); assert.equal((cpp.match(/^\/\/%%$/gm) || []).length, 3);
  const back = notebookFromFile("Pointers.cpp", cpp);
  assert.equal(back.runtime, "cpp");
  assert.deepEqual(back.content.cells.map((c) => [c.type, c.source]), [["markdown", "# Intro\ntext"], ["code", "#include <iostream>\nint main() { return 0; }"], ["code", "int x = 1;"]]);
  assert.equal(notebookFromFile("plain.cpp", "int main() {}\n").content.cells.length, 1);
});

test("JSON export keeps title, description, source, language, runtime and every cell field", () => {
  const j = notebookToJson({ title: "T", description: "D", source: "https://s", runtime: "cpp", language: "ar", createdAt: null, updatedAt: null, assets: [], cells: [
    { id: "a", type: "code", source: "x", stdin: "5", challenge: { expectedOutput: "5" } }, { id: "b", type: "markdown", source: "m" } ] });
  assert.equal(j.format, "basmagi-notebook");
  assert.deepEqual([j.title, j.description, j.source, j.runtime, j.language], ["T", "D", "https://s", "cpp", "ar"]);
  assert.deepEqual(j.cells[0], { type: "code", source: "x", stdin: "5", challenge: { expectedOutput: "5" } });
  assert.equal(notebookToIpynb({ title: "T", description: "D", source: "s", runtime: "cpp", language: "en", cells: [], assets: [] }).metadata.basmagi.runtime, "cpp");
});
}

// ── notebook-input ──
{
const good = { title: "T", description: "d", source: "", runtime: "matlab", cells: [{ type: "markdown", source: "# hi" }, { type: "code", source: "x=1" }] };

test("prompt documents the JSON shape", () => {
  assert.match(NOTEBOOK_CREATION_PROMPT, /"runtime": "matlab"/);
  assert.match(NOTEBOOK_CREATION_PROMPT, /"cells"/);
});

test("pasted notebook JSON (also inside a code fence) parses and validates", () => {
  for (const text of [JSON.stringify(good), "```json\n" + JSON.stringify(good) + "\n```"]) {
    const rec = parseNotebookInput({ text });
    assert.equal(rec.title, "T");
    assert.equal(rec.content.cells.length, 2);
    assert.equal(rec.content.cells[0].id, "cell-1");
    assert.deepEqual(validateNotebookRecord(rec).errors, []);
  }
});

test("raw .ipynb JSON pasted as text is converted", () => {
  const ipynb = { nbformat: 4, cells: [{ cell_type: "markdown", source: ["# a"] }, { cell_type: "code", source: ["y = 2"], outputs: [] }], metadata: {} };
  const rec = parseNotebookInput({ text: JSON.stringify(ipynb) });
  assert.equal(rec.content.cells.length, 2);
  assert.equal(rec.content.cells[1].type, "code");
});

test(".m and .ipynb files convert; unsupported extension throws", () => {
  const m = parseNotebookInput({ fileName: "demo.m", text: "%% Title\nx = 1;\n" });
  assert.equal(m.runtime, "matlab");
  assert.ok(m.content.cells.length >= 1);
  assert.throws(() => parseNotebookInput({ fileName: "a.rb", text: "print(1)" }));
});

test("validation rejects bad runtime, bad cell type and empty title; empty/invalid input throws", () => {
  assert.ok(validateNotebookRecord(parseNotebookInput({ text: JSON.stringify({ ...good, runtime: "ruby" }) })).errors.length);
  assert.ok(validateNotebookRecord(parseNotebookInput({ text: JSON.stringify({ ...good, cells: [{ type: "raw", source: "x" }] }) })).errors.length);
  assert.ok(validateNotebookRecord(parseNotebookInput({ text: JSON.stringify({ ...good, title: "" }) })).errors.length);
  assert.throws(() => parseNotebookInput({ text: "  " }));
  assert.throws(() => parseNotebookInput({ text: "{nope" }), NotebookInputError);
});

test("raw line breaks inside strings (the common AI mistake) are repaired and reported", () => {
  const bad = '{"title":"T","runtime":"matlab","cells":[{"type":"code","source":"a = 1;\nb = 2;"},{"type":"markdown","source":"```matlab\nx\n```"}]}'.replace(/\\n/g, "\n");
  assert.throws(() => JSON.parse(bad));
  const rec = parseNotebookInput({ text: bad });
  assert.equal(rec.content.cells[0].source, "a = 1;\nb = 2;");
  assert.ok(rec.content.cells[1].source.startsWith("```matlab"));
  assert.ok(rec.warnings.some((w) => /فاصل سطر/.test(w)));
});

test("invalid escapes and trailing commas are repaired", () => {
  const rec = parseNotebookInput({ text: '{"title":"T","runtime":"matlab","cells":[{"type":"markdown","source":"$\\x$ \\q",},]}'.replace('\\\\x', '\\x') });
  assert.equal(rec.content.cells.length, 1);
});

test("unrecoverable JSON reports line, column and a snippet", () => {
  try {
    parseNotebookInput({ text: '{\n "title": "x",\n "cells": [ {"type": "code" "source": "a"} ]\n}' });
    assert.fail("should throw");
  } catch (e) {
    assert.ok(e instanceof NotebookInputError);
    assert.equal(e.loc.line, 3);
    assert.ok(e.loc.snippet.includes('"source"'));
    assert.ok(e.details.length >= 2);
  }
});

test("missing cells and non-object roots give specific messages", () => {
  assert.throws(() => parseNotebookInput({ text: '{"title":"x"}' }), (e) => e instanceof NotebookInputError && /cells/.test(e.headline));
  assert.throws(() => parseNotebookInput({ text: "[1]" }), (e) => e instanceof NotebookInputError);
  assert.throws(() => parseNotebookInput({ text: "" }), (e) => e instanceof NotebookInputError);
});

test("fenced answers unwrap, but a ```matlab fence inside a cell is preserved", () => {
  const rec = parseNotebookInput({ text: "Here you go:\n```json\n" + JSON.stringify({ ...good, cells: [{ type: "markdown", source: "```matlab\nx=1\n```" }] }) + "\n```" });
  assert.ok(rec.content.cells[0].source.includes("```matlab"));
});
}

// ── notebook-page ──
{
test("parseNotebookRef", () => {
  assert.equal(parseNotebookRef("/notebook/matlab-section-1"), "matlab-section-1");
  assert.equal(parseNotebookRef("/notebook", "?id=abc"), "abc");
  assert.equal(parseNotebookRef("/notebook", "?id=user_notebook_123&type=user"), "user_notebook_123");
  assert.equal(parseNotebookRef("/notebook/"), null);
});
test("prepareNotebook: missing/malformed/unsupported are explicit", () => {
  assert.equal(prepareNotebook(null).kind, "unavailable");
  assert.equal(prepareNotebook({ runtime: "ruby", content: {} }).kind, "unsupported");
  assert.equal(prepareNotebook({ runtime: "matlab", content: { schemaVersion: 9, cells: [] } }).kind, "malformed");
  const ok = prepareNotebook({ id: "i", title: "t", runtime: "matlab", content: { schemaVersion: 1, cells: [{ type: "code", source: "x=1" }] } });
  assert.equal(ok.ok, true);
  assert.equal(ok.notebook.cells[0].id, "cell-1");
});
test("editor model: reorder, validate, never default runtime", () => {
  let s = M.notebookFromPayload({ title: "t", cells: [{ type: "code", source: "a" }, { type: "code", source: "b" }] });
  assert.ok(M.validateState(s).errors.some((e) => /runtime/.test(e)));
  s = { ...s, runtime: "matlab" };
  s = M.moveCell(s, 1, -1);
  assert.deepEqual(s.cells.map((c) => c.source), ["b", "a"]);
  assert.equal(M.validateState(s).errors.length, 0);
  assert.equal(M.buildPayload(s).content.cells[0].id, "cell-1");
});
}

// ── notebook-route ──
{
test("notebook routes: view / new / edit", () => {
  assert.deepEqual(parseNotebookRoute("/notebook/new"), { mode: "new", ref: null });
  assert.deepEqual(parseNotebookRoute("/notebook/new/"), { mode: "new", ref: null });
  assert.deepEqual(parseNotebookRoute("/notebook/edit/user_notebook_1"), { mode: "edit", ref: "user_notebook_1" });
  assert.deepEqual(parseNotebookRoute("/notebook/edit/"), { mode: "view", ref: "edit" });
  assert.deepEqual(parseNotebookRoute("/notebook/my-slug"), { mode: "view", ref: "my-slug" });
  assert.deepEqual(parseNotebookRoute("/notebook", "?id=abc"), { mode: "view", ref: "abc" });
  assert.deepEqual(parseNotebookRoute("/notebook", "?mode=new"), { mode: "new", ref: null });
  assert.deepEqual(parseNotebookRoute("/notebook", "?mode=edit&id=xyz"), { mode: "edit", ref: "xyz" });
});
}

// ── notebook-runtime-cpp ──
{
test('C++ runtime validates stdin and preserves it in notebook transformations',()=>{assert.deepEqual(NOTEBOOK_RUNTIMES,['matlab','cpp','python','rust']);const cells=[{id:'cell-1',type:'code',source:'int x;',stdin:'23'}];assert.equal(normalizeNotebookContent(cells,'en','cpp').cells[0].stdin,'23');assert.ok(checkNotebook({title:'C++',runtime:'cpp',content:{schemaVersion:1,cells}}).errors.length===0);assert.ok(checkNotebook({title:'C++',runtime:'cpp',content:{schemaVersion:1,cells:[{...cells[0],stdin:'x'.repeat(4001)}]}}).errors.some(e=>e.code==='CELL_STDIN_INVALID'));assert.ok(checkNotebook({title:'M',runtime:'matlab',content:{schemaVersion:1,cells}}).errors.some(e=>e.code==='CELL_STDIN_INVALID'));assert.equal(routeFile('cpp','a.cpp'),'code');assert.equal(notebookFromFile('a.hpp','int f(){return 1;}').runtime,'cpp');const ipynb={cells:[{cell_type:'code',source:['int x;'],metadata:{stdin:'4'}}],metadata:{kernelspec:{name:'xcpp17',language:'C++'}}};assert.equal(notebookFromIpynb(JSON.stringify(ipynb)).runtime,'cpp');assert.equal(notebookFromIpynb(JSON.stringify(ipynb)).content.cells[0].stdin,'4');const out=notebookToIpynb({title:'C++',runtime:'cpp',cells:[{type:'code',source:'int x;',stdin:'5'}]});assert.equal(out.metadata.kernelspec.name,'xcpp17');assert.equal(out.cells[0].metadata.stdin,'5');assert.equal(rowToNotebook({id:'x',title:'x',runtime:'cpp',content:{cells:[{type:'code',source:'x',stdin:'9'}]}}).cells[0].stdin,'9');});
}

// ── notebook-runtime-python ──
{
test('a Python notebook round-trips through .py', () => {
  const cells = [{ type: 'markdown', source: 'Intro' }, { type: 'code', source: 'x = 1\nprint(x)' }];
  const text = notebookToPyScript({ title: 'T', description: '', source: '', runtime: 'python', cells });
  const back = notebookFromFile('t.py', text);
  assert.equal(back.runtime, 'python');
  assert.deepEqual(back.content.cells.map((c) => [c.type, c.source]), cells.map((c) => [c.type, c.source]));
});

test('pack requirements and dependents', () => {
  assert.deepEqual(withRequired('ml'), ['basic', 'science', 'ml']);
  assert.deepEqual(withDependents('science'), ['science', 'ml']);
  assert.equal(withDependents('basic').length, Object.keys(PY_PACKS).length);
});
}

// ── notebook-view-count ──
{
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("fetchNotebookViewCount returns null for non-UUID ids", async () => {
  assert.equal(await fetchNotebookViewCount(""), null);
  assert.equal(await fetchNotebookViewCount("local-nb-1"), null);
  assert.equal(await fetchNotebookViewCount(null), null);
});

test("recordNotebookView is a safe no-op for non-UUID ids", () => {
  assert.doesNotThrow(() => recordNotebookView(""));
  assert.doesNotThrow(() => recordNotebookView("local-nb-1"));
  assert.doesNotThrow(() => recordNotebookView(null));
});
}

// ── notebook-ui-parity ──
{
test("menu slots: one fixed order for every item type", () => {
  const notebook = ["إدارة", "اسأل الباشـمبصمج", "معلومات الدفتر", "مشاركة الرابط", "نسخ الرابط"];
  const quiz = ["معلومات الامتحان", "إدارة", "اسأل الباشـمبصمج", "نسخ إلى محتواي", "مشاركة الرابط", "نسخ كود التضمين", "نسخ الرابط"];
  const finalOf = (labels) => orderSlots(labels).order.map((i) => labels[i]);
  assert.deepEqual(finalOf(notebook), ["معلومات الدفتر", "اسأل الباشـمبصمج", "نسخ الرابط", "مشاركة الرابط", "إدارة"]);
  assert.deepEqual(finalOf(quiz), ["نسخ إلى محتواي", "معلومات الامتحان", "اسأل الباشـمبصمج", "نسخ الرابط", "مشاركة الرابط", "نسخ كود التضمين", "إدارة"]);
});

test("menu slots: divider sits before the management zone, none when it would lead", () => {
  const labels = ["نسخ الرابط", "إدارة"];
  assert.equal(orderSlots(labels).dividerBefore, 1);
  assert.equal(orderSlots(["إدارة", "حذف"]).dividerBefore, -1);
  assert.equal(slotForLabel("تحميل"), "primary");
  assert.equal(slotForLabel("شيء غريب"), "other");
});

test("my-content menu: info/ask first, select/edit/move/delete last", () => {
  const labels = ["حذف", "نقل إلى", "تعديل", "تحديد", "اسأل الباشـمبصمج", "معلومات الدفتر"];
  const out = orderSlots(labels).order.map((i) => labels[i]);
  assert.deepEqual(out, ["معلومات الدفتر", "اسأل الباشـمبصمج", "تحديد", "تعديل", "نقل إلى", "حذف"]);
});

test("Google Drive source detection", () => {
  assert.equal(isGoogleDriveUrl("https://drive.google.com/drive/folders/abc"), true);
  assert.equal(isGoogleDriveUrl("https://docs.google.com/document/d/1"), true);
  assert.equal(isGoogleDriveUrl("https://evil.com/drive.google.com"), false);
  assert.equal(isGoogleDriveUrl("javascript:alert(1)"), false);
  assert.equal(isGoogleDriveUrl("not a url"), false);
  assert.match(sourceIconHtml("https://drive.google.com/x"), /data:image\/svg\+xml/);
  assert.match(sourceIconHtml("https://drive.google.com/x"), /alt="Google Drive"/);
  assert.match(sourceIconHtml("https://www.youtube.com/watch?v=abc"), /alt="YouTube"/);
  assert.equal(sourceIconHtml("https://example.com"), "");
});

test("drop router classifies and partitions by extension", () => {
  assert.equal(classifyDroppedFile("a.IPYNB"), "notebook");
  assert.equal(classifyDroppedFile("a.m"), "notebook");
  assert.equal(classifyDroppedFile("a.zip"), "notebook-zip");
  assert.equal(classifyDroppedFile("q.json"), "quiz");
  assert.equal(classifyDroppedFile("x.png"), "unsupported");
  const files = ["1.ipynb", "2.ipynb", "3.m", "4.zip", "q.json", "x.txt"].map((name) => ({ name }));
  const p = partitionDroppedFiles(files);
  assert.equal(p.notebookFiles.length, 4);
  assert.equal(p.quizFiles.length, 1);
  assert.equal(p.unsupported.length, 1);
  assert.equal(baseNameOf("Lecture 1.ipynb"), "Lecture 1");
});

test("dedupeTitle adds (2), (3)…", () => {
  const taken = new Set(["A", "A (2)"]);
  assert.equal(dedupeTitle("A", (t) => taken.has(t)), "A (3)");
  assert.equal(dedupeTitle("B", () => false), "B (2)");
});

test("buildLocalNotebookEntry shape", () => {
  const e = buildLocalNotebookEntry({ rec: { description: " d ", source: "", runtime: "matlab", content: { cells: [{}, {}] } }, title: "T", parentId: "f1", id: "user_notebook_x" });
  assert.equal(e.meta.type, "notebook");
  assert.equal(e.meta.parentId, "f1");
  assert.equal(e.meta.description, "d");
  assert.equal(e.stats.cellCount, 2);
  assert.equal(e.notebook.runtime, "matlab");
});

test("folder counts include notebooks (no more «فارغ» for notebook-only folders)", () => {
  const rows = [
    { id: "f", meta: { type: "folder", parentId: null } },
    { id: "n1", meta: { type: "notebook", parentId: "f" } },
    { id: "n2", meta: { type: "notebook", parentId: "f" } },
    { id: "s", meta: { type: "folder", parentId: "f" } },
    { id: "l", meta: { type: "lesson", parentId: "s" } },
    { id: "q", meta: { parentId: "s" } },
  ];
  const c = getFolderContentsCount(rows, "f");
  assert.deepEqual(c, { subfolderCount: 1, quizCount: 1, lessonCount: 1, notebookCount: 2, videoCount: 0, playlistCount: 0 });
  assert.equal(formatFolderAndQuizCount(0, 0, 0, 2), "دفتران");
  assert.equal(formatFolderAndQuizCount(0, 0, 0, 0), "فارغ");
  assert.equal(formatFolderAndQuizCount(1, 3, 0, 1), "مجلد واحد · 3 امتحانات · دفتر واحد");
});

test("upload summary names notebooks", () => {
  assert.equal(formatItemCounts({ notebooks: 3 }), "3 دفتر");
  assert.equal(formatItemCounts({ quizzes: 2, lessons: 1, notebooks: 1 }), "2 امتحان و1 درس و1 دفتر");
  assert.equal(formatItemCounts({}), "0 عنصر");
});
}

// ── local-notebook-apply ──
{
const rec = { runtime: "matlab", language: "en", content: { cells: [{ type: "code", source: "x = 1" }] } };
const open = (e) => prepareNotebook({ id: e.id, title: e.meta.title, runtime: e.notebook.runtime, content: e.notebook.content });

test("an entry built from raw agent cells opens", () => {
  assert.equal(open(buildLocalNotebookEntry({ rec, title: "T" })).ok, true);
});

test("apply edits saves cells and keeps language and assets", () => {
  const entry = buildLocalNotebookEntry({ rec, title: "T" });
  entry.notebook.content.assets = [{ path: "a.png", mime: "image/png", size: 1, sha256: "a".repeat(64), url: "https://x.supabase.co/storage/v1/object/public/notebook-assets/a.png" }];
  const item = applyCellsToLocalNotebook([entry], entry.id, [{ type: "code", source: "x = 2" }]);
  assert.equal(item.notebook.content.cells[0].source, "x = 2");
  assert.equal(item.notebook.content.language, "en");
  assert.equal(item.notebook.content.assets.length, 1);
  assert.throws(() => applyCellsToLocalNotebook([], entry.id, []), /not-found/);
});

test("the last apply can be undone once", () => {
  const entry = buildLocalNotebookEntry({ rec, title: "T" });
  applyCellsToLocalNotebook([entry], entry.id, [{ type: "code", source: "x = 2" }]);
  assert.equal(undoLocalApply([entry], entry.id).notebook.content.cells[0].source, "x = 1");
  assert.throws(() => undoLocalApply([entry], entry.id), /not-found/);
});

test("diffCells counts edited and removed cells", () => {
  const c = (source) => ({ type: "code", source });
  assert.deepEqual(diffCells([c("a"), c("b"), c("c")], [c("a"), c("x")]), { changed: [2], removed: 1 });
});
}
