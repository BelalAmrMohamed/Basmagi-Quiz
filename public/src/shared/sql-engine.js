// The SQLite engine: downloaded only when the user asks, kept in its own cache, deletable.
const CACHE = "basmagi-sql-engine";
const URL_WASM = "https://cdn.jsdelivr.net/npm/sql.js@1.14.1/dist/sql-wasm.wasm";
export const SQL_DOWNLOAD = 330_000;
export const SQL_UNPACKED = 659_730;

export const cachedSqlWasm = async () => (await (await globalThis.caches?.open(CACHE))?.match(URL_WASM))?.arrayBuffer() ?? null;
export const isSqlInstalled = async () => !!(await cachedSqlWasm());
export const deleteSqlEngine = () => caches.delete(CACHE);
export async function downloadSqlEngine(progress, signal) {
  if (!globalThis.caches) throw new Error("هذا المتصفح لا يدعم تخزين المحرك.");
  const response = await fetch(URL_WASM, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await (await caches.open(CACHE)).put(URL_WASM, response);
  progress?.(100);
}
