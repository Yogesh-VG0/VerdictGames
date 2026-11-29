CREATE TABLE visibility_epoch (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  epoch INTEGER NOT NULL CHECK (epoch >= 0),
  active_generation TEXT
);
INSERT INTO visibility_epoch VALUES (1, 0, NULL);

CREATE TABLE visibility_command (
  command_id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('withdraw', 'restore')),
  expected_revision INTEGER NOT NULL CHECK (expected_revision > 0),
  source_revision INTEGER UNIQUE CHECK (source_revision > expected_revision)
);
CREATE UNIQUE INDEX one_pending_visibility_command_per_game
  ON visibility_command(game_id) WHERE source_revision IS NULL;
CREATE INDEX pending_visibility_cursor
  ON visibility_command(command_id) WHERE source_revision IS NULL;
CREATE INDEX visibility_per_game_revision ON visibility_command(game_id, source_revision DESC);

-- The source mutation migration replaces this empty view with its tombstones.
CREATE VIEW visibility_deleted_games AS
  SELECT CAST(NULL AS TEXT) AS game_id, CAST(NULL AS TEXT) AS slug WHERE 0;
CREATE VIEW visibility_denied_games AS
  SELECT game_id FROM visibility_command AS c WHERE action = 'withdraw' AND source_revision IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM visibility_command AS newer
      WHERE newer.game_id = c.game_id AND newer.source_revision > c.source_revision)
  UNION SELECT game_id FROM visibility_deleted_games;

-- Reserving any visibility change makes the previous certificate unusable
-- immediately, including requests for materialized pages with embedded results.
CREATE TRIGGER visibility_close_gate AFTER INSERT ON visibility_command
BEGIN
  UPDATE visibility_epoch SET epoch = epoch + 1 WHERE slot = 1;
END;

CREATE TABLE visibility_certificate (
  generation TEXT PRIMARY KEY,
  manifest_sha256 TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch >= 0)
);
