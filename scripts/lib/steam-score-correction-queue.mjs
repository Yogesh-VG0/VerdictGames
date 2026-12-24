import { randomUUID } from 'node:crypto';
import { migrationDigest } from '../../ops/catalogue/publication/reconcile-current-data.mjs';
import { withCatalogueReservation } from './guarded-catalogue-write.mjs';
import { reviewedRetryIds, prepareSteamScoreCorrections, steamCorrectionEvidenceLifetime, verifyPreparedSteamCorrection } from './prepare-steam-score-corrections.mjs';

const seedPageSize = 128;
const batchLimit = 4;
const applyLimit = 5;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const reviewedCanaries = Object.freeze([
  '00275937-b1da-4905-8c03-7546b289f68e',
  '003aef55-31d9-4e54-a661-b765ca9b31dc',
  '00c6664f-1ae1-4261-809c-6f775a10bd93',
  '0170998d-c00e-46a5-92f3-351462704b4b',
  '022627ee-3c77-4978-8860-cfc5774495b4',
]);

async function bounded(tx) {
  await tx`SET LOCAL lock_timeout='250ms'`;
  await tx`SET LOCAL statement_timeout='1500ms'`;
  await tx`SET LOCAL transaction_timeout='4500ms'`;
}

export async function readSteamCorrectionSource(tx, id, { lock = false } = {}) {
  const [row] = await tx`
    SELECT g.id, g.slug, g.title, g.developer, g.steam_app_id, g.release_date::text, g.release_status,
      COALESCE(g.is_adult, false) AS is_adult, g.is_provisional, g.manual_score::double precision,
      g.steam_positive_count, g.steam_total_count, g.review_count, g.igdb_rating::double precision,
      g.rawg_metacritic::double precision, g.score, g.verdict_score, g.user_score, g.community_score,
      g.critic_score, g.confidence::double precision, g.score_source, g.updated_at::text AS source_revision,
      (SELECT count(*)::int FROM public.games o WHERE o.steam_app_id=g.steam_app_id) AS app_owner_count
    FROM public.games g WHERE g.id=${id}::uuid
    ${lock ? tx`FOR UPDATE OF g` : tx``}
  `;
  return row ?? null;
}

export async function seedSteamScoreCorrections(sql, { canariesOnly = false } = {}) {
  return sql.begin(async tx => {
    await bounded(tx);
    if (canariesOnly) {
      const queued = await tx`INSERT INTO catalogue_score_maintenance.queue (game_id)
        SELECT id FROM public.games WHERE id=ANY(${reviewedCanaries}::uuid[])
        AND is_adult IS NOT TRUE AND steam_total_count>0 AND review_count>0
        AND steam_positive_count BETWEEN 0 AND LEAST(review_count, steam_total_count)
        AND review_count<>steam_total_count ON CONFLICT DO NOTHING`;
      return { scanned: reviewedCanaries.length, queued: queued.count };
    }
    const [checkpoint] = await tx`SELECT after_id,completed FROM catalogue_score_maintenance.checkpoint
      WHERE slot=1 FOR UPDATE`;
    if (checkpoint.completed) return { scanned: 0, queued: 0 };
    const page = await tx`
      SELECT id, (is_adult IS NOT TRUE AND steam_total_count>0 AND review_count>0
        AND steam_positive_count BETWEEN 0 AND LEAST(review_count, steam_total_count)
        AND review_count<>steam_total_count) AS affected
      FROM public.games WHERE id>${checkpoint.after_id}::uuid ORDER BY id LIMIT ${seedPageSize}`;
    const ids = page.filter(row => row.affected).map(row => row.id);
    const queued = ids.length ? await tx`INSERT INTO catalogue_score_maintenance.queue (game_id)
      SELECT unnest(${ids}::uuid[]) ON CONFLICT DO NOTHING` : null;
    await tx`UPDATE catalogue_score_maintenance.checkpoint
      SET after_id=${page.at(-1)?.id ?? checkpoint.after_id}, completed=${page.length < seedPageSize} WHERE slot=1`;
    return { scanned: page.length, queued: queued?.count ?? 0 };
  });
}

