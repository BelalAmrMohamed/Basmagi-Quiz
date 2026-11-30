// In-memory stand-in for the supabase-js query builder, table driven, for the admin handler tests.
// Supports select / insert / update / delete with eq, neq, in, is, lt, order, limit, count + head,
// maybeSingle / single, rpc handlers, and storage.remove. Projection (select columns) is ignored:
// rows come back whole. Not a SQL engine: the SQL functions are exercised against real Postgres
// separately (see the migrations), this only fakes the PostgREST surface the handlers use.
import { randomUUID } from "node:crypto";

export function makeFakeDb({ tables = {}, rpc = {}, failTables = [], hangTables = [] } = {}) {
  const state = {
    tables: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.map((r) => ({ ...r }))])),
    rpcCalls: [],
    removed: [],
    ops: [],
    failTables: new Set(failTables),
    hangTables: new Set(hangTables),
    throwTables: new Set(),
  };

  function builder(name) {
    if (state.throwTables.has(name)) throw new Error(`boom: ${name}`);
    const q = { op: "select", filters: [], orders: [], max: null, patch: null, rows: null, head: false, count: false, returning: false, single: false };
    const rowsOf = () => (state.tables[name] ||= []);
    const run = () => {
      state.ops.push({ table: name, op: q.op });
      if (state.failTables.has(name)) return { data: null, error: { message: `fail: ${name}` } };
      const hit = rowsOf().filter((r) => q.filters.every((f) => f(r)));
      if (q.op === "insert") {
        const incoming = (Array.isArray(q.rows) ? q.rows : [q.rows]).map((r) => ({ id: randomUUID(), created_at: new Date().toISOString(), ...r }));
        rowsOf().push(...incoming);
        return { data: q.returning ? incoming.map((r) => ({ ...r })) : null, error: null };
      }
      if (q.op === "update") {
        hit.forEach((r) => Object.assign(r, q.patch));
        const back = q.returning ? hit.map((r) => ({ ...r })) : null;
        return { data: q.single && back ? back[0] || null : back, error: null };
      }
      if (q.op === "delete") {
        const gone = new Set(hit);
        state.tables[name] = rowsOf().filter((r) => !gone.has(r));
        return { data: q.returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      let out = hit.map((r) => ({ ...r }));
      for (const { col, asc } of [...q.orders].reverse()) out.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
      if (q.max != null) out = out.slice(0, q.max);
      if (q.head) return { data: null, count: hit.length, error: null };
      if (q.single) return { data: out[0] || null, error: null };
      return { data: out, error: null };
    };
    const api = {
      select(_cols, opts) { if (q.op !== "select") q.returning = true; if (opts?.head) q.head = true; if (opts?.count) q.count = true; return api; },
      insert(rows) { q.op = "insert"; q.rows = rows; return api; },
      update(patch) { q.op = "update"; q.patch = patch; return api; },
      delete() { q.op = "delete"; return api; },
      eq(c, v) { q.filters.push((r) => r[c] === v); return api; },
      neq(c, v) { q.filters.push((r) => r[c] !== v); return api; },
      in(c, a) { q.filters.push((r) => a.includes(r[c])); return api; },
      is(c, v) { q.filters.push((r) => (r[c] ?? null) === v); return api; },
      lt(c, v) { q.filters.push((r) => r[c] < v); return api; },
      order(col, { ascending = true } = {}) { q.orders.push({ col, asc: ascending }); return api; },
      limit(n) { q.max = n; return api; },
      maybeSingle() { q.single = true; return exec(); },
      single() { q.single = true; return exec(); },
      then(resolve, reject) { return exec().then(resolve, reject); },
    };
    const exec = () => (state.hangTables.has(name) ? new Promise(() => {}) : Promise.resolve(run()));
    return api;
  }

  return {
    state,
    from: builder,
    rpc: async (fn, args) => {
      state.rpcCalls.push({ fn, args });
      if (!rpc[fn]) return { data: null, error: { message: `no rpc ${fn}` } };
      return rpc[fn](args, state);
    },
    storage: { from: () => ({ remove: async (paths) => { state.removed.push(...paths); return { error: null }; } }) },
  };
}

/** Minimal Express-like response recorder. */
export function makeRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}
