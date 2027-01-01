// Cross-provider scores stay untouched. Missing counts are unknown, not zero.
export function ratingObservation(game, expectedId, times) {
  if (!Number.isSafeInteger(expectedId) || expectedId <= 0 || game?.id !== expectedId) return;
  const counts = {};
  for (const [field, value] of [['igdb_rating_count', game.rating_count], ['igdb_critic_count', game.aggregated_rating_count]]) {
    if (Number.isSafeInteger(value) && value >= 0 && value <= 2147483647) counts[field] = value;
  }
  const playtime = times?.get(expectedId);
  if (Object.keys(counts).length || playtime) return { source: expectedId, ...counts, ...(playtime && {playtime}) };
}

// Reuse private discovery storage. Only the verified owner gets this evidence.
// A re-match cannot inherit counts from the previous identity.
export async function saveRatingObservation(sql, id, observation) {
  if (!observation) return;
  await sql`INSERT INTO public.discovery_groups AS d(key,payload)
    SELECT 'rating:' || g.id::text, ${sql.json(observation)}::jsonb
    FROM public.games g
    WHERE g.id=${id} AND g.igdb_id=${observation.source} AND g.is_adult IS FALSE
      AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)
    ON CONFLICT (key) DO UPDATE SET
      payload=CASE WHEN d.payload->'source'=excluded.payload->'source'
        THEN d.payload || excluded.payload ELSE excluded.payload END,
      saved_at=now()
    WHERE NOT (d.payload @> excluded.payload)`;
}
