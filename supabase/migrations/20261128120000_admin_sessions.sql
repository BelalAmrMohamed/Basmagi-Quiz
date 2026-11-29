-- =============================================================================
-- Per-device admin sessions.
-- api/auth.js adds a `jti` to every admin JWT it mints and records it here, one
-- row per (admin email, device). Signing in on a new device creates a new row
-- and never touches the others. The API rejects a revoked jti, which is how
-- "sign out this device" / "sign out all other devices" work.
--   device_id  -> random id the browser keeps in localStorage (bq_device_id), so
--                 all tabs of one browser share one row instead of one per tab.
--   revoked_at -> set by the user from the sessions list. A silent token renewal
--                 from a revoked device is refused; only an explicit new sign-in
--                 (OTP / OAuth) reopens the row with a new jti.
-- Keyed by email because developers listed only in DEVELOPERS_EMAILS have no
-- admin_users row. Only the API server (service_role) reads or writes the table.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.admin_sessions (
  jti           uuid PRIMARY KEY,
  admin_email   text NOT NULL CHECK (char_length(admin_email) BETWEEN 3 AND 320),
  admin_id      uuid REFERENCES public.admin_users (id) ON DELETE CASCADE,
  device_id     text NOT NULL CHECK (char_length(device_id) BETWEEN 8 AND 100),
  device_label  text NOT NULL DEFAULT 'جهاز غير معروف' CHECK (char_length(device_label) <= 120),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz
);

-- One live row per admin per browser.
CREATE UNIQUE INDEX IF NOT EXISTS admin_sessions_email_device_uidx
  ON public.admin_sessions (admin_email, device_id);
CREATE INDEX IF NOT EXISTS admin_sessions_email_idx
  ON public.admin_sessions (admin_email, last_seen_at DESC);

ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_sessions FROM anon, authenticated;
