-- =============================================================================
-- Server-owned profiles: student accounts, verified attempt history, media bucket.
--
--  * student_profiles   optional sign-in for students (id = auth.users.id), public by default
--  * profile_attempts   server-side quiz attempt history for admins AND students (last 200 kept;
--                       totals are running counters so pruning never changes points)
--  * record_profile_attempts / delete_profile_attempt   the ONLY writers of points/level/heatmap
--  * profile-media bucket   avatars/banners as compressed image objects (never base64 in rows)
--  * quizzes trigger        uploaded_quizzes can no longer drift (lessons/notebooks already do this)
-- All tables are service-role only (RLS on, no policies): every read/write goes through /api.
-- =============================================================================

-- ── student_profiles ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.student_profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  handle text NOT NULL CHECK (handle ~ '^[a-z0-9_-]{3,30}$'),
  display_name text CHECK (display_name IS NULL OR char_length(display_name) <= 60),
  bio text CHECK (bio IS NULL OR char_length(bio) <= 300),
  avatar_url text,
  avatar_object text,
  banner_url text,
  banner_object text,
  social_links jsonb NOT NULL DEFAULT '{}'::jsonb,
  bookmarks jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_private boolean NOT NULL DEFAULT false,
  is_hidden boolean NOT NULL DEFAULT false,      -- set by moderators; hides the public page + leaderboard
  total_points integer NOT NULL DEFAULT 0 CHECK (total_points >= 0),
  total_quizzes integer NOT NULL DEFAULT 0 CHECK (total_quizzes >= 0),
  total_badges integer NOT NULL DEFAULT 0 CHECK (total_badges >= 0),
  badge_ids text[] NOT NULL DEFAULT '{}',
  current_level integer NOT NULL DEFAULT 1,
  activity_heatmap jsonb NOT NULL DEFAULT '{}'::jsonb,
  claimed_local_at timestamptz,                  -- first sign-in imported the local history once
  handle_changed_at timestamptz,
  profile_updated_at timestamptz NOT NULL DEFAULT now(),   -- optimistic-concurrency token
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS student_profiles_handle_key ON public.student_profiles (lower(handle));
CREATE INDEX IF NOT EXISTS student_profiles_rank
  ON public.student_profiles (total_points DESC)
  WHERE NOT is_private AND NOT is_hidden;
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;

-- ── admin_users: concurrency token + badge ids + storage object paths ───────
ALTER TABLE public.admin_users
  ADD COLUMN IF NOT EXISTS profile_updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS badge_ids text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS avatar_object text,
  ADD COLUMN IF NOT EXISTS thumbnail_object text;

-- ── profile_attempts ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.profile_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_type text NOT NULL CHECK (owner_type IN ('admin', 'student')),
  owner_id uuid NOT NULL,
  attempt_id text NOT NULL CHECK (char_length(attempt_id) BETWEEN 8 AND 64),
  exam_id text NOT NULL CHECK (char_length(exam_id) BETWEEN 1 AND 200),
  title text CHECK (title IS NULL OR char_length(title) <= 200),
  score integer NOT NULL CHECK (score >= 0),
  total integer NOT NULL CHECK (total >= 1),
  percentage integer NOT NULL CHECK (percentage BETWEEN 0 AND 100),
  points_earned integer NOT NULL CHECK (points_earned >= 0),
  time_elapsed integer,
  mode text,
  taken_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_type, owner_id, attempt_id)
);
CREATE INDEX IF NOT EXISTS profile_attempts_owner_time
  ON public.profile_attempts (owner_type, owner_id, taken_at DESC, id DESC);
ALTER TABLE public.profile_attempts ENABLE ROW LEVEL SECURITY;

