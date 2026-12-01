-- =============================================================================
-- youtube_public: manual metadata refresh + "unavailable" flag.
--   unavailable_at       set when YouTube stopped returning the item (private/deleted); NULL = available
--   refreshed_at         last successful manual refresh
--   title_edited         an admin edited the title: refresh must not overwrite it
--   description_edited   an admin edited the description: refresh must not overwrite it
-- Grants and RLS are unchanged (table-level grants already cover new columns).
-- =============================================================================

ALTER TABLE public.youtube_public
  ADD COLUMN IF NOT EXISTS unavailable_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS refreshed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS title_edited boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS description_edited boolean NOT NULL DEFAULT false;
