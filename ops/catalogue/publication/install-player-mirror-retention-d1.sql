CREATE TABLE IF NOT EXISTS hosted_player_mirror_retention (
  id INTEGER PRIMARY KEY CHECK(id=1),
  last_slot TEXT NOT NULL CHECK(length(last_slot)=38 AND last_slot LIKE 'postgres-player-v2:%'),
  disposition_sha256 TEXT NOT NULL CHECK(length(disposition_sha256)=64),
  archive_sha256 TEXT NOT NULL CHECK(length(archive_sha256)=64)
);
