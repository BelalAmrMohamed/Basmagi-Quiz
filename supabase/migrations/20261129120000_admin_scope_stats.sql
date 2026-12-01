-- =============================================================================
-- Read-only helpers for the admin dashboards. No table is created or changed.
--
--   admin_scope_stats(p_scopes)   content + open-report counts per scope, one statement
--                                 (/admin "إحصائيات مراحلك"). p_scopes NULL = every scope,
--                                 an empty array = none.
--   admin_last_seen()             latest admin_sessions.last_seen_at per admin e-mail
--                                 (developer's admins list "آخر نشاط").
--   storage_usage_by_scope()      bytes + file count of the media ledger per scope
--                                 (developer's storage panel).
--
-- How things are tied to a scope:
--   quizzes.education_type, courses.education_type; folders / lessons / notebooks /
--   youtube_public through their denormalised course_id; reports through reports.quiz_id.
--   Reports of lesson comments (lesson_comment_reports) are NOT counted: they are not
--   linked to a quiz, and the reports page does not show them either.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.admin_scope_stats(p_scopes text[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH sc AS (
    SELECT s.scope, s.idx
      FROM unnest(ARRAY['Primary', 'Middle', 'High', 'University', 'Featured']) WITH ORDINALITY AS s(scope, idx)
     WHERE p_scopes IS NULL OR s.scope = ANY (p_scopes)
  ),
  c AS (SELECT education_type AS scope, count(*) AS n FROM public.courses GROUP BY 1),
  f AS (SELECT c2.education_type AS scope, count(*) AS n FROM public.folders x JOIN public.courses c2 ON c2.id = x.course_id GROUP BY 1),
  q AS (SELECT education_type AS scope, count(*) AS n FROM public.quizzes GROUP BY 1),
  l AS (SELECT c2.education_type AS scope, count(*) AS n FROM public.lessons x JOIN public.courses c2 ON c2.id = x.course_id GROUP BY 1),
  nb AS (SELECT c2.education_type AS scope, count(*) AS n FROM public.notebooks x JOIN public.courses c2 ON c2.id = x.course_id GROUP BY 1),
  yt AS (SELECT c2.education_type AS scope, count(*) AS n FROM public.youtube_public x JOIN public.courses c2 ON c2.id = x.course_id GROUP BY 1),
  r AS (SELECT qz.education_type AS scope, count(*) AS n FROM public.reports rp JOIN public.quizzes qz ON qz.id = rp.quiz_id WHERE rp.status = 'pending' GROUP BY 1)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'scope', sc.scope,
           'courses', COALESCE(c.n, 0),
           'folders', COALESCE(f.n, 0),
           'quizzes', COALESCE(q.n, 0),
           'lessons', COALESCE(l.n, 0),
           'notebooks', COALESCE(nb.n, 0),
           'youtube', COALESCE(yt.n, 0),
           'openReports', COALESCE(r.n, 0)) ORDER BY sc.idx), '[]'::jsonb)
    FROM sc
    LEFT JOIN c  ON c.scope  = sc.scope
    LEFT JOIN f  ON f.scope  = sc.scope
    LEFT JOIN q  ON q.scope  = sc.scope
    LEFT JOIN l  ON l.scope  = sc.scope
    LEFT JOIN nb ON nb.scope = sc.scope
    LEFT JOIN yt ON yt.scope = sc.scope
    LEFT JOIN r  ON r.scope  = sc.scope;
$$;

CREATE OR REPLACE FUNCTION public.admin_last_seen()
RETURNS TABLE (admin_email text, last_seen_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.admin_email, max(s.last_seen_at) FROM public.admin_sessions s GROUP BY s.admin_email;
$$;

-- A file is classified by where its path appears: quizzes (education_type), lessons and
-- notebooks (their course's), and trash snapshots (trash_items.education_type), the same
-- places storage_orphans() looks in. One scope -> that scope; several -> 'shared'; none -> 'unclassified'.
-- It reads every content row, so call it on demand, not on every page load.
CREATE OR REPLACE FUNCTION public.storage_usage_by_scope()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH docs AS MATERIALIZED (
    SELECT q.education_type AS scope, q::text AS txt FROM public.quizzes q
    UNION ALL
    SELECT c.education_type, l::text FROM public.lessons l JOIN public.courses c ON c.id = l.course_id
    UNION ALL
    SELECT c.education_type, n::text FROM public.notebooks n JOIN public.courses c ON c.id = n.course_id
    UNION ALL
    SELECT t.education_type, t::text FROM public.trash_items t
  ),
  per_file AS (
    SELECT o.bucket, o.path, o.size,
           COALESCE(array_agg(DISTINCT d.scope) FILTER (WHERE d.scope IS NOT NULL), '{}') AS scopes
      FROM public.storage_objects o
      LEFT JOIN docs d ON strpos(d.txt, o.path) > 0
     GROUP BY o.bucket, o.path, o.size
  ),
  bucketed AS (
    SELECT size,
           CASE cardinality(scopes) WHEN 0 THEN 'unclassified' WHEN 1 THEN scopes[1] ELSE 'shared' END AS scope
      FROM per_file
  ),
  agg AS (
    SELECT scope, COALESCE(sum(size), 0)::bigint AS bytes, count(*)::integer AS files
      FROM bucketed GROUP BY scope
  )
  SELECT jsonb_build_object(
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object('scope', scope, 'bytes', bytes, 'files', files) ORDER BY bytes DESC) FROM agg), '[]'::jsonb),
    'totalBytes', COALESCE((SELECT sum(bytes) FROM agg), 0),
    'totalFiles', COALESCE((SELECT sum(files) FROM agg), 0));
$$;

REVOKE ALL ON FUNCTION public.admin_scope_stats(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_last_seen() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.storage_usage_by_scope() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_scope_stats(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_last_seen() TO service_role;
GRANT EXECUTE ON FUNCTION public.storage_usage_by_scope() TO service_role;
