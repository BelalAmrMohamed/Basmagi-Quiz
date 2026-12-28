// SQLite (sql.js) worker of the agent's SQL plugin. The wasm bytes come from the page.
importScripts("sql-wasm.js");

function parseCsv(text) {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], row = rows[rows.length - 1];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { row[row.length - 1] += c; i++; }
      else if (c === '"') quoted = false;
      else row[row.length - 1] += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push("");
    else if (c === "\n") rows.push([""]);
    else if (c !== "\r") row[row.length - 1] += c;
  }
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}
const id = (name) => `"${String(name).replace(/"/g, '""')}"`;
const value = (v) => (v === "" ? null : /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(v) ? Number(v) : v);

onmessage = async ({ data: { wasm, db: saved, files, replay, code } }) => {
  try {
    const SQL = await initSqlJs({ wasmBinary: wasm });
    const base = !saved && files.find((f) => /\.(db|sqlite3?)$/i.test(f.name));
    const db = new SQL.Database(saved || base?.bytes);
    const notes = [];
    for (const f of files) {
      const text = () => new TextDecoder().decode(f.bytes).replace(/^\uFEFF/, "");
      try {
        if (/\.sql$/i.test(f.name)) db.run(text());
        else if (/\.csv$/i.test(f.name)) {
          const [head, ...rows] = parseCsv(text());
          if (!head) continue;
          const table = id(f.name.replace(/\.csv$/i, ""));
          db.run(`CREATE TABLE ${table} (${head.map(id).join(",")})`);
          db.run("BEGIN");
          const insert = db.prepare(`INSERT INTO ${table} VALUES (${head.map(() => "?")})`);
          for (const r of rows) insert.run(head.map((_, i) => value(r[i] ?? "")));
          insert.free();
          db.run("COMMIT");
        }
      } catch (e) { notes.push(`${f.name}: ${e.message}`); }
    }
    // Rebuild the database of a reopened chat.
    for (const sql of replay) { try { db.run(sql); } catch (e) { notes.push(`Replay: ${e.message}`); } }
    let results = [], error = "";
    try { results = db.exec(code); } catch (e) { error = e.message; }
    const output = results.map(({ columns, values }) => [columns.join(" | "), ...values.slice(0, 100).map((r) => r.map((v) => (v === null ? "NULL" : v instanceof Uint8Array ? "<blob>" : v)).join(" | ")), values.length > 100 ? `… ${values.length - 100} more rows` : ""].filter(Boolean).join("\n")).join("\n\n");
    postMessage({ output: [...notes, error, output].filter(Boolean).join("\n"), ok: !error, db: db.export() });
  } catch (e) {
    postMessage({ output: e.message, ok: false });
  }
};
