-- =============================================================================
-- Keep admin_sessions rows when their admin is removed.
-- api/admin.js `remove_admin` revokes every session of the admin and THEN deletes the
-- admin_users row. With ON DELETE CASCADE the delete would also erase the (revoked) rows,
-- and a jti without a row counts as ACTIVE (isSessionRevoked fails open), which would bring
-- the removed admin's JWT back to life. SET NULL keeps the rows, still marked revoked.
-- Sessions are keyed by admin_email, so nothing else depends on admin_id.
-- =============================================================================

DO $$
DECLARE
  c text;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.admin_sessions'::regclass
      AND contype = 'f'
      AND confrelid = 'public.admin_users'::regclass
  LOOP
    EXECUTE format('ALTER TABLE public.admin_sessions DROP CONSTRAINT %I', c);
  END LOOP;

  ALTER TABLE public.admin_sessions
    ADD CONSTRAINT admin_sessions_admin_id_fkey
    FOREIGN KEY (admin_id) REFERENCES public.admin_users (id) ON DELETE SET NULL;
END
$$;