async function leaseCorrection(sql, token, canariesOnly) {
  return sql.begin(async tx => {
    await bounded(tx);
    const [item] = await tx`UPDATE catalogue_score_maintenance.queue
      SET lease_id=${token}, lease_until=statement_timestamp()+interval '2 minutes', attempts=attempts+1
      WHERE game_id=(
        SELECT game_id FROM catalogue_score_maintenance.queue q
        WHERE ((status IN ('queued','unavailable') AND next_attempt_at<=statement_timestamp())
          OR (status='prepared' AND expires_at<=statement_timestamp())
          OR (status='identity-conflicted' AND attempts=1 AND next_attempt_at<=statement_timestamp()
              AND game_id=ANY(${reviewedRetryIds}::uuid[]) AND EXISTS (
                SELECT 1 FROM public.games g JOIN public.game_sources s ON s.game_id=g.id
                WHERE g.id=q.game_id AND s.source_name='steam' AND s.source_game_id=g.steam_app_id::text))
          OR (status='source-changed' AND next_attempt_at<=statement_timestamp())
            OR (status='prepared' AND EXISTS (SELECT 1 FROM public.games g WHERE g.id=q.game_id
              AND g.updated_at::text IS DISTINCT FROM q.observation->>'sourceRevision')))
        ${canariesOnly ? tx`AND game_id=ANY(${reviewedCanaries}::uuid[])` : tx``}
          AND NOT EXISTS (SELECT 1 FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=q.game_id)
          -- An independent full refresh can resolve this discrepancy before
          -- collection. Keep its audit row intact and automatically eligible
          -- if the counters diverge again. Do not consume one of four leases.
          AND NOT EXISTS (SELECT 1 FROM public.games aligned WHERE aligned.id=q.game_id
            AND aligned.steam_total_count>0 AND aligned.review_count=aligned.steam_total_count
            AND aligned.steam_positive_count BETWEEN 0 AND aligned.steam_total_count)
          AND (lease_until IS NULL OR lease_until<=statement_timestamp())
        ORDER BY CASE status WHEN 'identity-conflicted' THEN -1 WHEN 'queued' THEN 0 WHEN 'unavailable' THEN 1 ELSE 2 END, next_attempt_at, game_id
        LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING game_id`;
    if (!item) return null;
    return { ...item, source: await readSteamCorrectionSource(tx, item.game_id) };
  });
}

async function finishCorrection(sql, id, token, result) {
  return sql.begin(async tx => {
    await bounded(tx);
    const [leased] = await tx`SELECT game_id FROM catalogue_score_maintenance.queue
      WHERE game_id=${id} AND lease_id=${token} AND lease_until>statement_timestamp() FOR UPDATE`;
    if (!leased) return null;
    let status = result.status;
    let sourceRevision;
    if (status === 'prepared') {
      const current = await readSteamCorrectionSource(tx, id, { lock: true });
      if (migrationDigest(current) !== result.sourceRowSha256) status = 'source-changed';
      else sourceRevision = current.source_revision;
    }
    const evidence = status === 'prepared' ? { ...result, sourceRevision } : null;
    const expiry = evidence ? new Date(Date.parse(evidence.observation.observedAt) + steamCorrectionEvidenceLifetime) : null;
    const written = await tx`UPDATE catalogue_score_maintenance.queue
      SET status=${status}, observation=${evidence ? tx.json(evidence) : null}, expires_at=${expiry},
        next_attempt_at=statement_timestamp() + least(168, power(2,least(attempts-1,8))) * interval '1 hour',
        lease_id=NULL, lease_until=NULL
      WHERE game_id=${id} AND lease_id=${token} AND lease_until>statement_timestamp()
      RETURNING game_id`;
    return written.length === 1 ? status : null;
  });
}

export async function collectSteamScoreCorrections(sql, { hasCapacity, prepare = prepareSteamScoreCorrections,
  token = randomUUID, canStart = () => true, canariesOnly = false }) {
  const stats = { scanned: 0, prepared: 0, unavailable: 0, identityConflicted: 0, insufficientEvidence: 0,
    sourceChanged: 0, leaseLost: 0 };
  const keys = { prepared: 'prepared', unavailable: 'unavailable', 'identity-conflicted': 'identityConflicted',
    'insufficient-evidence': 'insufficientEvidence', 'source-changed': 'sourceChanged' };
  for (let i = 0; i < batchLimit && canStart() && hasCapacity(); i++) {
    const lease = token();
    const item = await leaseCorrection(sql, lease, canariesOnly);
    if (!item) break;
    stats.scanned++;
    const { source } = item;
    const eligible = source && !source.is_adult && source.steam_total_count > 0 && source.review_count > 0 &&
      source.steam_positive_count != null && source.steam_positive_count >= 0 &&
      source.steam_positive_count <= Math.min(source.review_count, source.steam_total_count) &&
      source.review_count !== source.steam_total_count;
    const result = eligible ? (await prepare([source]))[0] : { status: 'source-changed' };
    if (result.status === 'prepared') verifyPreparedSteamCorrection(source, result);
    const status = await finishCorrection(sql, item.game_id, lease, result);
    if (status) stats[keys[status]]++;
    else stats.leaseLost++;
    // A Steam outage should not fan out across the batch.
    if (result.status === 'unavailable') break;
  }
  return stats;
}

