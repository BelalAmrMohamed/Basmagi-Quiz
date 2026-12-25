// =============================================================================
// public/src/components/ai-agent/core/skill-parser.js
// Pure (DOM-free) parser for Claude Code / Claude.ai style Skills:
// - Plain SKILL.md / .md files with YAML frontmatter
// - .skill / .zip archives (parsed in-browser via DecompressionStream("deflate-raw"))
// =============================================================================

const MAX_SKILL_FILES = 60;
const MAX_TEXT_ENTRY_BYTES = 512 * 1024;
const TEXT_EXT_RE = /\.(?:md|markdown|txt|json|ya?ml|js|mjs|ts|py|m|cpp|c|h|html|css|csv|tsv|xml|sql|sh|tex)$/i;

/**
 * Parses YAML frontmatter (`--- ... ---`) at the top of a SKILL.md file.
 * Supports scalar strings (plain/quoted), simple arrays (`[a, b]` or `- item`).
 * @param {string} raw
 * @returns {{ meta: Record<string, any>, body: string }}
 */
export function parseSkillFrontmatter(raw) {
  const text = String(raw ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: text.trim() };

  const meta = {};
  const lines = match[1].split("\n");
  let currentKey = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;

    // List item under previous key
    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && currentKey) {
      if (!Array.isArray(meta[currentKey])) meta[currentKey] = [];
      meta[currentKey].push(unquoteYaml(listMatch[1].trim()));
      continue;
    }

    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const rawVal = kv[2].trim();
    currentKey = key;

    if (!rawVal) {
      meta[key] = "";
    } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      meta[key] = rawVal
        .slice(1, -1)
        .split(",")
        .map((s) => unquoteYaml(s.trim()))
        .filter(Boolean);
    } else if (rawVal === "true" || rawVal === "false") {
      meta[key] = rawVal === "true";
    } else {
      meta[key] = unquoteYaml(rawVal);
    }
  }

  return { meta, body: match[2].trim() };
}

function unquoteYaml(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"');
  }
  return s;
}

/** Normalizes a skill name to a clean slug-safe identifier. */
export function normalizeSkillName(raw, fallback = "custom-skill") {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}

/**
 * Parses a single SKILL.md string into a normalized skill object.
 * @param {string} markdown
 * @param {{ filename?: string, source?: string, resources?: Record<string, string> }} [opts]
 */
export function parseSkillMarkdown(markdown, opts = {}) {
  const { meta, body } = parseSkillFrontmatter(markdown);
  const fallbackName = String(opts.filename || "custom-skill")
    .replace(/\.(?:skill|zip|md|markdown)$/i, "")
    .replace(/\/SKILL$/i, "");
  const name = normalizeSkillName(meta.name || fallbackName);
  const displayName = String(meta.title || meta.displayName || meta.name || fallbackName).trim() || name;
  const description = String(
    meta.description || meta.whenToUse || meta.summary || extractFirstParagraph(body) || "Custom skill",
  ).trim().slice(0, 400);

  const allowedToolsRaw = meta["allowed-tools"] ?? meta.allowedTools ?? [];
  const allowedTools = Array.isArray(allowedToolsRaw)
    ? allowedToolsRaw.map(String)
    : typeof allowedToolsRaw === "string"
      ? allowedToolsRaw.split(/[,\s]+/).filter(Boolean)
      : [];

  return {
    id: `skill:${name}`,
    name,
    displayName,
    description,
    trigger: typeof meta.trigger === "string" ? meta.trigger.trim() : "",
    allowedTools,
    body,
    resources: opts.resources || {},
    enabled: true,
    builtIn: false,
    source: opts.source || opts.filename || "SKILL.md",
    updatedAt: Date.now(),
  };
}

function extractFirstParagraph(md) {
  const lines = String(md || "").split("\n");
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith("#") || t.startsWith("```") || t.startsWith("---")) continue;
    return t.slice(0, 200);
  }
  return "";
}

/**
 * Decompresses raw DEFLATE bytes using standard Web/Node DecompressionStream.
 * @param {Uint8Array} compressed
 * @returns {Promise<Uint8Array>}
 */
async function inflateRaw(compressed) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser does not support DecompressionStream for .skill ZIP archives. Upload SKILL.md instead.");
  }
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  writer.write(compressed);
  writer.close();
  const res = new Response(ds.readable);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Minimal pure-JS ZIP reader using the Central Directory (supports method 0=store, 8=deflate).
 * Works in both browsers and Node 18+ with zero dependencies.
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {Promise<Map<string, string>>} map of relative file path -> UTF-8 text content
 */
export async function extractTextEntriesFromZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (EOCD) record signature: 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid .skill archive: ZIP End-of-Central-Directory record not found.");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const files = new Map();

  let pos = cdOffset;
  const count = Math.min(totalEntries, MAX_SKILL_FILES);
  for (let i = 0; i < count; i++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const rawName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    // Skip directories, __MACOSX junk, and hidden dot-files (except SKILL.md)
    const normPath = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normPath || normPath.endsWith("/") || normPath.includes("__MACOSX/")) continue;
    if (uncompSize > MAX_TEXT_ENTRY_BYTES) continue;
    if (!TEXT_EXT_RE.test(normPath) && !/(?:^|\/)SKILL\.md$/i.test(normPath)) continue;

    // Read local file header to find exact data start
    if (localHeaderOffset + 30 > bytes.length || view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const lNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const compSlice = bytes.subarray(dataStart, dataStart + compSize);

    let outBytes;
    if (method === 0) outBytes = compSlice;
    else if (method === 8) outBytes = await inflateRaw(compSlice);
    else continue; // skip unsupported compression method

    files.set(normPath, decoder.decode(outBytes));
  }

  return files;
}

/**
 * Parses an uploaded .skill / .zip archive or plain SKILL.md / .md file.
 * @param {File | { name: string, arrayBuffer: () => Promise<ArrayBuffer>, text: () => Promise<string> }} file
 */
export async function parseSkillFile(file) {
  const filename = String(file?.name || "skill.md");
  const isArchive = /\.(?:skill|zip)$/i.test(filename);

  if (!isArchive) {
    const text = await file.text();
    if (!text.trim()) throw new Error("Skill file is empty.");
    return parseSkillMarkdown(text, { filename, source: filename });
  }

  const buffer = await file.arrayBuffer();
  const entries = await extractTextEntriesFromZip(buffer);
  if (!entries.size) {
    throw new Error("No readable Markdown or text files found inside this .skill archive.");
  }

  // Find SKILL.md (at root or inside a single top-level folder like my-skill/SKILL.md)
  const paths = [...entries.keys()];
  const skillMdPath =
    paths.find((p) => /^SKILL\.md$/i.test(p)) ||
    paths.find((p) => /(?:^|\/)SKILL\.md$/i.test(p)) ||
    paths.find((p) => /\.md$/i.test(p));

  if (!skillMdPath) {
    throw new Error("Invalid .skill package: missing SKILL.md file.");
  }

  const slashIdx = skillMdPath.lastIndexOf("/");
  const basePrefix = slashIdx >= 0 ? skillMdPath.slice(0, slashIdx + 1) : "";
  const resources = {};
  for (const [p, content] of entries.entries()) {
    if (p === skillMdPath) continue;
    const rel = basePrefix && p.startsWith(basePrefix) ? p.slice(basePrefix.length) : p;
    if (rel && !rel.startsWith("..")) resources[rel] = content;
  }

  return parseSkillMarkdown(entries.get(skillMdPath), {
    filename,
    source: filename,
    resources,
  });
}
