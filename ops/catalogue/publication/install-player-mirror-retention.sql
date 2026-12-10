BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL createrole_self_grant = 'set';

CREATE ROLE catalogue_player_mirror_pruner NOLOGIN NOINHERIT;
CREATE ROLE catalogue_player_mirror_retention_executor NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA catalogue_player_mirror TO catalogue_player_mirror_pruner, catalogue_player_mirror_retention_executor;
GRANT SELECT, DELETE ON catalogue_player_mirror.outbox TO catalogue_player_mirror_retention_executor;
GRANT SELECT ON catalogue_player_mirror.committed_observations TO catalogue_player_mirror_retention_executor;

CREATE FUNCTION catalogue_player_mirror.prune_exact_replays(p_replays jsonb, p_through bigint, p_recovery_point timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE removed integer;
BEGIN
  IF jsonb_typeof(p_replays) IS DISTINCT FROM 'array' OR jsonb_array_length(p_replays) NOT BETWEEN 1 AND 96
    OR p_through IS NULL OR p_through < 1 OR p_recovery_point IS NULL OR p_recovery_point > statement_timestamp() THEN
    RAISE EXCEPTION 'Invalid archived player receipt scope';
  END IF;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(1361935219, 808157205) THEN
    RAISE EXCEPTION 'Player observation receipt is busy' USING ERRCODE = '55P03';
  END IF;

  DELETE FROM catalogue_player_mirror.outbox o
  USING jsonb_array_elements(p_replays) item, catalogue_player_mirror.committed_observations source
  WHERE o.revision=(item.value->>6)::bigint AND o.revision<=p_through AND source.revision=o.revision
    AND source.current_mapping AND o.game_id=(item.value->>0)::uuid AND o.slug=item.value->>1
    AND o.app_id=(item.value->>2)::int AND o.players=(item.value->>5)::int
    AND date_trunc('milliseconds',o.observed_at)=(item.value->>4)::timestamptz
    AND date_trunc('milliseconds',o.captured_at)=(item.value->>7)::timestamptz
    AND o.captured_at<=p_recovery_point AND o.captured_at<=statement_timestamp()-interval '7 days';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;
REVOKE ALL ON FUNCTION catalogue_player_mirror.prune_exact_replays(jsonb,bigint,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, catalogue_publisher_probe;
GRANT CREATE ON SCHEMA catalogue_player_mirror TO catalogue_player_mirror_retention_executor;
ALTER FUNCTION catalogue_player_mirror.prune_exact_replays(jsonb,bigint,timestamptz)
  OWNER TO catalogue_player_mirror_retention_executor;
REVOKE CREATE ON SCHEMA catalogue_player_mirror FROM catalogue_player_mirror_retention_executor;
GRANT EXECUTE ON FUNCTION catalogue_player_mirror.prune_exact_replays(jsonb,bigint,timestamptz)
  TO catalogue_player_mirror_pruner;
DO $$ BEGIN
  EXECUTE format('REVOKE catalogue_player_mirror_retention_executor, catalogue_player_mirror_pruner FROM %I', current_user);
END $$;
COMMIT;
