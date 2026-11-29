-- Apply to the same primary D1 database as withdrawal-ledger.sql.
CREATE TABLE source_mutation_barrier (
  command_id TEXT PRIMARY KEY,
  intent_sha256 TEXT NOT NULL CHECK (length(intent_sha256) = 64),
  outcome TEXT CHECK (outcome IN ('committed', 'cancelled')),
  source_xid TEXT CHECK (length(source_xid) BETWEEN 1 AND 20 AND source_xid NOT GLOB '*[^0-9]*'),
  receipt_sha256 TEXT,
  deleted_games_json TEXT CHECK (json_type(deleted_games_json) = 'array' AND json_array_length(deleted_games_json) <= 100),
  reserved_at INTEGER NOT NULL DEFAULT (unixepoch()),
  automation_intent TEXT CHECK (json_type(automation_intent) = 'object' AND length(automation_intent) <= 8192),
  CHECK ((outcome IS NULL) = (receipt_sha256 IS NULL) AND (outcome IS NULL) = (source_xid IS NULL)
    AND (outcome IS NULL) = (deleted_games_json IS NULL)),
  CHECK (outcome <> 'cancelled' OR json_array_length(deleted_games_json) = 0)
);
CREATE TABLE source_deleted_game (
  game_id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL,
  command_id TEXT NOT NULL REFERENCES source_mutation_barrier(command_id)
);
DROP VIEW IF EXISTS visibility_deleted_games;
CREATE VIEW visibility_deleted_games AS SELECT game_id, slug FROM source_deleted_game;
-- Older isolated ledger installs predate the view in withdrawal-ledger.sql.
CREATE VIEW IF NOT EXISTS visibility_denied_games AS
  SELECT game_id FROM visibility_command AS c WHERE action = 'withdraw' AND source_revision IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM visibility_command AS newer
      WHERE newer.game_id = c.game_id AND newer.source_revision > c.source_revision)
  UNION SELECT game_id FROM visibility_deleted_games;
CREATE UNIQUE INDEX one_pending_source_mutation ON source_mutation_barrier ((1)) WHERE outcome IS NULL;
CREATE INDEX source_mutation_committed_xid ON source_mutation_barrier(length(source_xid) DESC, source_xid DESC)
  WHERE outcome = 'committed';
CREATE TRIGGER source_mutation_reserve_epoch AFTER INSERT ON source_mutation_barrier
BEGIN
  SELECT RAISE(ABORT, 'Source mutation must be reserved before settlement') WHERE NEW.outcome IS NOT NULL;
  UPDATE visibility_epoch SET epoch = epoch + 1 WHERE slot = 1;
END;
CREATE TRIGGER source_mutation_complete_epoch AFTER UPDATE OF outcome ON source_mutation_barrier
WHEN OLD.outcome IS NULL AND NEW.outcome IS NOT NULL
BEGIN
  INSERT INTO source_deleted_game (game_id,slug,command_id)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.slug'),NEW.command_id
    FROM json_each(NEW.deleted_games_json);
  -- A candidate assembled during the pending interval cannot reopen serving.
  UPDATE visibility_epoch SET epoch = epoch + 1 WHERE slot = 1;
END;
CREATE TRIGGER source_mutation_fence_activation BEFORE UPDATE OF active_generation ON visibility_epoch
WHEN EXISTS (SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'Unresolved source mutation');
END;