-- ── record_profile_attempts ──────────────────────────────────────────────────
-- Inserts new attempts (duplicates are ignored, so retries are safe), adds their points to
-- the running totals, merges the day counts into the heatmap, derives the level and keeps
-- only the newest 200 attempt rows. Level formula = floor(sqrt(points / 100)), min 1
-- (same as gameEngine.calculateLevel).
CREATE OR REPLACE FUNCTION public.record_profile_attempts(
  p_owner_type text,
  p_owner_id uuid,
  p_attempts jsonb,
  p_badge_ids text[] DEFAULT NULL
)
RETURNS TABLE (total_points integer, total_quizzes integer, total_badges integer, current_level integer, inserted integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted integer := 0;
  v_points integer := 0;
  v_heat jsonb := '{}'::jsonb;
BEGIN
  IF p_owner_type NOT IN ('admin', 'student') THEN
    RAISE EXCEPTION 'invalid owner type';
  END IF;

  WITH ins AS (
    INSERT INTO profile_attempts
      (owner_type, owner_id, attempt_id, exam_id, title, score, total, percentage, points_earned, time_elapsed, mode, taken_at)
    SELECT p_owner_type, p_owner_id, a.attempt_id, a.exam_id, a.title, a.score, a.total, a.percentage,
           a.points_earned, a.time_elapsed, a.mode, a.taken_at
      FROM jsonb_to_recordset(COALESCE(p_attempts, '[]'::jsonb)) AS a(
        attempt_id text, exam_id text, title text, score integer, total integer, percentage integer,
        points_earned integer, time_elapsed integer, mode text, taken_at timestamptz)
    ON CONFLICT (owner_type, owner_id, attempt_id) DO NOTHING
    RETURNING points_earned, taken_at
  ),
  agg AS (SELECT count(*)::integer AS n, COALESCE(sum(points_earned), 0)::integer AS pts FROM ins),
  heat AS (
    SELECT COALESCE(jsonb_object_agg(d, c), '{}'::jsonb) AS h
      FROM (SELECT to_char(taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, count(*) AS c FROM ins GROUP BY 1) x
  )
  SELECT agg.n, agg.pts, heat.h INTO v_inserted, v_points, v_heat FROM agg, heat;

  IF p_owner_type = 'student' THEN
    UPDATE student_profiles s SET
      total_points = s.total_points + v_points,
      total_quizzes = s.total_quizzes + v_inserted,
      badge_ids = CASE WHEN p_badge_ids IS NULL THEN s.badge_ids
                       ELSE ARRAY(SELECT DISTINCT x FROM unnest(s.badge_ids || p_badge_ids) AS x LIMIT 60) END,
      activity_heatmap = (
        SELECT COALESCE(jsonb_object_agg(k, COALESCE((s.activity_heatmap ->> k)::integer, 0) + COALESCE((v_heat ->> k)::integer, 0)), '{}'::jsonb)
          FROM (SELECT jsonb_object_keys(s.activity_heatmap) AS k UNION SELECT jsonb_object_keys(v_heat)) ks),
      profile_updated_at = now()
    WHERE s.id = p_owner_id;
    UPDATE student_profiles s SET
      total_badges = GREATEST(s.total_badges, cardinality(s.badge_ids)),
      current_level = GREATEST(1, floor(sqrt(s.total_points / 100.0))::integer)
    WHERE s.id = p_owner_id;
  ELSE
    UPDATE admin_users s SET
      total_points = COALESCE(s.total_points, 0) + v_points,
      passed_quizzes = COALESCE(s.passed_quizzes, 0) + v_inserted,
      badge_ids = CASE WHEN p_badge_ids IS NULL THEN s.badge_ids
                       ELSE ARRAY(SELECT DISTINCT x FROM unnest(s.badge_ids || p_badge_ids) AS x LIMIT 60) END,
      activity_heatmap = (
        SELECT COALESCE(jsonb_object_agg(k, COALESCE((COALESCE(s.activity_heatmap, '{}'::jsonb) ->> k)::integer, 0) + COALESCE((v_heat ->> k)::integer, 0)), '{}'::jsonb)
          FROM (SELECT jsonb_object_keys(COALESCE(s.activity_heatmap, '{}'::jsonb)) AS k UNION SELECT jsonb_object_keys(v_heat)) ks)
    WHERE s.id = p_owner_id;
    UPDATE admin_users s SET
      total_badges = GREATEST(COALESCE(s.total_badges, 0), cardinality(s.badge_ids)),
      current_level = GREATEST(1, floor(sqrt(COALESCE(s.total_points, 0) / 100.0))::integer)
    WHERE s.id = p_owner_id;
  END IF;

  -- Keep the newest 200 attempts; totals are counters, so pruning never changes points.
  DELETE FROM profile_attempts pa
   WHERE pa.owner_type = p_owner_type AND pa.owner_id = p_owner_id
     AND pa.id NOT IN (
       SELECT id FROM profile_attempts
        WHERE owner_type = p_owner_type AND owner_id = p_owner_id
        ORDER BY taken_at DESC, id DESC LIMIT 200);

  IF p_owner_type = 'student' THEN
    RETURN QUERY SELECT s.total_points, s.total_quizzes, s.total_badges, s.current_level, v_inserted
                   FROM student_profiles s WHERE s.id = p_owner_id;
  ELSE
    RETURN QUERY SELECT COALESCE(s.total_points, 0), COALESCE(s.passed_quizzes, 0), COALESCE(s.total_badges, 0),
                        COALESCE(s.current_level, 1), v_inserted
                   FROM admin_users s WHERE s.id = p_owner_id;
  END IF;
END;
$$;

-- ── delete_profile_attempt: removing a history entry removes its points ──────
CREATE OR REPLACE FUNCTION public.delete_profile_attempt(p_owner_type text, p_owner_id uuid, p_attempt_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pts integer;
  v_day text;
BEGIN
  DELETE FROM profile_attempts
   WHERE owner_type = p_owner_type AND owner_id = p_owner_id AND attempt_id = p_attempt_id
  RETURNING points_earned, to_char(taken_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') INTO v_pts, v_day;
  IF NOT FOUND THEN RETURN false; END IF;

  IF p_owner_type = 'student' THEN
    UPDATE student_profiles s SET
      total_points = GREATEST(0, s.total_points - v_pts),
      total_quizzes = GREATEST(0, s.total_quizzes - 1),
      activity_heatmap = CASE WHEN COALESCE((s.activity_heatmap ->> v_day)::integer, 0) <= 1
                              THEN s.activity_heatmap - v_day
                              ELSE jsonb_set(s.activity_heatmap, ARRAY[v_day], to_jsonb((s.activity_heatmap ->> v_day)::integer - 1)) END,
      profile_updated_at = now()
    WHERE s.id = p_owner_id;
    UPDATE student_profiles s SET current_level = GREATEST(1, floor(sqrt(s.total_points / 100.0))::integer) WHERE s.id = p_owner_id;
  ELSE
    UPDATE admin_users s SET
      total_points = GREATEST(0, COALESCE(s.total_points, 0) - v_pts),
      passed_quizzes = GREATEST(0, COALESCE(s.passed_quizzes, 0) - 1),
      activity_heatmap = CASE WHEN COALESCE((COALESCE(s.activity_heatmap, '{}'::jsonb) ->> v_day)::integer, 0) <= 1
                              THEN COALESCE(s.activity_heatmap, '{}'::jsonb) - v_day
                              ELSE jsonb_set(COALESCE(s.activity_heatmap, '{}'::jsonb), ARRAY[v_day], to_jsonb((s.activity_heatmap ->> v_day)::integer - 1)) END
    WHERE s.id = p_owner_id;
    UPDATE admin_users s SET current_level = GREATEST(1, floor(sqrt(COALESCE(s.total_points, 0) / 100.0))::integer) WHERE s.id = p_owner_id;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.record_profile_attempts(text, uuid, jsonb, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_profile_attempt(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_profile_attempts(text, uuid, jsonb, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_profile_attempt(text, uuid, text) TO service_role;

-- ── profile-media bucket (public read; only the service role writes) ─────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('profile-media', 'profile-media', true, 700000, ARRAY['image/webp', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE
  SET public = true,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ── uploaded_quizzes: maintained by a trigger, like lessons and notebooks ────
-- The old RPCs are called from several API paths (upload, restore, delete) and drifted. They
-- stay as harmless no-ops so deployed code that still calls them does not double count.
DROP FUNCTION IF EXISTS public.increment_uploaded_quizzes(uuid);
DROP FUNCTION IF EXISTS public.decrement_uploaded_quizzes(uuid);
CREATE FUNCTION public.increment_uploaded_quizzes(p_admin_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
CREATE FUNCTION public.decrement_uploaded_quizzes(p_admin_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;

CREATE OR REPLACE FUNCTION public.quizzes_uploaded_count_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.uploaded_by IS NOT NULL THEN
      UPDATE admin_users SET uploaded_quizzes = COALESCE(uploaded_quizzes, 0) + 1 WHERE id = NEW.uploaded_by;
    END IF;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.uploaded_by IS NOT NULL THEN
      UPDATE admin_users SET uploaded_quizzes = GREATEST(COALESCE(uploaded_quizzes, 0) - 1, 0) WHERE id = OLD.uploaded_by;
    END IF;
  ELSIF NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by THEN
    IF OLD.uploaded_by IS NOT NULL THEN
      UPDATE admin_users SET uploaded_quizzes = GREATEST(COALESCE(uploaded_quizzes, 0) - 1, 0) WHERE id = OLD.uploaded_by;
    END IF;
    IF NEW.uploaded_by IS NOT NULL THEN
      UPDATE admin_users SET uploaded_quizzes = COALESCE(uploaded_quizzes, 0) + 1 WHERE id = NEW.uploaded_by;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS quizzes_uploaded_count ON public.quizzes;
CREATE TRIGGER quizzes_uploaded_count
  AFTER INSERT OR DELETE OR UPDATE OF uploaded_by ON public.quizzes
  FOR EACH ROW EXECUTE FUNCTION public.quizzes_uploaded_count_trg();

-- One-off recount so the counter starts exact.
UPDATE public.admin_users a
   SET uploaded_quizzes = COALESCE((SELECT count(*) FROM public.quizzes z WHERE z.uploaded_by = a.id), 0);
