CREATE TABLE IF NOT EXISTS hosted_player_mirror_disposition (
  slot TEXT PRIMARY KEY CHECK(length(slot) = 38 AND slot LIKE 'postgres-player-v2:%'),
  observation_sha256 TEXT NOT NULL CHECK(length(observation_sha256) = 64),
  revisions TEXT NOT NULL CHECK(json_valid(revisions) AND json_array_length(revisions) BETWEEN 1 AND 96)
) WITHOUT ROWID;
