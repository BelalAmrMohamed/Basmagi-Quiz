-- Site-wide settings edited from /control (first one: the home header's exam countdown).
-- Anyone may read (the home page works signed out); only the service role writes (api/_siteSettings.js).
CREATE TABLE IF NOT EXISTS public.site_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.site_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public can read site settings" ON public.site_settings;
CREATE POLICY "Public can read site settings" ON public.site_settings FOR SELECT TO anon, authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON public.site_settings FROM anon, authenticated;
GRANT SELECT ON public.site_settings TO anon, authenticated;

-- More named events: 'draft_open' and the per-section "was this helpful?" votes.
-- Keep the pattern in step with EVENT_RE in supabase/functions/pulse/index.ts.
CREATE OR REPLACE FUNCTION public.analytics_track_event(p_name text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.analytics_events (day, name, count)
  SELECT (now() AT TIME ZONE 'Africa/Cairo')::date, p_name, 1
  WHERE p_name ~ '^(mcp_copy|draft_open|helpful_(yes|no):how-to-(create-content|upload-content|connect-mcp|use-ai-agent):[a-z0-9]{1,12})$'
  ON CONFLICT (day, name) DO UPDATE SET count = public.analytics_events.count + 1;
$$;
REVOKE ALL ON FUNCTION public.analytics_track_event(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.analytics_track_event(text) TO service_role;
