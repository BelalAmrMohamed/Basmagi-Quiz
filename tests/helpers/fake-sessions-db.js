// Minimal in-memory stand-in for the supabase-js query builder, just enough for
// api/_sessions.js (one table, eq / neq / is filters, select / insert / update).
export function makeFakeSessionsDb({ failWith = null } = {}) {
  const state = { rows: [], reads: 0, writes: 0, failWith };

  function builder(table) {
    const q = { op: "select", patch: null, filters: [], order: null, max: null, returning: false, single: false };
    const run = () => {
      if (state.failWith) return { data: null, error: state.failWith };
      if (q.op === "insert") {
        state.writes += 1;
        const dup = state.rows.find((r) => r.admin_email === q.patch.admin_email && r.device_id === q.patch.device_id);
        if (dup) return { data: null, error: { code: "23505", message: "duplicate key" } };
        state.rows.push({ revoked_at: null, ...q.patch });
        return { data: null, error: null };
      }
      const match = state.rows.filter((r) =>
        q.filters.every(([kind, col, val]) => {
          if (kind === "eq") return r[col] === val;
          if (kind === "neq") return r[col] !== val;
          if (kind === "is") return (r[col] ?? null) === val;
          return true;
        }),
      );
      if (q.op === "update") {
        state.writes += 1;
        match.forEach((r) => Object.assign(r, q.patch));
        return { data: q.returning ? match.map((r) => ({ ...r })) : null, error: null };
      }
      state.reads += 1;
      let out = match.map((r) => ({ ...r }));
      if (q.order) out.sort((a, b) => (a[q.order.col] < b[q.order.col] ? 1 : -1) * (q.order.asc ? -1 : 1));
      if (q.max) out = out.slice(0, q.max);
      if (q.single) return { data: out[0] || null, error: null };
      return { data: out, error: null };
    };
    const api = {
      select() { if (q.op !== "select") q.returning = true; return api; },
      insert(patch) { q.op = "insert"; q.patch = patch; return api; },
      update(patch) { q.op = "update"; q.patch = patch; return api; },
      eq(col, val) { q.filters.push(["eq", col, val]); return api; },
      neq(col, val) { q.filters.push(["neq", col, val]); return api; },
      is(col, val) { q.filters.push(["is", col, val]); return api; },
      order(col, { ascending = true } = {}) { q.order = { col, asc: ascending }; return api; },
      limit(n) { q.max = n; return api; },
      maybeSingle() { q.single = true; return Promise.resolve(run()); },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return api;
  }

  return { state, from: builder };
}
