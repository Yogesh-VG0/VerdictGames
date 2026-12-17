BEGIN;
SET LOCAL lock_timeout = '1s';
-- Private scheduler state already has RLS and no client grants. Keep older
-- full-enrichment timestamps intact when a compact rotation completes.
ALTER TABLE public.maintenance_item_due_state ADD COLUMN compact_at timestamptz;
COMMIT;
