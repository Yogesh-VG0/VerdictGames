import assert from "node:assert/strict";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const utc = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00(?::00)?)$/;

// Keep recovered observations when a public game is later withdrawn. Readers must
// join the admitted game inventory and observe the active visibility certificate.
export const stagedPlayerObservationSchema = `CREATE TABLE player_observation (
  id TEXT PRIMARY KEY NOT NULL,
  game_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  player_count INTEGER NOT NULL CHECK (player_count >= 0)
) WITHOUT ROWID`;

const incoming = `WITH incoming AS MATERIALIZED (
  SELECT value->>0 AS id, value->>1 AS game_id, value->>2 AS recorded_at, value->>3 AS player_count
  FROM json_each(?)
)`;
const same = "o.game_id=i.game_id AND o.recorded_at=i.recorded_at AND o.player_count=i.player_count";

export function stagePlayerObservations(observations) {
  assert.ok(Array.isArray(observations) && observations.length >= 1 && observations.length <= 128,
    "Player history batch must contain between 1 and 128 observations");
  const ids = new Set();
  const params = [JSON.stringify(observations.map(({ id, game_id, recorded_at, player_count }) => {
    assert.ok(uuid.test(id) && uuid.test(game_id) && !ids.has(id), "Invalid or duplicate player observation identity");
    assert.ok(utc.test(recorded_at) && Number.isFinite(Date.parse(recorded_at)), "An exact UTC observation timestamp is required");
    assert.ok(Number.isSafeInteger(player_count) && player_count >= 0, "Invalid player observation count");
    ids.add(id);
    return [id, game_id, recorded_at, player_count];
  }))];
  assert.ok(Buffer.byteLength(params[0]) < 24_000, "Player history batch exceeds its byte budget");

  return [
    { sql: `${incoming}
      INSERT INTO player_observation (id,game_id,recorded_at,player_count)
      SELECT id,game_id,recorded_at,player_count FROM incoming
      WHERE NOT EXISTS (
        SELECT 1 FROM incoming i LEFT JOIN game g ON g.id=i.game_id
        LEFT JOIN player_observation o ON o.id=i.id
        WHERE g.id IS NULL OR (o.id IS NOT NULL AND NOT (${same}))
      )
      ON CONFLICT(id) DO NOTHING`, params },
    { sql: `${incoming}
      SELECT COUNT(*) AS expected, COUNT(CASE WHEN ${same} THEN 1 END) AS matched,
        COUNT(CASE WHEN g.id IS NULL THEN 1 END) AS missing_games
      FROM incoming i LEFT JOIN player_observation o ON o.id=i.id LEFT JOIN game g ON g.id=i.game_id`, params },
  ];
}
