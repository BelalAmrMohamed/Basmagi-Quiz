// =============================================================================
// api/ai-agent/_pdfMarkdown.js
// Converts AI-authored Markdown into a downloadable PDF buffer via PDFKit.
// Supports headings, lists, blockquotes, fenced code blocks, tables, inline
// bold/italic/code, light/dark themes, and Arabic/RTL text using the bundled
// Tajawal-Bold.ttf font with presentation-form glyph shaping.
// =============================================================================

import fs from "node:fs";
import path from "node:path";

const MAX_MARKDOWN_BYTES = 200 * 1024;
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const ARABIC_CHAR_RE = /[\u0621-\u064A\u0671-\u06D3]/;
const TASHKEEL_RE = /[\u064B-\u065F\u0670]/;

// [isolated, final, initial, medial] — null when the form does not exist.
const ARABIC_FORMS = {
  0x0621: [0xfe80, null, null, null], // ء
  0x0622: [0xfe81, 0xfe82, null, null], // آ
  0x0623: [0xfe83, 0xfe84, null, null], // أ
  0x0624: [0xfe85, 0xfe86, null, null], // ؤ
  0x0625: [0xfe87, 0xfe88, null, null], // إ
  0x0626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c], // ئ
  0x0627: [0xfe8d, 0xfe8e, null, null], // ا
  0x0628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92], // ب
  0x0629: [0xfe93, 0xfe94, null, null], // ة
  0x062a: [0xfe95, 0xfe96, 0xfe97, 0xfe98], // ت
  0x062b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c], // ث
  0x062c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], // ج
  0x062d: [0xfea1, 0xfea2, 0xfea3, 0xfea4], // ح
  0x062e: [0xfea5, 0xfea6, 0xfea7, 0xfea8], // خ
  0x062f: [0xfea9, 0xfeaa, null, null], // د
  0x0630: [0xfeab, 0xfeac, null, null], // ذ
  0x0631: [0xfead, 0xfeae, null, null], // ر
  0x0632: [0xfeaf, 0xfeb0, null, null], // ز
  0x0633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], // س
  0x0634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], // ش
  0x0635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc], // ص
  0x0636: [0xfebd, 0xfebe, 0xfebf, 0xfec0], // ض
  0x0637: [0xfec1, 0xfec2, 0xfec3, 0xfec4], // ط
  0x0638: [0xfec5, 0xfec6, 0xfec7, 0xfec8], // ظ
  0x0639: [0xfec9, 0xfeca, 0xfecb, 0xfecc], // ع
  0x063a: [0xfecd, 0xfece, 0xfecf, 0xfed0], // غ
  0x0640: [0x0640, 0x0640, 0x0640, 0x0640], // ـ
  0x0641: [0xfed1, 0xfed2, 0xfed3, 0xfed4], // ف
  0x0642: [0xfed5, 0xfed6, 0xfed7, 0xfed8], // ق
  0x0643: [0xfed9, 0xfeda, 0xfedb, 0xfedc], // ك
  0x0644: [0xfedd, 0xfede, 0xfedf, 0xfee0], // ل
  0x0645: [0xfee1, 0xfee2, 0xfee3, 0xfee4], // م
  0x0646: [0xfee5, 0xfee6, 0xfee7, 0xfee8], // ن
  0x0647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], // ه
  0x0648: [0xfeed, 0xfeee, null, null], // و
  0x0649: [0xfeef, 0xfef0, null, null], // ى
  0x064a: [0xfef1, 0xfef2, 0xfef3, 0xfef4], // ي
};

const LAM_ALEF_LIGATURES = {
  0x0622: [0xfef5, 0xfef6], // لآ
  0x0623: [0xfef7, 0xfef8], // لأ
  0x0625: [0xfef9, 0xfefa], // لإ
  0x0627: [0xfefb, 0xfefc], // لا
};

function connectsAfter(code) {
  const forms = ARABIC_FORMS[code];
  return Boolean(forms && (forms[2] !== null || forms[3] !== null));
}

function connectsBefore(code) {
  const forms = ARABIC_FORMS[code];
  return Boolean(forms && forms[1] !== null);
}

/**
 * Shapes Arabic characters into Presentation Forms-B and reverses Arabic runs
 * for left-to-right glyph placement in PDFKit.
 */
