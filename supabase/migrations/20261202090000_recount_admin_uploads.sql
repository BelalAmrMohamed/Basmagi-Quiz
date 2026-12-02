-- Recount admin_users upload counters from the real tables. uploaded_quizzes
-- drifted because folder/course cascade deletes never decremented it while
-- trash restore incremented it.
UPDATE public.admin_users a
   SET uploaded_quizzes = COALESCE(q.n, 0)
  FROM (SELECT a2.id, (SELECT count(*) FROM public.quizzes z WHERE z.uploaded_by = a2.id) AS n
          FROM public.admin_users a2) q
 WHERE a.id = q.id;

UPDATE public.admin_users a
   SET uploaded_lessons = COALESCE(l.n, 0)
  FROM (SELECT a2.id, (SELECT count(*) FROM public.lessons z WHERE z.created_by = a2.id) AS n
          FROM public.admin_users a2) l
 WHERE a.id = l.id;

UPDATE public.admin_users a
   SET uploaded_notebooks = COALESCE(nb.n, 0)
  FROM (SELECT a2.id, (SELECT count(*) FROM public.notebooks z WHERE z.created_by = a2.id) AS n
          FROM public.admin_users a2) nb
 WHERE a.id = nb.id;
