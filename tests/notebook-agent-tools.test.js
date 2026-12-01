import test from "node:test";
import assert from "node:assert/strict";
import { buildNotebookContext, runNotebookTool, NOTEBOOK_AGENT_TOOLS } from "../public/src/features/notebook/notebook-agent-tools.js";
import { NOTEBOOK_PAGE_SYSTEM_PROMPT } from "../public/src/components/ai-agent/ai-agent-default-prompts.js";
import { NOTEBOOK_PAGE_SUGGESTED_PROMPTS } from "../public/src/components/ai-agent/ai-agent-suggested-prompts.js";
import { getPageActions } from "../public/src/components/ai-agent/ai-agent-actions.js";
import * as tools from "../api/ai-agent/_tools.js";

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
  assert.match(await call("notebook_run_cell", { cell: 2 }, h), /الناتج:\n5/);
  await assert.rejects(call("notebook_run_cell", { cell: 1 }, h), /ليست خلية كود/);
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
  await assert.rejects(call("notebook_add_cell", { type: "markdown", source: "a", challenge: { expectedOutput: "1" } }, h), /الكود فقط/);
  await assert.rejects(call("notebook_edit_cell", { cell: 9, source: "z" }, h), /رقم الخلية/);
  assert.equal(JSON.stringify(h.cells), before);
  await call("notebook_add_cell", { type: "code", source: "a", challenge: { expectedOutput: "1", testStdin: "1" } }, h, "matlab");
  assert.equal(h.cells.at(-1).challenge.testStdin, undefined, "stdin is C++ only and dropped for MATLAB");
  await call("notebook_add_cell", { type: "code", source: "cin", challenge: { expectedOutput: "7", testStdin: "3 4" } }, fakeHandle([{ type: "code", source: "a" }]), "cpp");
});

test("the last remaining cell cannot be deleted", async () => {
  await assert.rejects(call("notebook_delete_cell", { cell: 1 }, fakeHandle([{ type: "code", source: "a" }])), /الوحيدة/);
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
  assert.match(runMsg, /خلية 2/);
  assert.match(runMsg, /خلية 3/);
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
  await assert.rejects(runNotebookTool({ name: "notebook_read_file", input: { path: "../secret.txt" } }, { handle: h, runtime: "matlab", bridge }), /غير صالح/);
});

test("workspace rename/delete, samples, search_cells, and export_file work", async () => {
  const h = fakeHandle([
    { type: "markdown", source: "# Zooming\nPixel replication" },
    { type: "code", source: "A = imread('pepper.png');\nimshow(A);" },
  ]);
  h.exportFile = (fmt) => `lesson.${fmt}`;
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
  assert.match(searchOut, /خلية 2 \[code\]/);
  const exportOut = await runNotebookTool({ name: "notebook_export_file", input: { format: "ipynb" } }, { handle: h, runtime: "matlab" });
  assert.match(exportOut, /lesson\.ipynb/);
});