export function shapeArabicForPdf(input) {
  const text = String(input || "");
  if (!ARABIC_RE.test(text)) return text;

  // Strip combining tashkeel so PDFKit doesn't misalign glyphs, then shape.
  const chars = [...text].filter((ch) => !TASHKEEL_RE.test(ch));
  const shaped = [];

  for (let i = 0; i < chars.length; i += 1) {
    const code = chars[i].charCodeAt(0);
    const forms = ARABIC_FORMS[code];
    if (!forms) {
      shaped.push(chars[i]);
      continue;
    }

    const prevCode = i > 0 ? chars[i - 1].charCodeAt(0) : 0;
    const nextCode = i + 1 < chars.length ? chars[i + 1].charCodeAt(0) : 0;
    const prevConnects = connectsAfter(prevCode);

    // Handle Lam-Alef ligatures (ل + ا/أ/إ/آ)
    if (code === 0x0644 && LAM_ALEF_LIGATURES[nextCode]) {
      const lig = LAM_ALEF_LIGATURES[nextCode];
      shaped.push(String.fromCharCode(prevConnects ? lig[1] : lig[0]));
      i += 1;
      continue;
    }

    const nextConnects = connectsBefore(nextCode);
    let glyph = forms[0];
    if (prevConnects && nextConnects && forms[3] !== null) glyph = forms[3];
    else if (prevConnects && forms[1] !== null) glyph = forms[1];
    else if (nextConnects && forms[2] !== null) glyph = forms[2];

    shaped.push(String.fromCharCode(glyph));
  }

  // Reorder Arabic runs visually for LTR rendering while keeping Latin/numbers LTR.
  const tokens = shaped.join("").split(/([\uFE70-\uFEFC\u0600-\u06FF]+(?:\s+[\uFE70-\uFEFC\u0600-\u06FF]+)*)/);
  return tokens
    .map((tok) => {
      if (!tok) return "";
      if (/[\uFE70-\uFEFC\u0600-\u06FF]/.test(tok)) {
        return [...tok].reverse().join("");
      }
      return tok;
    })
    .reverse()
    .join("");
}

function resolveArabicFonts() {
  const regularPath = path.resolve(process.cwd(), "public/assets/fonts/Tajawal-Regular.ttf");
  const boldPath = path.resolve(process.cwd(), "public/assets/fonts/Tajawal-Bold.ttf");
  const regular = fs.existsSync(regularPath) ? regularPath : (fs.existsSync(boldPath) ? boldPath : null);
  const bold = fs.existsSync(boldPath) ? boldPath : regular;
  return { regular, bold };
}

/**
 * Converts common LaTeX math expressions and unsupported emojis into clean,
 * legible PDFKit text so WinAnsi/Tajawal fonts never emit garbled glyphs.
 */
export function normalizePdfText(input) {
  const parts = String(input || "").split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, idx) => {
      // Odd indices are fenced code blocks: keep code verbatim (only strip unsupported 4-byte emojis).
      if (idx % 2 === 1) {
        return part.replace(/[\u{1F000}-\u{1FAFF}]/gu, "").replace(/[\u2600-\u27BF\uFE0E\uFE0F]/g, "");
      }
      return part
        .replace(/[✅✔]/g, "[✓]")
        .replace(/[❌✖]/g, "[×]")
        .replace(/⚠️?/g, "[!]")
        .replace(/[•●◦]/g, "•")
        .replace(/[→➔➜]/g, "->")
        .replace(/[←]/g, "<-")
        .replace(/[↔]/g, "<->")
        .replace(/[≤]/g, "<=")
        .replace(/[≥]/g, ">=")
        .replace(/[≠]/g, "!=")
        .replace(/[≈]/g, "~=")
        .replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => simplifyLatex(expr))
        .replace(/\$([^$\n]+?)\$/g, (_, expr) => simplifyLatex(expr))
        .replace(/[\u{1F000}-\u{1FAFF}]/gu, "")
        .replace(/[\u2600-\u27BF\uFE0E\uFE0F]/g, "");
    })
    .join("");
}

