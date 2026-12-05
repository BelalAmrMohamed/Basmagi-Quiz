-- =============================================================================
-- Per-device Supabase revoke.
-- "Sign out this device" used to revoke only our admin JWT (jti); the device kept a live
-- Supabase session (refresh token). admin_sessions now remembers the Supabase session id of
-- each device (the `session_id` claim of its access token) and revoking a device also deletes
-- that auth session, which removes its refresh tokens.
-- Must be applied BEFORE the API code that selects the new column is deployed.
-- =============================================================================

ALTER TABLE public.admin_sessions
  ADD COLUMN IF NOT EXISTS supabase_session_id uuid;

CREATE OR REPLACE FUNCTION public.revoke_supabase_session(p_email text, p_session_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rows int;
BEGIN
  IF p_session_id IS NULL OR p_email IS NULL THEN RETURN false; END IF;
  -- The email check stops a stored id from ever ending a session of another account.
  DELETE FROM auth.sessions s
   USING auth.users u
   WHERE s.id = p_session_id
     AND s.user_id = u.id
     AND lower(u.email) = lower(p_email);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_supabase_session(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_supabase_session(text, uuid) TO service_role;
