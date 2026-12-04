-- =============================================================================
-- Follows for admins/developers + mutable "new content" notifications.
--
--  * student_follows.follower_id may now be an admin_users.id (admins are students too):
--    the FK to student_profiles is dropped; student rows are removed with the profile by a trigger.
--  * student_profiles.notification_muted / notification_quiet: the student's mute / "silent" types.
--  * fanout_follow_notifications(): ONE row per follower, even when they follow both the uploader
--    and the course. Admin followers get it in the admin inbox (push_admin_notification honours
--    their mutes), students in student_notifications. The uploader is never notified of their own upload.
-- =============================================================================

ALTER TABLE public.student_follows DROP CONSTRAINT IF EXISTS student_follows_follower_id_fkey;

ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS notification_muted text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS notification_quiet text[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.student_follows_cleanup() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.student_follows WHERE follower_id = OLD.id;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS student_profiles_follows_cleanup ON public.student_profiles;
CREATE TRIGGER student_profiles_follows_cleanup AFTER DELETE ON public.student_profiles
  FOR EACH ROW EXECUTE FUNCTION public.student_follows_cleanup();

CREATE OR REPLACE FUNCTION public.fanout_follow_notifications(
  p_admin_id uuid,
  p_course_key text,
  p_kind text,
  p_title text,
  p_href text
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_handle text;
  v_name text;
  v_group text;
  v_meta jsonb;
  v_n integer := 0;
  v_rows integer := 0;
  r record;
BEGIN
  SELECT lower(handle), COALESCE(display_name, handle) INTO v_handle, v_name
    FROM admin_users WHERE id = p_admin_id;

  v_group := 'follow:' || COALESCE(v_handle, 'course') || ':' || COALESCE(p_kind, 'item');
  v_meta := jsonb_build_object('kind', p_kind, 'handle', v_handle, 'itemTitle', left(COALESCE(p_title, ''), 200));

  FOR r IN
    SELECT DISTINCT follower_id FROM student_follows
     WHERE follower_id <> COALESCE(p_admin_id, '00000000-0000-0000-0000-000000000000'::uuid)
       AND ((target_type = 'admin' AND v_handle IS NOT NULL AND target_key = v_handle)
         OR (target_type = 'course' AND p_course_key IS NOT NULL AND target_key = p_course_key))
  LOOP
    IF EXISTS (SELECT 1 FROM admin_users WHERE id = r.follower_id) THEN
      -- admin follower: admin inbox (muted types are dropped inside push_admin_notification)
      IF public.push_admin_notification(
           r.follower_id, 'follow_upload', left(COALESCE(v_name, 'منصة بصمجي'), 200),
           left(COALESCE(p_title, ''), 1000), p_href, v_meta, v_group, NULL) IS NOT NULL THEN
        v_n := v_n + 1;
      END IF;
    ELSE
      INSERT INTO student_notifications (recipient_id, type, title, body, href, meta, group_key, count)
      SELECT r.follower_id, 'follow_upload', left(COALESCE(v_name, 'منصة بصمجي'), 200),
             left(COALESCE(p_title, ''), 1000), p_href, v_meta, v_group, 1
        FROM student_profiles sp
       WHERE sp.id = r.follower_id AND NOT ('follow_upload' = ANY (COALESCE(sp.notification_muted, '{}'::text[])))
      ON CONFLICT (recipient_id, group_key) WHERE group_key IS NOT NULL AND read_at IS NULL
      DO UPDATE SET count = student_notifications.count + 1,
                    body = EXCLUDED.body,
                    href = EXCLUDED.href,
                    meta = EXCLUDED.meta,
                    updated_at = now();
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_n := v_n + v_rows;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.fanout_follow_notifications(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fanout_follow_notifications(uuid, text, text, text, text) TO service_role;