export async function readSteamScoreCorrectionProgress(sql) {
  return sql.begin('read only', async tx => {
    await bounded(tx);
    return await tx`SELECT CASE WHEN status='prepared' AND expires_at<=statement_timestamp() THEN 'expired' ELSE status END AS status,
      count(*)::int AS count FROM catalogue_score_maintenance.queue GROUP BY 1 ORDER BY 1`;
  });
}

async function buildScoreWritePlan(tx, ids) {
  await bounded(tx);
  const rows = await tx`SELECT game_id, observation FROM catalogue_score_maintenance.queue
    WHERE game_id=ANY(${ids}::uuid[]) AND status='prepared' AND lease_id IS NULL AND expires_at>statement_timestamp()
    ORDER BY game_id`;
  if (rows.length !== ids.length) throw new Error('The exact prepared Steam batch is unavailable');
  const plan = [];
  for (const row of rows) {
    const source = await readSteamCorrectionSource(tx, row.game_id);
    verifyPreparedSteamCorrection(source, row.observation);
    plan.push({ ...row, source });
  }
  return plan;
}

function reviewedBatch(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > applyLimit ||
      ids.some(id => typeof id !== 'string' || !uuid.test(id)) || new Set(ids).size !== ids.length) {
    throw new Error('Supply one to five exact reviewed game IDs');
  }
  return [...ids].sort();
}

export async function readSteamScoreWritePlan(sql, requested, verifyProjection) {
  const ids = reviewedBatch(requested);
  const plan = await sql.begin('read only', tx => buildScoreWritePlan(tx, ids));
  verifyProjection?.(plan);
  return { ids, planSha256: migrationDigest(plan) };
}

export async function applySteamScoreCorrectionBatch(sql, requested, expectedPlan, reserve = withCatalogueReservation, reservationOptions) {
  if (process.env.CATALOGUE_SOURCE_MUTATION_GUARD !== '1') throw new Error('Guarded catalogue writes are disabled');
  const { ids, planSha256 } = await readSteamScoreWritePlan(sql, requested);
  if (planSha256 !== expectedPlan) throw new Error('Reviewed Steam correction plan changed');
  return reserve('steam-score-correction', ids, { planSha256 }, async (intent, outcome) => {
    await sql.begin('isolation level serializable', async tx => {
      await bounded(tx);
      const [{ claimed }] = await tx`SELECT catalogue_mutation.claim_automation(${intent.id},${intent.actor},
        ${intent.digest},${tx.json(intent.targets)},${outcome}) AS claimed`;
      if (!claimed || outcome === 'cancelled') return;
      // The scoped source function locks and changes both rows. SERIALIZABLE
      // aborts if the source or prepared observation changed after this read.
      const plan = await buildScoreWritePlan(tx, ids);
      if (migrationDigest(plan) !== planSha256) throw new Error('Steam source or queue changed after reservation');
      for (const { game_id: id, source, observation } of plan) {
        const [{ applied }] = await tx`SELECT catalogue_mutation.apply_scoped_steam_score(${intent.id},${id},
          ${source.slug},(${source.source_revision}::text)::timestamptz,${tx.json(observation)}) AS applied`;
        if (!applied) throw new Error('The scoped score write was not confirmed');
      }
      const result = { kind: 'steam-score-correction', planSha256, games: plan.map(({ game_id: id, source, observation }) => ({
        id, slug: source.slug, appId: source.steam_app_id, prior: [source.steam_positive_count, source.steam_total_count, source.review_count],
        observedAt: observation.observation.observedAt, projection: observation.proposed,
      })) };
      const [{ saved }] = await tx`SELECT catalogue_mutation.record_result(${intent.id},${tx.json(result)}) AS saved`;
      if (!saved) throw new Error('Steam correction source receipt was not committed');
    });
  }, reservationOptions);
}
