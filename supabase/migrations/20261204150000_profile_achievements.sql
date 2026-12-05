-- =============================================================================
-- Achievements timeline (public): one row per level reached / badge earned, with its date.
--
-- Filled by TRIGGERS on admin_users and student_profiles, so every path that moves
-- current_level / badge_ids (the record_profile_attempts RPC, admin sync, imports) is covered
-- without touching those functions. Rows are written once (UNIQUE) and never updated.
-- Existing progress is backfilled with occurred_at = NULL ("before tracking started"): we do not
-- invent dates we do not have.
-- Reads go through the API (service role) only: RLS is on and there are no policies.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.profile_achievements (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_type  text NOT NULL CHECK (owner_type IN ('admin', 'student')),
  owner_id    uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('level', 'badge')),
  ref         text NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 60),
  occurred_at timestamptz DEFAULT now(),
  UNIQUE (owner_type, owner_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS profile_achievements_owner_idx
  ON public.profile_achievements (owner_type, owner_id, occurred_at DESC NULLS LAST);
ALTER TABLE public.profile_achievements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.profile_achievements FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.profile_achievements TO service_role;

CREATE OR REPLACE FUNCTION public.record_profile_achievements() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_type text := CASE TG_TABLE_NAME WHEN 'admin_users' THEN 'admin' ELSE 'student' END;
  v_old_level integer := COALESCE(OLD.current_level, 1);
  v_new_level integer := COALESCE(NEW.current_level, 1);
  b text;
  l integer;
BEGIN
  IF v_new_level > v_old_level THEN
    FOR l IN (v_old_level + 1)..LEAST(v_new_level, v_old_level + 50) LOOP
      INSERT INTO profile_achievements (owner_type, owner_id, kind, ref)
        VALUES (v_type, NEW.id, 'level', l::text) ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;
  IF NEW.badge_ids IS DISTINCT FROM OLD.badge_ids THEN
    FOREACH b IN ARRAY COALESCE(NEW.badge_ids, '{}'::text[]) LOOP
      IF NOT (b = ANY (COALESCE(OLD.badge_ids, '{}'::text[]))) THEN
        INSERT INTO profile_achievements (owner_type, owner_id, kind, ref)
          VALUES (v_type, NEW.id, 'badge', left(b, 60)) ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_profile_achievements() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM profile_achievements
   WHERE owner_id = OLD.id AND owner_type = CASE TG_TABLE_NAME WHEN 'admin_users' THEN 'admin' ELSE 'student' END;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS admin_users_achievements ON public.admin_users;
CREATE TRIGGER admin_users_achievements AFTER UPDATE OF current_level, badge_ids ON public.admin_users
  FOR EACH ROW EXECUTE FUNCTION public.record_profile_achievements();
DROP TRIGGER IF EXISTS student_profiles_achievements ON public.student_profiles;
CREATE TRIGGER student_profiles_achievements AFTER UPDATE OF current_level, badge_ids ON public.student_profiles
  FOR EACH ROW EXECUTE FUNCTION public.record_profile_achievements();
DROP TRIGGER IF EXISTS admin_users_achievements_cleanup ON public.admin_users;
CREATE TRIGGER admin_users_achievements_cleanup AFTER DELETE ON public.admin_users
  FOR EACH ROW EXECUTE FUNCTION public.delete_profile_achievements();
DROP TRIGGER IF EXISTS student_profiles_achievements_cleanup ON public.student_profiles;
CREATE TRIGGER student_profiles_achievements_cleanup AFTER DELETE ON public.student_profiles
  FOR EACH ROW EXECUTE FUNCTION public.delete_profile_achievements();

-- Backfill: what each account already has, dated "unknown" (NULL).
INSERT INTO public.profile_achievements (owner_type, owner_id, kind, ref, occurred_at)
SELECT 'admin', a.id, 'level', g::text, NULL FROM public.admin_users a, generate_series(2, LEAST(COALESCE(a.current_level, 1), 60)) g
ON CONFLICT DO NOTHING;
INSERT INTO public.profile_achievements (owner_type, owner_id, kind, ref, occurred_at)
SELECT 'admin', a.id, 'badge', left(b, 60), NULL FROM public.admin_users a, unnest(COALESCE(a.badge_ids, '{}'::text[])) b
ON CONFLICT DO NOTHING;
INSERT INTO public.profile_achievements (owner_type, owner_id, kind, ref, occurred_at)
SELECT 'student', s.id, 'level', g::text, NULL FROM public.student_profiles s, generate_series(2, LEAST(COALESCE(s.current_level, 1), 60)) g
ON CONFLICT DO NOTHING;
INSERT INTO public.profile_achievements (owner_type, owner_id, kind, ref, occurred_at)
SELECT 'student', s.id, 'badge', left(b, 60), NULL FROM public.student_profiles s, unnest(COALESCE(s.badge_ids, '{}'::text[])) b
ON CONFLICT DO NOTHING;
