import test from "node:test";
import assert from "node:assert/strict";
import {
  handleCreateFileToolCall,
  handleCreatePdfToolCall,
  sanitizeGeneratedFilename,
} from "../public/src/components/ai-agent/core/file-tools.js";
import {
  createGeneratedFileCardResult,
  resultCardModelSummary,
} from "../public/src/components/ai-agent/ai-agent-result-cards.js";
import { generateMarkdownPdf, parseMarkdownBlocks } from "../api/ai-agent/_pdfMarkdown.js";

test("create_file creates cards for text, markdown, code, and html extensions", async () => {
  const samples = [
    { filename: "notes.txt", content: "Hello world", ext: "txt", mime: "text/plain" },
    { filename: "guide.md", content: "# Title\n\nBody", ext: "md", mime: "text/markdown" },
    { filename: "app.js", content: "console.log(1);", ext: "js", mime: "text/javascript" },
    { filename: "solver.py", content: "print(42)", ext: "py", mime: "text/x-python" },
    { filename: "matrix.m", content: "A = [1 2; 3 4];", ext: "m", mime: "text/x-matlab" },
    { filename: "index.html", content: "<h1>Hi</h1>", ext: "html", mime: "text/html" },
  ];

  for (const s of samples) {
    const raw = await handleCreateFileToolCall({
      name: "create_file",
      input: { filename: s.filename, content: s.content },
    });
    assert.ok(raw.startsWith("[GENERATED_FILE_CARD]"));
    const payload = JSON.parse(raw.slice("[GENERATED_FILE_CARD]".length));
    assert.equal(payload.kind, "text");
    assert.equal(payload.filename, s.filename);
    assert.equal(payload.extension, s.ext);
    assert.equal(payload.mimeType, s.mime);
    assert.equal(payload.content, s.content);
    assert.ok(payload.sizeBytes > 0);
  }
});

test("create_file rejects .pdf and binary extensions", async () => {
  await assert.rejects(
    () => handleCreateFileToolCall({ name: "create_file", input: { filename: "doc.pdf", content: "hi" } }),
    (err) => /create_pdf/.test(err.agentMessage),
  );
  await assert.rejects(
    () => handleCreateFileToolCall({ name: "create_file", input: { filename: "pic.png", content: "hi" } }),
    /Unsupported binary extension/,
  );
});

test("sanitizeGeneratedFilename strips path separators and traversal", () => {
  const safe = sanitizeGeneratedFilename("../../secret/run.py");
  assert.ok(!safe.includes("/"));
  assert.ok(!safe.includes("\\"));
  assert.ok(!safe.includes(".."));
});

test("resultCardModelSummary omits raw file content and base64", () => {
  const textCard = createGeneratedFileCardResult({
    kind: "text",
    filename: "secret.py",
    sizeBytes: 120,
    content: "SECRET_TOKEN_XYZ",
  });
  const textSummary = resultCardModelSummary(textCard);
  assert.match(textSummary, /secret\.py/);
  assert.ok(!textSummary.includes("SECRET_TOKEN_XYZ"));

  const pdfCard = createGeneratedFileCardResult({
    kind: "pdf",
    filename: "notes.pdf",
    sizeBytes: 2048,
    base64: "JVBERi0xLjQK",
  });
  const pdfSummary = resultCardModelSummary(pdfCard);
  assert.match(pdfSummary, /notes\.pdf/);
  assert.ok(!pdfSummary.includes("JVBERi0xLjQK"));
});

test("generateMarkdownPdf produces valid PDF buffers for English and Arabic Markdown", async () => {
  const enBuf = await generateMarkdownPdf({
    title: "Study Guide",
    markdown: "# Chapter 1\n\n- Item A\n- **Item B**\n\n```js\nconsole.log(1);\n```",
    direction: "ltr",
  });
  assert.ok(Buffer.isBuffer(enBuf));
  assert.equal(enBuf.subarray(0, 5).toString("ascii"), "%PDF-");

  const arBuf = await generateMarkdownPdf({
    title: "ملخص سؤال الميدتيرم colorImage",
    markdown: "# ملخص دفتر: سؤال الكود في الميدتيرم (`colorImage`)\n\nهذا نص تجريبي باللغة العربية ✅.\n\n- نقطة أولى\n\n```matlab\nimg = imread('test.png');\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |",
    direction: "rtl",
  });
  assert.ok(Buffer.isBuffer(arBuf));
  assert.equal(arBuf.subarray(0, 5).toString("ascii"), "%PDF-");
  const [math] = parseMarkdownBlocks("$$\n\\frac{1}{1+e^{-z}}\n$$");
  assert.deepEqual(math, { type: "math", text: "\\frac{1}{1+e^{-z}}" });
});

test("handleCreatePdfToolCall calls apiUrl(path) function and surfaces detailed errors", async () => {
  const prevFetch = globalThis.fetch;
  let calledUrl = null;
  let calledBody = null;
  try {
    globalThis.fetch = async (url, init) => {
      calledUrl = url;
      calledBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ filename: "summary.pdf", mimeType: "application/pdf", base64: "JVBERi0x", sizeBytes: 6 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await handleCreatePdfToolCall(
      { name: "create_pdf", input: { filename: "summary", title: "Summary", markdown: "# Hi" } },
      { apiUrl: (p) => `https://example.test${p}` },
    );
    assert.equal(calledUrl, "https://example.test/api/ai-agent/chat");
    assert.equal(calledBody.action, "createPdf");
    assert.ok(res.startsWith("[GENERATED_FILE_CARD]"));

    globalThis.fetch = async () => new Response("Gateway Timeout", { status: 504 });
    await assert.rejects(
      () => handleCreatePdfToolCall({ name: "create_pdf", input: { filename: "x.pdf", title: "X", markdown: "# X" } }, { apiUrl: (p) => p }),
      (err) => err.userMessage.includes("Gateway Timeout") && err.agentMessage.includes("504"),
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("edit_pdf rejects a file that was never generated", async () => {
  const { handleEditPdfToolCall } = await import("../public/src/components/ai-agent/core/file-tools.js");
  await assert.rejects(handleEditPdfToolCall({ input: { filename: "x.pdf", edits: [] } }, { history: [] }));
});
