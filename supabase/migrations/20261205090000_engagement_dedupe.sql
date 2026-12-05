-- =============================================================================
-- Views / attempts de-duplication.
--
--  * engagement_events: one row per (kind, item, dedupe_key). Views use
--    visitor + UTC day (one view per visitor per day); attempts use visitor + run id
--    (one attempt per quiz run, so back / reload / timer + manual submit count once).
--  * Per-IP daily cap per item (generous: many students share one campus network)
--    so a script rotating random visitor ids cannot inflate counters or spam milestones.
--  * The three increment_* RPCs keep their name; the old 1-argument versions are dropped
--    (they would make a 1-argument call ambiguous). Extra args are optional, so a cached
--    old client still works: it falls back to a hash of ip + user-agent.
--  * Owner exclusion is done client-side (the admin JWT lives in the browser).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.engagement_events (
  kind       text NOT NULL CHECK (kind IN ('lesson', 'notebook', 'quiz')),
  item_id    uuid NOT NULL,
  dedupe_key text NOT NULL,
  ip_hash    text,
  day        date NOT NULL DEFAULT ((now() AT TIME ZONE 'utc')::date),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, item_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS engagement_events_ip_idx ON public.engagement_events (kind, item_id, ip_hash, day);
CREATE INDEX IF NOT EXISTS engagement_events_created_idx ON public.engagement_events (created_at);
ALTER TABLE public.engagement_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.engagement_events FROM anon, authenticated;

-- Returns true exactly when this event is new and under the per-IP cap.
CREATE OR REPLACE FUNCTION public.engagement_should_count(
  p_kind text, p_item uuid, p_visitor text, p_scope text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_headers json; v_ip text := ''; v_ua text := ''; v_ip_hash text; v_visitor text; v_key text; v_rows int;
  v_cap constant int := 300;
BEGIN
  BEGIN
    v_headers := nullif(current_setting('request.headers', true), '')::json;
    v_ip := trim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1));
    v_ua := coalesce(v_headers ->> 'user-agent', '');
  EXCEPTION WHEN others THEN
    v_ip := ''; v_ua := '';
  END;
  v_ip_hash := CASE WHEN v_ip = '' THEN NULL ELSE md5(v_ip) END;

  v_visitor := nullif(left(coalesce(p_visitor, ''), 64), '');
  IF v_visitor IS NULL THEN
    IF v_ip = '' THEN RETURN false; END IF;      -- anonymous and untraceable: do not count
    v_visitor := md5(v_ip || '|' || v_ua);
  END IF;
  v_key := md5(v_visitor || '|' || coalesce(left(p_scope, 64), ''));

  IF v_ip_hash IS NOT NULL AND (
    SELECT count(*) FROM public.engagement_events
     WHERE kind = p_kind AND item_id = p_item AND ip_hash = v_ip_hash
       AND day = (now() AT TIME ZONE 'utc')::date
  ) >= v_cap THEN
    RETURN false;
  END IF;

  INSERT INTO public.engagement_events (kind, item_id, dedupe_key, ip_hash)
  VALUES (p_kind, p_item, v_key, v_ip_hash)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF random() < 0.01 THEN  -- cheap housekeeping, no cron needed
    DELETE FROM public.engagement_events WHERE created_at < now() - interval '3 days';
  END IF;
  RETURN v_rows > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.engagement_should_count(text, uuid, text, text) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.increment_quiz_attempt(uuid);
DROP FUNCTION IF EXISTS public.increment_lesson_view(uuid);
DROP FUNCTION IF EXISTS public.increment_notebook_view(uuid);

CREATE OR REPLACE FUNCTION public.increment_quiz_attempt(p_quiz_id uuid, p_visitor text DEFAULT NULL, p_run text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count bigint; v_owner uuid; v_title text; v_meta_id text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.quizzes WHERE id = p_quiz_id) THEN RETURN; END IF;
  -- No run id (old client): scope by day, so at most one attempt per visitor per day.
  IF NOT public.engagement_should_count('quiz', p_quiz_id, p_visitor,
       coalesce(nullif(p_run, ''), 'day:' || ((now() AT TIME ZONE 'utc')::date)::text)) THEN RETURN; END IF;

  UPDATE public.quizzes SET attempt_count = attempt_count + 1 WHERE id = p_quiz_id
  RETURNING attempt_count, uploaded_by, title, data #>> '{meta,id}'
       INTO v_count, v_owner, v_title, v_meta_id;

  IF v_owner IS NOT NULL AND public.admin_notification_milestone(v_count) THEN
    PERFORM public.push_admin_notification(
      v_owner, 'milestone', v_title, v_count || ' محاولة',
      CASE WHEN v_meta_id IS NULL THEN NULL ELSE '/quiz/' || v_meta_id END,
      jsonb_build_object('kind', 'quiz', 'metric', 'attempts', 'value', v_count, 'itemTitle', v_title),
      NULL, 'milestone:quiz:' || p_quiz_id || ':' || v_count);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.increment_lesson_view(p_lesson_id uuid, p_visitor text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count bigint; v_owner uuid; v_title text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.lessons WHERE id = p_lesson_id) THEN RETURN; END IF;
  IF NOT public.engagement_should_count('lesson', p_lesson_id, p_visitor,
       'day:' || ((now() AT TIME ZONE 'utc')::date)::text) THEN RETURN; END IF;

  UPDATE public.lessons SET view_count = view_count + 1 WHERE id = p_lesson_id
  RETURNING view_count, created_by, title INTO v_count, v_owner, v_title;

  IF v_owner IS NOT NULL AND public.admin_notification_milestone(v_count) THEN
    PERFORM public.push_admin_notification(
      v_owner, 'milestone', v_title, v_count || ' مشاهدة', '/lesson/' || p_lesson_id,
      jsonb_build_object('kind', 'lesson', 'metric', 'views', 'value', v_count, 'itemTitle', v_title),
      NULL, 'milestone:lesson:' || p_lesson_id || ':' || v_count);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.increment_notebook_view(p_notebook_id uuid, p_visitor text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count bigint; v_owner uuid; v_title text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.notebooks WHERE id = p_notebook_id) THEN RETURN; END IF;
  IF NOT public.engagement_should_count('notebook', p_notebook_id, p_visitor,
       'day:' || ((now() AT TIME ZONE 'utc')::date)::text) THEN RETURN; END IF;

  UPDATE public.notebooks SET view_count = view_count + 1 WHERE id = p_notebook_id
  RETURNING view_count, created_by, title INTO v_count, v_owner, v_title;

  IF v_owner IS NOT NULL AND public.admin_notification_milestone(v_count) THEN
    PERFORM public.push_admin_notification(
      v_owner, 'milestone', v_title, v_count || ' مشاهدة', '/notebook/' || p_notebook_id,
      jsonb_build_object('kind', 'notebook', 'metric', 'views', 'value', v_count, 'itemTitle', v_title),
      NULL, 'milestone:notebook:' || p_notebook_id || ':' || v_count);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.increment_quiz_attempt(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_lesson_view(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_notebook_view(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.increment_quiz_attempt(uuid, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_lesson_view(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_notebook_view(uuid, text) TO anon, authenticated;
