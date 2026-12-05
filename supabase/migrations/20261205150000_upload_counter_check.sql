-- =============================================================================
-- Upload counter check.
-- admin_users.uploaded_quizzes / uploaded_lessons / uploaded_notebooks are kept by triggers, but a
-- counter that ever disagrees with the real tables (seen once: 43 vs 42, 18 vs 19) needs a way to
-- be noticed and repaired without hand-written SQL.
--   admin_upload_counter_drift()   read-only: one row per admin and kind whose counter is wrong
--   recount_admin_uploads()        repairs them and returns how many counters changed
-- Service role only (run from scripts/recount-check.mjs or the SQL editor).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.admin_upload_counter_drift()
RETURNS TABLE (admin_id uuid, handle text, kind text, stored integer, actual integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.id, a.handle, 'quizzes'::text, COALESCE(a.uploaded_quizzes, 0),
         (SELECT count(*)::int FROM public.quizzes z WHERE z.uploaded_by = a.id)
    FROM public.admin_users a
   WHERE COALESCE(a.uploaded_quizzes, 0) <> (SELECT count(*) FROM public.quizzes z WHERE z.uploaded_by = a.id)
  UNION ALL
  SELECT a.id, a.handle, 'lessons'::text, COALESCE(a.uploaded_lessons, 0),
         (SELECT count(*)::int FROM public.lessons z WHERE z.created_by = a.id)
    FROM public.admin_users a
   WHERE COALESCE(a.uploaded_lessons, 0) <> (SELECT count(*) FROM public.lessons z WHERE z.created_by = a.id)
  UNION ALL
  SELECT a.id, a.handle, 'notebooks'::text, COALESCE(a.uploaded_notebooks, 0),
         (SELECT count(*)::int FROM public.notebooks z WHERE z.created_by = a.id)
    FROM public.admin_users a
   WHERE COALESCE(a.uploaded_notebooks, 0) <> (SELECT count(*) FROM public.notebooks z WHERE z.created_by = a.id);
$$;

CREATE OR REPLACE FUNCTION public.recount_admin_uploads()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_changed integer;
BEGIN
  SELECT count(*) INTO v_changed FROM public.admin_upload_counter_drift();
  UPDATE public.admin_users a SET
    uploaded_quizzes   = (SELECT count(*) FROM public.quizzes   z WHERE z.uploaded_by = a.id),
    uploaded_lessons   = (SELECT count(*) FROM public.lessons   z WHERE z.created_by  = a.id),
    uploaded_notebooks = (SELECT count(*) FROM public.notebooks z WHERE z.created_by  = a.id)
  WHERE COALESCE(a.uploaded_quizzes, 0)   <> (SELECT count(*) FROM public.quizzes   z WHERE z.uploaded_by = a.id)
     OR COALESCE(a.uploaded_lessons, 0)   <> (SELECT count(*) FROM public.lessons   z WHERE z.created_by  = a.id)
     OR COALESCE(a.uploaded_notebooks, 0) <> (SELECT count(*) FROM public.notebooks z WHERE z.created_by  = a.id);
  RETURN v_changed;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upload_counter_drift() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.recount_admin_uploads() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upload_counter_drift() TO service_role;
GRANT EXECUTE ON FUNCTION public.recount_admin_uploads() TO service_role;
