-- =============================================================================
-- Per-course and per-folder published item sort preference.
-- Admins pick a sort field (name | updated_at | created_at | type) and
-- direction (asc | desc) from the folder/course "إدارة" submenu; everyone
-- viewing that course or folder sees items in that order.
-- NULL means default ordering (current upload-date / name order).
-- =============================================================================

ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS sort_by text NULL,
  ADD COLUMN IF NOT EXISTS sort_dir text NULL;

ALTER TABLE public.folders
  ADD COLUMN IF NOT EXISTS sort_by text NULL,
  ADD COLUMN IF NOT EXISTS sort_dir text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'courses_sort_by_check'
  ) THEN
    ALTER TABLE public.courses
      ADD CONSTRAINT courses_sort_by_check
      CHECK (sort_by IS NULL OR sort_by IN ('name', 'updated_at', 'created_at', 'type'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'courses_sort_dir_check'
  ) THEN
    ALTER TABLE public.courses
      ADD CONSTRAINT courses_sort_dir_check
      CHECK (sort_dir IS NULL OR sort_dir IN ('asc', 'desc'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'folders_sort_by_check'
  ) THEN
    ALTER TABLE public.folders
      ADD CONSTRAINT folders_sort_by_check
      CHECK (sort_by IS NULL OR sort_by IN ('name', 'updated_at', 'created_at', 'type'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'folders_sort_dir_check'
  ) THEN
    ALTER TABLE public.folders
      ADD CONSTRAINT folders_sort_dir_check
      CHECK (sort_dir IS NULL OR sort_dir IN ('asc', 'desc'));
  END IF;
END
$$;
