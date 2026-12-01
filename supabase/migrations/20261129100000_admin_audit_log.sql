-- =============================================================================
-- Audit log of admin / developer actions (api/_audit.js recordAudit()).
--
-- One row per sensitive action: trash restore/purge, add/remove admin, scope changes,
-- announcement send, storage cleanup, "sign out other devices".
--
--   * Service role only: RLS is on and no policy exists, like admin_sessions.
--   * actor_admin_id is ON DELETE SET NULL (same reason as admin_sessions): the history must
--     survive removing the admin. actor_email always stays, so the row is still attributable.
--   * Retention: purge_admin_audit_log() deletes rows older than p_keep_days (default 365).
--     The daily cron GET /api/admin?cron=purge-drafts calls it (see handleCronPurge).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.admin_audit_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_email    text NOT NULL CHECK (char_length(actor_email) BETWEEN 3 AND 320),
  actor_admin_id uuid REFERENCES public.admin_users (id) ON DELETE SET NULL,
  action         text NOT NULL CHECK (action ~ '^[a-z][a-z_]{1,59}$'),
  target         text CHECK (target IS NULL OR char_length(target) <= 500),
  meta           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON public.admin_audit_log (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_actor_idx   ON public.admin_audit_log (actor_email, created_at DESC);
CREATE INDEX IF NOT EXISTS admin_audit_log_action_idx  ON public.admin_audit_log (action, created_at DESC);

ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_audit_log FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.purge_admin_audit_log(p_keep_days integer DEFAULT 365)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer;
BEGIN
  IF p_keep_days IS NULL OR p_keep_days < 30 THEN
    RAISE EXCEPTION 'p_keep_days must be at least 30';
  END IF;
  WITH d AS (
    DELETE FROM public.admin_audit_log
     WHERE created_at < now() - make_interval(days => p_keep_days)
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_n FROM d;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_admin_audit_log(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_admin_audit_log(integer) TO service_role;
