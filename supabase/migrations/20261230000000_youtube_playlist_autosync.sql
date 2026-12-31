-- =============================================================================
-- Published YouTube playlists stay in step with YouTube on their own: every
-- 15 minutes pg_cron asks the `youtube` Edge Function to sync the playlists
-- that have not been checked for an hour (supabase/functions/youtube/sync.js).
-- The call needs no secret: it takes no input and is throttled per playlist.
-- Deploy the function first: supabase functions deploy youtube --no-verify-jwt
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- cron.schedule with a job name replaces an existing job of the same name.
SELECT cron.schedule(
  'youtube-playlist-sweep',
  '*/15 * * * *',
  $$
  SELECT net.http_get(
    url := 'https://esdfdzhtavraczrhxnmp.supabase.co/functions/v1/youtube?action=sweep',
    timeout_milliseconds := 60000
  );
  $$
);