function simplifyLatex(expr) {
  return String(expr || "")
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, "($1)/($2)")
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, "sqrt($1)")
    .replace(/\\times\b/g, "×")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\div\b/g, "÷")
    .replace(/\\pm\b/g, "+/-")
    .replace(/\\leq?\b/g, "<=")
    .replace(/\\geq?\b/g, ">=")
    .replace(/\\neq\b/g, "!=")
    .replace(/\\approx\b/g, "~=")
    .replace(/\\to\b|\\rightarrow\b/g, "->")
    .replace(/\\leftarrow\b/g, "<-")
    .replace(/\\infty\b/g, "inf")
    .replace(/\\(alpha|beta|gamma|delta|theta|lambda|mu|pi|sigma|omega)\b/gi, "$1")
    .replace(/\\(?:text|mathrm|mathbf)\s*\{([^{}]+)\}/g, "$1")
    .replace(/[\^_]\{([^{}]+)\}/g, (_, g) => `^${g}`)
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseInlineRuns(text) {
  const runs = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[([^\]]+)\]\(([^)]+)\))/g;
  let lastIndex = 0;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push({ text: text.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      runs.push({ text: token.slice(2, -2), bold: true });
    } else if (token.startsWith("*") && token.endsWith("*")) {
      runs.push({ text: token.slice(1, -1), italic: true });
    } else if (token.startsWith("`") && token.endsWith("`")) {
      runs.push({ text: token.slice(1, -1), code: true });
    } else if (match[2]) {
      runs.push({ text: match[2], link: true });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    runs.push({ text: text.slice(lastIndex) });
  }
  return runs.length ? runs : [{ text: "" }];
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
        runs: [{ text: bullet, bold: true }, ...parseInlineRuns(listMatch[2])],
      });
      i += 1;
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (!next || next.startsWith("#") || next.startsWith("```") || next.startsWith(">") || next.startsWith("|") || /^([-*+]|\d+\.)\s+/.test(next) || /^(-{3,}|\*{3,}|_{3,})$/.test(next)) {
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

    const pickFont = (text, run = {}) => {
      if (run.code) return "Courier";
      if (ARABIC_CHAR_RE.test(text) && arabicFonts.regular) {
        return run.bold && arabicFonts.bold ? "Arabic-Bold" : "Arabic";
      }
      if (run.bold && run.italic) return "Helvetica-BoldOblique";
      if (run.bold) return "Helvetica-Bold";
      if (run.italic) return "Helvetica-Oblique";
      return "Helvetica";
    };

    const formatText = (text) => (ARABIC_RE.test(text) ? shapeArabicForPdf(text) : text);

    const renderRuns = (runs, { fontSize = 11, color = baseColor, align = defaultAlign, indent = 0 } = {}) => {
      const orderedRuns = align === "right" ? [...runs].reverse() : runs;
      orderedRuns.forEach((run, idx) => {
        const raw = String(run.text || "");
        const display = formatText(raw);
        const font = pickFont(raw, run);
        doc
          .font(font)
          .fontSize(fontSize)
          .fillColor(run.link ? accentColor : color)
          .text(display, {
            continued: idx < orderedRuns.length - 1,
            indent: idx === 0 ? indent : 0,
            align,
          });
      });
    };

    // Document Title
    if (cleanTitle) {
      renderRuns([{ text: cleanTitle, bold: true }], {
        fontSize: 18,
        color: accentColor,
        align: "center",
      });
      doc.moveDown(0.7);
    }

    for (const block of blocks) {
      if (block.type === "hr") {
        const y = doc.y + 4;
        doc
          .save()
          .moveTo(doc.page.margins.left, y)
          .lineTo(doc.page.width - doc.page.margins.right, y)
          .strokeColor(borderColor)
          .lineWidth(1)
          .stroke()
          .restore();
        doc.moveDown(0.6);
        continue;
      }

      if (block.type === "heading") {
        const sizes = { 1: 16, 2: 14, 3: 12, 4: 11 };
        doc.moveDown(0.25);
        renderRuns(block.runs.map((r) => ({ ...r, bold: true })), {
          fontSize: sizes[block.level] || 12,
          color: block.level <= 2 ? accentColor : baseColor,
        });
        doc.moveDown(0.35);
        continue;
      }

      if (block.type === "code") {
        const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
        const codeHeight = doc.font("Courier").fontSize(9.5).heightOfString(block.text || " ", {
          width: contentWidth - 16,
        });
        const startY = doc.y;
        doc.save();
        doc.roundedRect(doc.page.margins.left, startY, contentWidth, codeHeight + 14, 4).fill(codeBg);
        doc.restore();
        doc
          .font("Courier")
          .fontSize(9.5)
          .fillColor(baseColor)
          .text(block.text || "", doc.page.margins.left + 8, startY + 7, {
            width: contentWidth - 16,
            align: "left",
          });
        doc.x = doc.page.margins.left;
        doc.moveDown(0.6);
        continue;
      }

      if (block.type === "blockquote") {
        renderRuns(block.runs.map((r) => ({ ...r, italic: true })), {
          fontSize: 10.5,
          color: mutedColor,
          indent: 14,
        });
        doc.moveDown(0.35);
        continue;
      }

      if (block.type === "table") {
        for (let rIdx = 0; rIdx < block.rows.length; rIdx += 1) {
          const rowText = block.rows[rIdx].join("  |  ");
          renderRuns([{ text: rowText, bold: rIdx === 0 }], {
            fontSize: 10,
            color: rIdx === 0 ? accentColor : baseColor,
          });
          doc.moveDown(0.2);
        }
        doc.moveDown(0.3);
        continue;
      }

      if (block.type === "listItem") {
        renderRuns(block.runs, { fontSize: 11, indent: 12 });
        doc.moveDown(0.25);
        continue;
      }

      // paragraph
      renderRuns(block.runs, { fontSize: 11 });
      doc.moveDown(0.4);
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
