BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

GRANT DELETE ON public.reviews TO authenticated;

CREATE POLICY "Users delete own reviews" ON public.reviews
  FOR DELETE TO authenticated
  USING (profile_id = (SELECT public.auth_profile_id()));

COMMIT;
