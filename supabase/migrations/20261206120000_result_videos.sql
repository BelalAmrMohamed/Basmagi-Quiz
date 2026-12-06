-- Result-page videos: themed clips shown after a quiz, picked by the score band.
--
-- Managed from /control by developers only (API, service_role). Anyone can READ enabled rows
-- (the result page works for signed-out users). Files live in the public `result-videos` bucket;
-- there is NO storage insert policy, so only signed upload URLs issued by the admin API can write.
-- Every upload is also reserved in the storage guard (storage_reserve) so the global cap applies.
--
-- Files are compressed in the browser BEFORE upload (see the plan). The bucket limit below is the
-- hard server-side backstop: 6 MB per file, 512 KB per poster.

CREATE TABLE IF NOT EXISTS public.result_videos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  theme        text NOT NULL CHECK (theme IN ('quran', 'dawah', 'meme_positive', 'meme_negative')),
  title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  credit       text CHECK (credit IS NULL OR char_length(credit) <= 200),
  video_path   text NOT NULL UNIQUE,
  poster_path  text,
  size_bytes   bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 6291456),
  duration_sec numeric(6, 2) CHECK (duration_sec IS NULL OR duration_sec BETWEEN 0 AND 60),
  min_pct      smallint NOT NULL DEFAULT 0   CHECK (min_pct BETWEEN 0 AND 100),
  max_pct      smallint NOT NULL DEFAULT 100 CHECK (max_pct BETWEEN 0 AND 100),
  enabled      boolean NOT NULL DEFAULT true,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (min_pct <= max_pct)
);

CREATE INDEX IF NOT EXISTS result_videos_enabled_band_idx
  ON public.result_videos (min_pct, max_pct) WHERE enabled;

ALTER TABLE public.result_videos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read enabled result videos" ON public.result_videos;
CREATE POLICY "Public can read enabled result videos"
  ON public.result_videos FOR SELECT
  TO anon, authenticated
  USING (enabled = true);

-- Writes: service_role only (it bypasses RLS); no insert/update/delete policy for anyone else.
REVOKE INSERT, UPDATE, DELETE ON public.result_videos FROM anon, authenticated;

COMMENT ON TABLE public.result_videos IS
  'Themed videos for the result page. Chosen client-side by score band (min_pct..max_pct) and theme; '
  'managed from /control (developers only) through /api/admin actions.';

-- Public-read bucket; only the service role / signed upload URLs can write.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('result-videos', 'result-videos', true, 6291456,
        ARRAY['video/mp4', 'video/webm', 'image/webp', 'image/jpeg'])
ON CONFLICT (id) DO UPDATE
  SET public = true,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- The "delete unused files" cleanup (storage_orphans) must not treat these files as unused:
-- a file is referenced while a result_videos row points at its video or poster.
CREATE OR REPLACE FUNCTION public.storage_orphans()
RETURNS TABLE (bucket text, path text, size bigint, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.bucket, o.path, o.size, o.created_at FROM public.storage_objects o
  WHERE o.bucket <> 'draft-assets'
    AND o.created_at < now() - interval '1 hour'
    AND NOT EXISTS (SELECT 1 FROM public.quizzes   x WHERE x::text LIKE '%' || o.path || '%')
    AND NOT EXISTS (SELECT 1 FROM public.lessons   x WHERE x::text LIKE '%' || o.path || '%')
    AND NOT EXISTS (SELECT 1 FROM public.notebooks x WHERE x::text LIKE '%' || o.path || '%')
    AND NOT EXISTS (SELECT 1 FROM public.trash_items x WHERE x::text LIKE '%' || o.path || '%')
    AND NOT EXISTS (SELECT 1 FROM public.result_videos r
                    WHERE o.bucket = 'result-videos' AND (r.video_path = o.path OR r.poster_path = o.path))
  ORDER BY o.created_at;
$$;
GRANT EXECUTE ON FUNCTION public.storage_orphans() TO service_role;
