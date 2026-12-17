// =============================================================================
// api/ai-agent/_pdfMarkdown.js
// Converts AI-authored Markdown into a downloadable PDF buffer via PDFKit.
// Supports headings, lists, blockquotes, fenced code blocks, tables, inline
// bold/italic/code, LaTeX math, light/dark themes and Arabic/RTL text.
// Line ordering lives in _pdfLayout.js, formulas in _pdfMath.js.
// =============================================================================

import fs from "node:fs";
import path from "node:path";

import { buildAtoms, wrapAtoms, lineMetrics, drawLine } from "./_pdfLayout.js";
import { texToSvg, drawMath } from "./_pdfMath.js";

const MAX_MARKDOWN_BYTES = 200 * 1024;
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

function resolveArabicFonts() {
  const regularPath = path.resolve(process.cwd(), "public/assets/fonts/Tajawal-Regular.ttf");
  const boldPath = path.resolve(process.cwd(), "public/assets/fonts/Tajawal-Bold.ttf");
  const regular = fs.existsSync(regularPath) ? regularPath : (fs.existsSync(boldPath) ? boldPath : null);
  const bold = fs.existsSync(boldPath) ? boldPath : regular;
  return { regular, bold };
}

/**
 * Removes emojis the fonts cannot draw. Math is left untouched here; it is
 * rendered by MathJax later.
 */
export function normalizePdfText(input) {
  return String(input || "")
    .replace(/[✅✔]/g, "✓")
    .replace(/[❌✖]/g, "✗")
    .replace(/⚠️?/g, "(!)")
    .replace(/[●◦]/g, "•")
    .replace(/[\u{1F000}-\u{1FAFF}\u2600-\u2712\u2714-\u2716\u2718-\u27BF\uFE0E\uFE0F]/gu, "");
}

const INLINE_RE = /(`[^`]+`)|\$\$([^$]+)\$\$|\\\(([\s\S]+?)\\\)|\$(?![\s$])((?:\\.|[^$\\])+?)(?<!\s)\$(?!\d)|\*\*((?:(?!\*\*)[\s\S])+)\*\*|\*(?!\s)([^*]+?)\*|\[([^\]]+)\]\([^)]+\)/g;

function parseInlineRuns(text, style = {}) {
  const runs = [];
  let lastIndex = 0;

  for (const match of text.matchAll(INLINE_RE)) {
    if (match.index > lastIndex) runs.push({ ...style, text: text.slice(lastIndex, match.index) });
    const [token, code, display, paren, dollar, bold, italic, link] = match;
    const math = display ?? paren ?? dollar;
    if (code) runs.push({ ...style, text: code.slice(1, -1), code: true });
    else if (math !== undefined) runs.push({ ...style, text: math.trim(), math: true });
    else if (bold !== undefined) runs.push(...parseInlineRuns(bold, { ...style, bold: true }));
    else if (italic !== undefined) runs.push(...parseInlineRuns(italic, { ...style, italic: true }));
    else runs.push({ ...style, text: link, link: true });
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) runs.push({ ...style, text: text.slice(lastIndex) });
  return runs.length ? runs : [{ ...style, text: "" }];
}

export function parseMarkdownBlocks(markdown) {
  const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing ```
      blocks.push({ type: "code", lang, text: codeLines.join("\n") });
      continue;
    }

    // Display math: $$ ... $$ or \[ ... \], on one line or several
    const mathOpen = /^(\$\$|\\\[)/.exec(trimmed);
    if (mathOpen) {
      const close = mathOpen[1] === "$$" ? "$$" : "\\]";
      let body = trimmed.slice(2);
      let end = i;
      while (!body.includes(close) && end + 1 < lines.length) {
        end += 1;
        body += `\n${lines[end].trim()}`;
      }
      const closeAt = body.indexOf(close);
      if (closeAt !== -1 && !body.slice(closeAt + 2).trim()) {
        blocks.push({ type: "math", text: body.slice(0, closeAt).trim() });
        i = end + 1;
        continue;
      }
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        runs: parseInlineRuns(headingMatch[2].trim()),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", runs: parseInlineRuns(quoteLines.join(" ")) });
      continue;
    }

    // Table row
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      const tableRows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const rowLine = lines[i].trim();
        if (!/^\|[\s:-]+\|$/.test(rowLine.replace(/\|/g, "|").replace(/[^|\s:-]/g, "x").replace(/\|x+\|/g, ""))) {
          // Skip separator rows like |---|---|
          const cells = rowLine.slice(1, -1).split("|").map((c) => c.trim());
          const isSeparator = cells.every((c) => /^:?-{2,}:?$/.test(c));
          if (!isSeparator) tableRows.push(cells);
        }
        i += 1;
      }
      if (tableRows.length) {
        blocks.push({ type: "table", rows: tableRows });
      }
      continue;
    }

    // List item (unordered or ordered)
    const listMatch = /^([-*+]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (listMatch) {
      const bullet = /^\d+\./.test(listMatch[1]) ? `${listMatch[1]} ` : "• ";
      blocks.push({
        type: "listItem",
        bullet: bullet.trim(),
        level: Math.min(3, Math.floor((line.length - line.trimStart().length) / 2)),
        runs: parseInlineRuns(listMatch[2]),
      });
      i += 1;
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (!next || next.startsWith("#") || next.startsWith("```") || next.startsWith(">") || next.startsWith("|") || next.startsWith("$$") || next.startsWith("\\[") || /^([-*+]|\d+\.)\s+/.test(next) || /^(-{3,}|\*{3,}|_{3,})$/.test(next)) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: "paragraph", runs: parseInlineRuns(paraLines.join(" ")) });
  }

  return blocks;
}

