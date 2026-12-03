#!/usr/bin/env node
// =============================================================================
// scripts/migrate-profile-media.mjs
// One-off: moves the base64 avatars / banners that old admin_users rows still hold into
// Supabase Storage (bucket `profile-media`) and replaces the column with the public URL.
//
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/migrate-profile-media.mjs          # dry run
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... node scripts/migrate-profile-media.mjs --apply  # write
//
// Safe to re-run: rows that no longer hold a data: URL are skipped, object names are content
// hashes. An image that is over the Phase 1 limits (200 KB / 512px avatar, 600 KB / 1600x700
// banner) is reported and left alone; that admin's browser re-compresses and uploads it
// itself the next time the profile loads (profileStore.migrateLegacyMedia).
// =============================================================================

import { createClient } from "@supabase/supabase-js";
import { decodeImage, storeImage } from "../api/_media.js";

const APPLY = process.argv.includes("--apply");
const COLUMNS = [
  { kind: "avatar", url: "avatar_url", object: "avatar_object" },
  { kind: "banner", url: "thumbnail_url", object: "thumbnail_object" },
];

export async function migrate(supabase, { apply = false, log = console.log } = {}) {
  const stats = { scanned: 0, migrated: 0, skipped: 0, failed: 0 };
  const { data: rows, error } = await supabase
    .from("admin_users")
    .select("id, email, avatar_url, thumbnail_url, avatar_object, thumbnail_object")
    .or("avatar_url.like.data:%,thumbnail_url.like.data:%");
  if (error) throw new Error(`read failed: ${error.message}`);

  for (const row of rows || []) {
    for (const col of COLUMNS) {
      const value = row[col.url];
      if (typeof value !== "string" || !value.startsWith("data:")) continue;
      stats.scanned += 1;
      const dec = decodeImage(value, col.kind);
      if (dec.error) {
        stats.skipped += 1;
        log(`skip   ${row.email} ${col.kind}: ${dec.error} (the browser will migrate it)`);
        continue;
      }
      if (!apply) {
        log(`would  ${row.email} ${col.kind}: ${dec.buf.length} bytes ${dec.info.mime} ${dec.info.width}x${dec.info.height}`);
        continue;
      }
      const up = await storeImage(supabase, "admin", row.id, col.kind, value);
      if (up.error) {
        stats.failed += 1;
        log(`FAIL   ${row.email} ${col.kind}: ${up.error}`);
        continue;
      }
      // Guarded by the old value, so a picture the admin changed meanwhile is never overwritten.
      const { error: upErr } = await supabase
        .from("admin_users")
        .update({ [col.url]: up.url, [col.object]: up.path })
        .eq("id", row.id)
        .eq(col.url, value);
      if (upErr) {
        stats.failed += 1;
        log(`FAIL   ${row.email} ${col.kind}: ${upErr.message}`);
        continue;
      }
      stats.migrated += 1;
      log(`done   ${row.email} ${col.kind} -> ${up.path}`);
    }
  }
  return stats;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_KEY are required.");
    process.exit(1);
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  console.log(APPLY ? "APPLY mode" : "DRY RUN (add --apply to write)");
  migrate(supabase, { apply: APPLY })
    .then((s) => console.log(`scanned=${s.scanned} migrated=${s.migrated} skipped=${s.skipped} failed=${s.failed}`))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
