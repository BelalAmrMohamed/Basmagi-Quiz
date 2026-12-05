#!/usr/bin/env node
// =============================================================================
// scripts/recount-check.mjs
// Compares admin_users.uploaded_quizzes / uploaded_lessons / uploaded_notebooks with the real
// tables and reports every mismatch. Read-only unless --fix is given.
//
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/recount-check.mjs          # report only
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/recount-check.mjs --fix    # repair
//
// Exit code 2 when a mismatch exists and --fix was not given, so it can run in CI or a cron.
// Needs migration 20261205150000_upload_counter_check.sql.
// =============================================================================

import { createClient } from "@supabase/supabase-js";

export async function checkCounters(supabase, { fix = false, log = console.log } = {}) {
  const { data, error } = await supabase.rpc("admin_upload_counter_drift");
  if (error) throw new Error(`drift check failed: ${error.message}`);
  const rows = data || [];
  for (const r of rows) log(`drift  ${r.handle || r.admin_id} ${r.kind}: stored ${r.stored}, actual ${r.actual}`);
  if (!rows.length) log("all upload counters match the real tables");
  let fixed = 0;
  if (rows.length && fix) {
    const res = await supabase.rpc("recount_admin_uploads");
    if (res.error) throw new Error(`recount failed: ${res.error.message}`);
    fixed = Number(res.data) || 0;
    log(`fixed ${fixed} counter(s)`);
  }
  return { drift: rows, fixed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_KEY are required.");
    process.exit(1);
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  const fix = process.argv.includes("--fix");
  checkCounters(supabase, { fix })
    .then(({ drift }) => process.exit(drift.length && !fix ? 2 : 0))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
