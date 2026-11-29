-- Optional initial sitemap bootstrap when full catalogue capture is unsafe.
-- Apply after capture schema and retention guards, before either consumer starts.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

DO $scope$
DECLARE dataset text;
BEGIN
  IF EXISTS (SELECT FROM catalogue_source.cloudflare_ack)
    OR EXISTS (SELECT FROM public.gx_cache WHERE feed_key IN ('seo:sitemap:checkpoint:v2', 'seo:sitemap:published:v2'))
  THEN RAISE EXCEPTION 'This operation is only valid before the initial bootstrap';
  END IF;

  FOR dataset IN SELECT rel.relname FROM pg_catalog.pg_trigger trigger_row
      JOIN pg_catalog.pg_class rel ON rel.oid = trigger_row.tgrelid
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid = rel.relnamespace
      WHERE namespace.nspname = 'public' AND trigger_row.tgname = 'catalogue_capture_change'
        AND trigger_row.tgfoid = 'catalogue_source.capture_change()'::regprocedure
  LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER catalogue_capture_change', dataset);
    IF dataset NOT IN ('games', 'lists', 'profiles') THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER catalogue_reject_truncate', dataset);
    END IF;
  END LOOP;
END;
$scope$;

-- No authoritative H0 may be taken from a sitemap-only source.
REVOKE EXECUTE ON FUNCTION catalogue_source.read_publication_head() FROM catalogue_projection_reader;
REVOKE EXECUTE ON FUNCTION catalogue_source.read_changes(bigint,bigint,integer) FROM catalogue_projection_reader;
UPDATE catalogue_source.retention_policy SET requires_cloudflare = false WHERE singleton;

CREATE TRIGGER sitemap_capture_membership AFTER INSERT OR DELETE ON public.games
  FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id');
CREATE TRIGGER sitemap_capture_edit AFTER UPDATE ON public.games FOR EACH ROW
  WHEN ((OLD.id, OLD.slug, OLD.title, OLD.developer, nullif(OLD.cover_image, '') IS NOT NULL, OLD.tags, OLD.genres, OLD.description)
    IS DISTINCT FROM
    (NEW.id, NEW.slug, NEW.title, NEW.developer, nullif(NEW.cover_image, '') IS NOT NULL, NEW.tags, NEW.genres, NEW.description))
  EXECUTE FUNCTION catalogue_source.capture_change('id');

CREATE TRIGGER sitemap_capture_membership AFTER INSERT OR DELETE ON public.lists
  FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id');
CREATE TRIGGER sitemap_capture_edit AFTER UPDATE ON public.lists FOR EACH ROW
  WHEN ((OLD.is_public OR NEW.is_public) AND
    (OLD.id, OLD.slug, OLD.is_public) IS DISTINCT FROM (NEW.id, NEW.slug, NEW.is_public))
  EXECUTE FUNCTION catalogue_source.capture_change('id');

CREATE TRIGGER sitemap_capture_membership AFTER INSERT OR DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id');
CREATE TRIGGER sitemap_capture_edit AFTER UPDATE ON public.profiles FOR EACH ROW
  WHEN ((OLD.id, OLD.username) IS DISTINCT FROM (NEW.id, NEW.username))
  EXECUTE FUNCTION catalogue_source.capture_change('id');
COMMIT;
