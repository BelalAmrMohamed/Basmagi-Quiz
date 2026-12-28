// Rust request assembler: items go to the crate root, other statements into main(). Pure ESM (Deno + Node).
const ITEM = /^(?:pub(?:\s*\([^)]*\))?\s+)?(?:(?:async|unsafe|const)\s+)*(?:fn|struct|enum|impl|trait|use|mod|static|type|union|extern|macro_rules!)(?![\w])|^(?:pub(?:\s*\([^)]*\))?\s+)?const\s+\w+\s*:/;
const SKIP = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|b?r(#*)"[\s\S]*?"\1|b?"(?:\\[\s\S]|[^"\\])*"|b?'(?:\\[^\n]+?|[^'\\\n])'/y;
const strip = (t) => t.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|#\[(?:[^\[\]]|\[[^\]]*\])*\])+/, '');

export function splitRust(src) {
  const s = String(src || '').replace(/\r\n/g, '\n'), out = [];
  let start = 0, depth = 0;
  const push = (end) => {
    const raw = s.slice(start, end), text = raw.trim();
    if (strip(text)) out.push({ text, line: s.slice(0, start + raw.indexOf(text)).split('\n').length });
    start = end;
  };
  for (let i = 0; i < s.length; i++) {
    SKIP.lastIndex = i;
    const m = SKIP.exec(s); // comments nested inside block comments are not supported
    if (m) { i += m[0].length - 1; continue; }
    const c = s[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ';' && !depth) push(i + 1);
    else if (c === '}' && !--depth && !/^\s*(else\b|[.?;)]|as\b)/.test(s.slice(i + 1))) push(i + 1);
  }
  push(s.length);
  return out;
}

// Files are written by the program itself before the cells run: the compile service only takes source code.
export const validFiles = (files) => Array.isArray(files) && files.length <= 50
  && files.every((f) => f && typeof f.content === 'string' && /^(?!\.\.?$)(?!prog\b)[^/\\\x00-\x1f]{1,120}$/.test(f.name))
  && files.reduce((n, f) => n + new TextEncoder().encode(f.content).length, 0) <= 204800;

/** A raw string literal; raw strings cannot hold a bare CR, so line ends become LF. */
function raw(text) {
  const s = String(text).replace(/\r\n?/g, '\n');
  let hashes = '#';
  while (s.includes('"' + hashes)) hashes += '#';
  return `r${hashes}"${s}"${hashes}`;
}

export function assembleRust(cells, target = 'all', files = []) {
  const selected = target === 'all' ? cells : cells.slice(0, Number(target) + 1);
  const attrs = [], items = [], body = [];
  selected.forEach((cell, ix) => {
    const k = ix + 1;
    let callMain = false;
    for (const p of splitRust(cell.src ?? cell.source ?? '')) {
      let t = p.text;
      if (t.startsWith('#![')) { attrs.push(t); continue; }
      if (ITEM.test(strip(t))) {
        if (/\bfn\s+main\s*\(/.test(strip(t).split('{')[0])) { t = t.replace(/\bfn\s+main\s*\(/, `fn __nb_main_${k}(`); callMain = true; }
        items.push({ t, k, line: p.line });
      } else body.push({ t, k, line: p.line });
    }
    if (callMain) body.push({ t: `__nb_main_${k}();` });
    const mark = `\\x1e@@NB:${k}@@\\x1e`;
    body.push({ t: `print!("${mark}"); let _ = std::io::Write::flush(&mut std::io::stdout()); eprint!("${mark}");` });
  });
  const lines = [], map = [];
  const add = (p) => p.t.split('\n').forEach((l, n) => { lines.push(l); map.push(p.k ? [p.k, p.line + n] : null); });
  [...attrs, '#![allow(unused)]'].forEach((t) => add({ t }));
  items.forEach(add);
  add({ t: 'fn main() {' });
  files.forEach((f) => add({ t: `let _ = std::fs::write(${raw(f.name)}, ${raw(f.content)});` }));
  body.forEach(add);
  add({ t: '}' });
  return { code: lines.join('\n'), map };
}

/** Rewrites `prog.rs:12:5` in rustc and panic messages to the cell and line the user wrote. */
export const remapRust = (text, map) => String(text || '').replace(/\b(?:prog|main)\.rs:(\d+)/g,
  (all, n) => (map[n - 1] ? `cell-${map[n - 1][0]}:${map[n - 1][1]}` : all));
