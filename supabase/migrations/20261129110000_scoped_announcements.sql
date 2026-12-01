-- =============================================================================
-- Scoped announcements: one SQL call per send, a rate limit and a history.
--
-- Replaces the per-recipient loop in api/_notifications.js. Recipient rules are unchanged:
-- the OTHER admins sharing at least one requested scope (a NULL or empty allowed_scopes
-- means "every scope", same default as api/auth.js), never more scopes than the sender
-- holds, muted `announcement` types skipped, at most 500 recipients, de-duplicated by
-- dedupe_key. Preview and send share scope_announcement_audience(), so their numbers match.
--
-- Rate limit (enforced here, not in memory: serverless instances share nothing):
--   admins     5 sends per rolling hour, 60 s between two sends
--   developers 30 sends per rolling hour, 10 s between two sends
-- Sends are serialised per sender with an advisory lock, so two tabs cannot both slip in.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.admin_announcements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_email    text NOT NULL CHECK (char_length(sender_email) BETWEEN 3 AND 320),
  sender_admin_id uuid REFERENCES public.admin_users (id) ON DELETE SET NULL,
  scopes          text[] NOT NULL,
  title           text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  recipients      integer NOT NULL DEFAULT 0 CHECK (recipients >= 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_announcements_sender_idx  ON public.admin_announcements (sender_email, created_at DESC);
CREATE INDEX IF NOT EXISTS admin_announcements_created_idx ON public.admin_announcements (created_at DESC, id DESC);

ALTER TABLE public.admin_announcements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_announcements FROM anon, authenticated;

-- Validates the requested scopes against the sender. -> {ok:true, scopes:[..]} | {ok:false, reason}
CREATE OR REPLACE FUNCTION public.scope_announcement_scopes(p_sender uuid, p_is_owner boolean, p_scopes text[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_all  constant text[] := ARRAY['Primary', 'Middle', 'High', 'University', 'Featured'];
  v_req  text[];
  v_mine text[];
BEGIN
  SELECT COALESCE(array_agg(DISTINCT s ORDER BY s), '{}') INTO v_req
    FROM unnest(COALESCE(p_scopes, '{}')) AS s
   WHERE s = ANY (v_all);
  IF cardinality(v_req) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_scopes');
  END IF;

  IF NOT COALESCE(p_is_owner, false) THEN
    SELECT CASE WHEN a.allowed_scopes IS NULL OR cardinality(a.allowed_scopes) = 0 THEN v_all ELSE a.allowed_scopes END
      INTO v_mine
      FROM public.admin_users a
     WHERE a.id = p_sender;
    -- No admin row (removed, or an unknown sender): holds nothing.
    IF v_mine IS NULL OR NOT (v_req <@ v_mine) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'forbidden_scope');
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'scopes', to_jsonb(v_req));
END;
$$;

CREATE OR REPLACE FUNCTION public.scope_announcement_audience(p_sender uuid, p_scopes text[])
RETURNS TABLE (admin_id uuid, muted boolean, quiet boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.id,
         'announcement' = ANY (COALESCE(a.notification_muted, '{}')),
         'announcement' = ANY (COALESCE(a.notification_quiet, '{}'))
    FROM public.admin_users a
   WHERE a.id IS DISTINCT FROM p_sender
     AND (CASE WHEN a.allowed_scopes IS NULL OR cardinality(a.allowed_scopes) = 0
               THEN ARRAY['Primary', 'Middle', 'High', 'University', 'Featured']
               ELSE a.allowed_scopes END) && p_scopes
   ORDER BY a.id
   LIMIT 500;
$$;

-- Preview: the same numbers the send will use. -> {ok, total, receiving, silent} | {ok:false, reason}
CREATE OR REPLACE FUNCTION public.preview_scoped_announcement(p_sender uuid, p_is_owner boolean, p_scopes text[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res    jsonb;
  v_scopes text[];
BEGIN
  v_res := public.scope_announcement_scopes(p_sender, p_is_owner, p_scopes);
  IF NOT (v_res ->> 'ok')::boolean THEN RETURN v_res; END IF;
  SELECT array_agg(x) INTO v_scopes FROM jsonb_array_elements_text(v_res -> 'scopes') AS x;
  RETURN (
    SELECT jsonb_build_object(
      'ok', true,
      'total', count(*),
      'receiving', count(*) FILTER (WHERE NOT muted),
      'silent', count(*) FILTER (WHERE NOT muted AND quiet))
      FROM public.scope_announcement_audience(p_sender, v_scopes)
  );
END;
$$;

-- Send. -> {ok:true, sent, id, scopes} | {ok:false, reason, retry_after?}
--   reasons: no_sender, no_scopes, forbidden_scope, bad_title, cooldown, hourly_limit
CREATE OR REPLACE FUNCTION public.send_scoped_announcement(
  p_sender       uuid,
  p_sender_email text,
  p_is_owner     boolean,
  p_scopes       text[],
  p_title        text,
  p_body         text DEFAULT NULL,
  p_href         text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email    text := lower(trim(COALESCE(p_sender_email, '')));
  v_res      jsonb;
  v_scopes   text[];
  v_hourly   integer := CASE WHEN COALESCE(p_is_owner, false) THEN 30 ELSE 5 END;
  v_cooldown integer := CASE WHEN COALESCE(p_is_owner, false) THEN 10 ELSE 60 END;
  v_count    integer;
  v_first    timestamptz;
  v_last     timestamptz;
  v_wait     integer;
  v_id       uuid := gen_random_uuid();
  v_sent     integer;
BEGIN
  IF char_length(v_email) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_sender');
  END IF;
  IF p_title IS NULL OR char_length(trim(p_title)) = 0 OR char_length(p_title) > 200 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_title');
  END IF;

  v_res := public.scope_announcement_scopes(p_sender, p_is_owner, p_scopes);
  IF NOT (v_res ->> 'ok')::boolean THEN RETURN v_res; END IF;
  SELECT array_agg(x) INTO v_scopes FROM jsonb_array_elements_text(v_res -> 'scopes') AS x;

  PERFORM pg_advisory_xact_lock(hashtext('announce:' || v_email));

  SELECT count(*), min(created_at), max(created_at)
    INTO v_count, v_first, v_last
    FROM public.admin_announcements
   WHERE sender_email = v_email
     AND created_at > now() - interval '1 hour';

  IF v_last IS NOT NULL AND v_last + make_interval(secs => v_cooldown) > now() THEN
    v_wait := ceil(extract(epoch FROM (v_last + make_interval(secs => v_cooldown) - now())))::integer;
    RETURN jsonb_build_object('ok', false, 'reason', 'cooldown', 'retry_after', GREATEST(v_wait, 1));
  END IF;
  IF v_count >= v_hourly THEN
    v_wait := ceil(extract(epoch FROM (v_first + interval '1 hour' - now())))::integer;
    RETURN jsonb_build_object('ok', false, 'reason', 'hourly_limit', 'retry_after', GREATEST(v_wait, 1));
  END IF;

  INSERT INTO public.admin_announcements (id, sender_email, sender_admin_id, scopes, title, recipients)
  VALUES (v_id, v_email, p_sender, v_scopes, trim(p_title), 0);

  WITH ins AS (
    INSERT INTO public.admin_notifications (recipient_admin_id, type, title, body, href, meta, dedupe_key)
    SELECT au.admin_id, 'announcement', trim(p_title), NULLIF(p_body, ''), p_href,
           jsonb_build_object('scopes', to_jsonb(v_scopes), 'scoped', true, 'announcementId', v_id),
           'announcement:' || v_id || ':' || au.admin_id
      FROM public.scope_announcement_audience(p_sender, v_scopes) AS au
     WHERE NOT au.muted
    ON CONFLICT (recipient_admin_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_sent FROM ins;

  UPDATE public.admin_announcements SET recipients = v_sent WHERE id = v_id;
  RETURN jsonb_build_object('ok', true, 'sent', v_sent, 'id', v_id, 'scopes', to_jsonb(v_scopes));
END;
$$;

REVOKE ALL ON FUNCTION public.scope_announcement_scopes(uuid, boolean, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.scope_announcement_audience(uuid, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.preview_scoped_announcement(uuid, boolean, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.send_scoped_announcement(uuid, text, boolean, text[], text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.scope_announcement_scopes(uuid, boolean, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.scope_announcement_audience(uuid, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.preview_scoped_announcement(uuid, boolean, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.send_scoped_announcement(uuid, text, boolean, text[], text, text, text) TO service_role;
