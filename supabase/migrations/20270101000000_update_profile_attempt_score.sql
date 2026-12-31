-- Updates an existing quiz attempt's score & points after an essay is re-graded with AI.
-- Only ever adds non-negative extra points so total_quizzes and activity_heatmap stay exact
-- and total_points / current_level stay consistent with /result, /profile, /@handle, and leaderboard.
CREATE OR REPLACE FUNCTION public.update_profile_attempt_score(
  p_owner_type text,
  p_owner_id uuid,
  p_attempt_id text,
  p_score integer,
  p_total integer,
  p_percentage integer,
  p_points_earned integer
)
RETURNS TABLE (total_points integer, total_quizzes integer, total_badges integer, current_level integer, updated boolean, delta_points integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_pts integer;
  v_new_pts integer;
  v_delta integer := 0;
BEGIN
  IF p_owner_type NOT IN ('admin', 'student') THEN
    RAISE EXCEPTION 'invalid owner type';
  END IF;

  SELECT points_earned INTO v_old_pts
    FROM profile_attempts
   WHERE owner_type = p_owner_type AND owner_id = p_owner_id AND attempt_id = p_attempt_id
   FOR UPDATE;

  IF NOT FOUND THEN
    IF p_owner_type = 'student' THEN
      RETURN QUERY SELECT s.total_points, s.total_quizzes, s.total_badges, s.current_level, false, 0
                     FROM student_profiles s WHERE s.id = p_owner_id;
    ELSE
      RETURN QUERY SELECT COALESCE(s.total_points, 0), COALESCE(s.passed_quizzes, 0), COALESCE(cardinality(s.badge_ids), 0), COALESCE(s.current_level, 1), false, 0
                     FROM admin_users s WHERE s.id = p_owner_id;
    END IF;
    RETURN;
  END IF;

  v_new_pts := GREATEST(v_old_pts, GREATEST(0, p_points_earned));
  v_delta := v_new_pts - v_old_pts;

  UPDATE profile_attempts SET
    score = p_score,
    total = p_total,
    percentage = p_percentage,
    points_earned = v_new_pts
   WHERE owner_type = p_owner_type AND owner_id = p_owner_id AND attempt_id = p_attempt_id;

  IF p_owner_type = 'student' THEN
    UPDATE student_profiles s SET
      total_points = s.total_points + v_delta,
      profile_updated_at = now()
    WHERE s.id = p_owner_id;
    UPDATE student_profiles s SET
      current_level = GREATEST(1, floor(sqrt(s.total_points / 100.0))::integer)
    WHERE s.id = p_owner_id;
    RETURN QUERY SELECT s.total_points, s.total_quizzes, s.total_badges, s.current_level, true, v_delta
                   FROM student_profiles s WHERE s.id = p_owner_id;
  ELSE
    UPDATE admin_users s SET
      total_points = COALESCE(s.total_points, 0) + v_delta,
      profile_updated_at = now()
    WHERE s.id = p_owner_id;
    UPDATE admin_users s SET
      current_level = GREATEST(1, floor(sqrt(COALESCE(s.total_points, 0) / 100.0))::integer)
    WHERE s.id = p_owner_id;
    RETURN QUERY SELECT COALESCE(s.total_points, 0), COALESCE(s.passed_quizzes, 0), COALESCE(cardinality(s.badge_ids), 0), COALESCE(s.current_level, 1), true, v_delta
                   FROM admin_users s WHERE s.id = p_owner_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.update_profile_attempt_score(text, uuid, text, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_profile_attempt_score(text, uuid, text, integer, integer, integer, integer) TO service_role;