/**
 * Generates a PDF Buffer from Markdown.
 * @param {{ title?: string, markdown: string, direction?: "auto"|"rtl"|"ltr", theme?: "light"|"dark" }} opts
 * @returns {Promise<Buffer>}
 */
export async function generateMarkdownPdf({ title = "Document", markdown = "", direction = "auto", theme = "light" }) {
  const PDFDocument = (await import("pdfkit")).default;
  const arabicFonts = resolveArabicFonts();
  const dark = theme === "dark";
  const baseColor = dark ? "#f3f4f6" : "#18181b";
  const mutedColor = dark ? "#a1a1aa" : "#52525b";
  const accentColor = dark ? "#60a5fa" : "#2563eb";
  const codeBg = dark ? "#1f2937" : "#f4f4f5";
  const borderColor = dark ? "#374151" : "#e4e4e7";

  const cleanTitle = normalizePdfText(title);
  const cleanMarkdown = normalizePdfText(markdown);

  const isRtl =
    direction === "rtl" ||
    (direction !== "ltr" && (ARABIC_RE.test(cleanTitle) || ARABIC_RE.test(cleanMarkdown)));
  const defaultAlign = isRtl ? "right" : "left";
  const blocks = parseMarkdownBlocks(cleanMarkdown);

  return new Promise((resolve, reject) => {
    const chunks = [];
    const doc = new PDFDocument({
      size: "A4",
      margin: 48,
      info: {
        Title: cleanTitle || "Document",
        Author: "Basmagi AI Agent",
        Creator: "Basmagi Quiz Platform",
      },
    });

    if (arabicFonts.regular) {
      doc.registerFont("Arabic", arabicFonts.regular);
    }
    if (arabicFonts.bold) {
      doc.registerFont("Arabic-Bold", arabicFonts.bold);
    }

    const paintBackground = () => {
      if (!dark) return;
      doc.save();
      doc.rect(0, 0, doc.page.width, doc.page.height).fill("#121212");
      doc.restore();
    };
    doc.on("pageAdded", paintBackground);
    paintBackground();
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const contentWidth = doc.page.width - left - doc.page.margins.right;
    const baseDir = isRtl ? "rtl" : "ltr";

    const ensureSpace = (height) => {
      if (doc.y + height > doc.page.height - doc.page.margins.bottom) {
        doc.addPage();
        doc.y = doc.page.margins.top;
      }
    };
    const styleFor = (options) => ({ size: 11, color: baseColor, linkColor: accentColor, ...options });
    const layout = (runs, style, width, dir = baseDir, wrapOptions) =>
      wrapAtoms(doc, buildAtoms(doc, runs, style), width, dir, wrapOptions);

    /** Wraps and draws runs; `inset` is the indent on the reading-start side. */
    const paragraph = (runs, { inset = 0, align = defaultAlign, onLine, ...options } = {}) => {
      const style = styleFor(options);
      const width = contentWidth - inset;
      const x = isRtl ? left : left + inset;
      layout(runs, style, width).forEach((line, idx) => {
        const { ascent, height } = lineMetrics(line, style.size);
        ensureSpace(height);
        const y = doc.y; // drawing text moves doc.y, so keep the line's top
        onLine?.(idx, y, ascent, height);
        drawLine(doc, line, { x, width, baseline: y + ascent, align, baseDir });
        doc.y = y + height;
      });
    };

    const table = (rows) => {
      const columns = Math.max(...rows.map((row) => row.length));
      const cellWidth = contentWidth / columns;
      const pad = 5;
      rows.forEach((row, rowIndex) => {
        const style = styleFor({ size: 10, color: rowIndex === 0 ? accentColor : baseColor });
        const cells = Array.from({ length: columns }, (_, c) =>
          layout(parseInlineRuns(row[c] || "", { bold: rowIndex === 0 }), style, cellWidth - pad * 2));
        const heights = cells.map((lines) => lines.reduce((sum, l) => sum + lineMetrics(l, style.size).height, 0));
        const rowHeight = Math.max(...heights) + pad * 2;
        ensureSpace(rowHeight);
        const top = doc.y;
        cells.forEach((lines, c) => {
          const x = left + cellWidth * (isRtl ? columns - 1 - c : c);
          doc.save().rect(x, top, cellWidth, rowHeight).lineWidth(0.7).stroke(borderColor).restore();
          let y = top + pad;
          for (const line of lines) {
            const { ascent, height } = lineMetrics(line, style.size);
            drawLine(doc, line, { x: x + pad, width: cellWidth - pad * 2, baseline: y + ascent, align: defaultAlign, baseDir });
            y += height;
          }
        });
        doc.y = top + rowHeight;
      });
    };

    const displayMath = (tex) => {
      const svg = texToSvg(tex, true);
      if (!svg) {
        paragraph([{ text: tex, code: true }], { align: "center" });
        return;
      }
      const size = Math.min(12, (contentWidth * 1000) / svg.width);
      const height = ((svg.ascent + svg.descent) * size) / 1000;
      ensureSpace(height + 8);
      doc.y += 4;
      drawMath(doc, svg, left + (contentWidth - (svg.width * size) / 1000) / 2, doc.y + (svg.ascent * size) / 1000, size, baseColor);
      doc.y += height + 4;
    };

    const gap = (points) => { doc.y += points; };
    doc.y = doc.page.margins.top;

    // Document Title
    if (cleanTitle) {
      paragraph(parseInlineRuns(cleanTitle, { bold: true }), { size: 18, color: accentColor, align: "center" });
      gap(10);
    }

    for (const block of blocks) {
      if (block.type === "hr") {
        ensureSpace(12);
        doc.save().moveTo(left, doc.y + 4).lineTo(left + contentWidth, doc.y + 4)
          .strokeColor(borderColor).lineWidth(1).stroke().restore();
        gap(12);
      } else if (block.type === "heading") {
        const sizes = { 1: 16, 2: 14, 3: 12, 4: 11 };
        gap(5);
        ensureSpace(60); // keep a heading with the text that follows it
        paragraph(block.runs.map((r) => ({ ...r, bold: true })), {
          size: sizes[block.level] || 12,
          color: block.level <= 2 ? accentColor : baseColor,
        });
        gap(4);
      } else if (block.type === "math") {
        displayMath(block.text);
      } else if (block.type === "code") {
        const style = styleFor({ size: 9.5 });
        for (const text of (block.text || " ").split("\n")) {
          for (const line of layout([{ text, code: true }], style, contentWidth - 16, "ltr", { keepSpaces: true })) {
            const { ascent, height } = lineMetrics(line, style.size);
            ensureSpace(height);
            const y = doc.y;
            doc.save().rect(left, y, contentWidth, height + 0.5).fill(codeBg).restore();
            drawLine(doc, line, { x: left + 8, width: contentWidth - 16, baseline: y + ascent, align: "left", baseDir: "ltr" });
            doc.y = y + height;
          }
        }
        gap(8);
      } else if (block.type === "blockquote") {
        paragraph(block.runs, {
          size: 10.5,
          color: mutedColor,
          inset: 14,
          onLine: (_, y, ascent, height) => {
            doc.save().rect(isRtl ? left + contentWidth - 3 : left, y, 2, height).fill(accentColor).restore();
          },
        });
        gap(5);
      } else if (block.type === "table") {
        table(block.rows);
        gap(8);
      } else if (block.type === "listItem") {
        const inset = 18 + block.level * 16;
        paragraph(block.runs, {
          inset,
          onLine: (idx, y, ascent) => {
            if (idx) return;
            const style = styleFor({ bold: true });
            drawLine(doc, buildAtoms(doc, [{ text: block.bullet, bold: true }], style).map((a) => ({ ...a, resolved: "ltr" })), {
              x: isRtl ? left + contentWidth - inset + 4 : left + inset - 18,
              width: 14,
              baseline: y + ascent,
              align: isRtl ? "left" : "right",
              baseDir: "ltr",
            });
          },
        });
        gap(3);
      } else {
        paragraph(block.runs);
        gap(5);
      }
    }

    doc.end();
  });
}

