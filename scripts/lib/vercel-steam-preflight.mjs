import assert from 'node:assert/strict';
import { readSteamScoreWritePlan } from './steam-score-correction-queue.mjs';

// Planning only. No leases, approval, reservation or mutation. A writer must
// recheck ownership, withdrawals and the exact reviewed plan at commit.
export async function readVercelSteamPreflight(sql, ids, env = process.env) {
  const excluded = (env.VERDICT_DISCOVERY_EXCLUSIONS ?? '').split(',').sort();
  assert.ok(excluded.length === 7 && new Set(excluded).size === 7 &&
    !excluded.some(id => ids?.includes(id)), 'Invalid Steam exclusion scope');

  // Use one snapshot for the queue, score inputs and independent mapping checks.
  // The queue planner owns batch size, ID validation, timeouts and the digest.
  const snapshot = {
    begin(mode, read) {
      assert.equal(mode, 'read only');
      return sql.begin('isolation level repeatable read read only', async tx => {
        const plan = await read(tx);
        // The configured digest alone cannot detect a withdrawal elsewhere in
        // the live catalogue. Check the entire ledger in the same snapshot.
        const owners = await tx`SELECT g.id, s.game_id AS steam_owner,
            (SELECT jsonb_agg(w.game_id ORDER BY w.game_id)
               FROM catalogue_mutation.scoped_withdrawal w) AS live_exclusions,
            EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id) AS withdrawn,
            g.is_refreshing, g.is_adult
          FROM public.games g
          JOIN public.game_sources s ON s.source_name='steam' AND s.source_game_id=g.steam_app_id::text
          WHERE g.id=ANY(${plan.map(row => row.game_id)}::uuid[])
            AND encode(sha256(convert_to(${JSON.stringify(excluded)}::text,'UTF8')),'hex')
              ='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d'`;
        assert.equal(owners.length, plan.length, 'Incomplete Steam claims or changed exclusions');
        for (const { game_id, source, observation } of plan) {
          const owner = owners.find(row => row.id === game_id);
          assert.deepEqual(owner?.live_exclusions, excluded, 'Live Steam exclusion scope changed');
          assert.ok(source.id === game_id && owner?.steam_owner === game_id &&
            owner.withdrawn === false && owner.is_refreshing === false && owner.is_adult === false &&
            observation.sourceRevision === source.source_revision &&
            source.steam_app_id > 0 && source.review_count > 0 && source.steam_total_count > 0 &&
            source.steam_total_count !== source.review_count &&
            Number.isSafeInteger(source.steam_positive_count) && source.steam_positive_count >= 0 &&
            source.steam_positive_count <= Math.min(source.review_count, source.steam_total_count),
          'Steam correction is withdrawn, unowned, busy, stale or outside the discrepancy queue');
        }
        return plan;
      });
    },
  };
  return readSteamScoreWritePlan(snapshot, ids);
}
