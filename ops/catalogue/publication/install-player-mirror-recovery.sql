CREATE TABLE IF NOT EXISTS hosted_player_mirror_retry (
  revision TEXT PRIMARY KEY CHECK(length(revision) BETWEEN 1 AND 19 AND revision NOT GLOB '*[^0-9]*'),
  slot TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('baseUnresolved','missingD1Identity')),
  next_attempt_ms INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  resolved TEXT CHECK(resolved IN ('baseCovered','newerOverlay','overlayMatch')),
  replay TEXT CHECK(replay IS NULL OR (json_valid(replay) AND json_array_length(replay)=8)),
  CHECK((resolved IS NULL) = (replay IS NULL))
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS player_mirror_retry_due
ON hosted_player_mirror_retry(next_attempt_ms, revision) WHERE resolved IS NULL;
