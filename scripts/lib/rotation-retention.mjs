// The witnessed refresh is a strict subset of the identity-verified 45-day cohort.
// Materialize and lock the old rows only. Concurrent writers force rollback on drift.
export const pruneSql = `
WITH witnessed AS MATERIALIZED (
 SELECT j.game_id, j.lease, j.identity_keys
 FROM catalogue_mutation.rotation_undo j JOIN public.games g ON g.id=j.game_id
 WHERE j.reverted_at IS NULL AND j.lease BETWEEN now()-interval '45 days' AND now()
 AND j.due_after->>'job'='re-enrich' AND j.due_after->>'game_id'=g.id::text
 AND j.due_after->>'failures'='0'
 AND j.identity_keys=jsonb_build_array(g.slug,g.rawg_id,g.igdb_id,g.steam_app_id)
 AND j.prior ? 'last_enriched_at'
 AND (j.prior->>'last_enriched_at')::timestamptz IS DISTINCT FROM g.last_enriched_at
 AND (j.applied->>'last_enriched_at')::timestamptz=g.last_enriched_at
 AND g.last_enriched_at BETWEEN j.lease AND now()
 AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)
), expired AS (
 SELECT o.ctid FROM catalogue_mutation.rotation_undo o
 WHERE o.lease < now()-interval '60 days' AND o.reverted_at IS NULL
 AND o.due_after->>'job'='re-enrich' AND o.due_after->>'game_id'=o.game_id::text
 AND EXISTS (SELECT FROM witnessed w WHERE w.game_id=o.game_id AND w.lease>o.lease
   AND w.identity_keys=o.identity_keys)
 ORDER BY o.lease LIMIT 500 FOR UPDATE OF o SKIP LOCKED
)
DELETE FROM catalogue_mutation.rotation_undo j USING expired e WHERE j.ctid=e.ctid
RETURNING j.lease < now()-interval '60 days' AS expired`;

export async function pruneHistory(sql) {
  return sql.begin('isolation level serializable', async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='200ms';SET LOCAL statement_timeout='1400ms';SET LOCAL transaction_timeout='4500ms'").simple();
    const rows=await tx.unsafe(pruneSql);
    if(rows.length>500 || rows.some(r=>r.expired!==true)) throw Error('Retention boundary failed');
    return rows.length;
  });
}
