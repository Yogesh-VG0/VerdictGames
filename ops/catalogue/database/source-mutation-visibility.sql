-- Upgrade the existing visibility ledger before enabling the source bridge.
ALTER TABLE source_mutation_barrier ADD COLUMN hidden_games_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_type(hidden_games_json) = 'array' AND json_array_length(hidden_games_json) <= 100
    AND (outcome IS 'committed' OR json_array_length(hidden_games_json) = 0));

CREATE TABLE source_hidden_game (
  game_id TEXT PRIMARY KEY NOT NULL,
  command_id TEXT NOT NULL REFERENCES source_mutation_barrier(command_id)
);

DROP VIEW visibility_denied_games;
CREATE VIEW visibility_denied_games AS
  SELECT game_id FROM visibility_command AS c WHERE action = 'withdraw' AND source_revision IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM visibility_command AS newer
      WHERE newer.game_id = c.game_id AND newer.source_revision > c.source_revision)
  UNION SELECT game_id FROM visibility_deleted_games
  UNION SELECT game_id FROM source_hidden_game;

CREATE TRIGGER source_mutation_record_hidden AFTER UPDATE OF outcome ON source_mutation_barrier
WHEN OLD.outcome IS NULL AND NEW.outcome = 'committed'
BEGIN
  INSERT INTO source_hidden_game (game_id,command_id)
    SELECT value,NEW.command_id FROM json_each(NEW.hidden_games_json)
    WHERE 1 ON CONFLICT(game_id) DO NOTHING;
END;
