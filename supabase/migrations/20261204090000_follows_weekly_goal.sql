-- =============================================================================
-- Phase 3: weekly goal, follows, student notifications.
--
--  * weekly_goal            quizzes per week (default 5), stored with the profile
--                           (student_profiles AND admin_users: both have a dashboard)
--  * student_follows        a student follows an admin/developer (by handle) or a course (by id)
--  * student_notifications  the student's inbox (same shape as the admin one, no preferences)
--  * fanout_follow_notifications()  ONE call per upload: one row per follower, and an unread
--                           row of the same group is updated instead of adding another
--                           ("12 new quizzes from @x"), so a 40-file folder is one line.
-- All tables are service-role only (RLS on, no policies): every read/write goes through /api.
-- =============================================================================

ALTER TABLE public.student_profiles
  ADD COLUMN IF NOT EXISTS weekly_goal smallint NOT NULL DEFAULT 5 CHECK (weekly_goal BETWEEN 1 AND 50);
ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS weekly_goal smallint NOT NULL DEFAULT 5 CHECK (weekly_goal BETWEEN 1 AND 50);

-- ── follows ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.student_follows (
  follower_id uuid NOT NULL REFERENCES public.student_profiles(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('admin', 'course')),
  target_key text NOT NULL CHECK (char_length(target_key) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, target_type, target_key)
);
CREATE INDEX IF NOT EXISTS student_follows_target_idx ON public.student_follows (target_type, target_key);
ALTER TABLE public.student_follows ENABLE ROW LEVEL SECURITY;

-- ── inbox ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.student_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.student_profiles(id) ON DELETE CASCADE,
  type text NOT NULL,
  title text NOT NULL CHECK (char_length(title) <= 200),
  body text CHECK (body IS NULL OR char_length(body) <= 1000),
  href text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  group_key text,
  count integer NOT NULL DEFAULT 1,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS student_notifications_inbox_idx ON public.student_notifications (recipient_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS student_notifications_unread_idx ON public.student_notifications (recipient_id) WHERE read_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS student_notifications_group_uq
  ON public.student_notifications (recipient_id, group_key) WHERE group_key IS NOT NULL AND read_at IS NULL;
ALTER TABLE public.student_notifications ENABLE ROW LEVEL SECURITY;

-- ── fan-out ─────────────────────────────────────────────────────────────────
-- Followers of the uploading admin (by handle) and of the course. A student who follows both
-- still gets ONE row. Returns the number of students notified. Never raises for "no followers".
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
  v_n integer := 0;
BEGIN
  SELECT lower(handle), COALESCE(display_name, handle) INTO v_handle, v_name
    FROM admin_users WHERE id = p_admin_id;

  INSERT INTO student_notifications (recipient_id, type, title, body, href, meta, group_key, count)
  SELECT f.follower_id,
         'follow_upload',
         left(COALESCE(v_name, 'منصة بصمجي'), 200),
         left(COALESCE(p_title, ''), 1000),
         p_href,
         jsonb_build_object('kind', p_kind, 'handle', v_handle, 'itemTitle', left(COALESCE(p_title, ''), 200)),
         'follow:' || COALESCE(v_handle, 'course') || ':' || COALESCE(p_kind, 'item'),
         1
    FROM (
      SELECT DISTINCT follower_id FROM student_follows
       WHERE (target_type = 'admin' AND v_handle IS NOT NULL AND target_key = v_handle)
          OR (target_type = 'course' AND p_course_key IS NOT NULL AND target_key = p_course_key)
    ) f
  ON CONFLICT (recipient_id, group_key) WHERE group_key IS NOT NULL AND read_at IS NULL
  DO UPDATE SET count = student_notifications.count + 1,
                body = EXCLUDED.body,
                href = EXCLUDED.href,
                meta = EXCLUDED.meta,
                updated_at = now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.fanout_follow_notifications(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fanout_follow_notifications(uuid, text, text, text, text) TO service_role;