export function sanitizePdfFilename(rawName) {
  const base = String(rawName || "document")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .replace(/\.{2,}/g, ".")
    .trim();
  const clean = base || "document";
  return clean.toLowerCase().endsWith(".pdf") ? clean : `${clean}.pdf`;
}

export async function handleCreatePdfRequest(req, res) {
  const { title, filename, markdown, direction, theme } = req.body || {};
  if (typeof markdown !== "string" || !markdown.trim()) {
    return res.status(400).json({ error: "محتوى Markdown مطلوب لإنشاء ملف PDF." });
  }
  if (Buffer.byteLength(markdown, "utf8") > MAX_MARKDOWN_BYTES) {
    return res.status(400).json({ error: "محتوى الملف يتجاوز الحد الأقصى المسموح به (200 كيلوبايت)." });
  }

  const safeFilename = sanitizePdfFilename(filename || title || "document");
  const safeTitle = String(title || safeFilename.replace(/\.pdf$/i, "")).trim().slice(0, 180);
  const safeDir = ["auto", "rtl", "ltr"].includes(direction) ? direction : "auto";
  const safeTheme = theme === "dark" ? "dark" : "light";

  try {
    const buffer = await generateMarkdownPdf({
      title: safeTitle,
      markdown,
      direction: safeDir,
      theme: safeTheme,
    });
    return res.status(200).json({
      filename: safeFilename,
      mimeType: "application/pdf",
      base64: buffer.toString("base64"),
      sizeBytes: buffer.length,
    });
  } catch (err) {
    console.error("[ai-agent/create-pdf] error:", err);
    return res.status(500).json({
      error: `تعذر إنشاء ملف PDF: ${err?.message || "خطأ داخلي في الخادم"}`,
    });
  }
}
