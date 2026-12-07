import { randomUUID } from 'node:crypto';
import { migrationDigest } from '../../ops/catalogue/publication/reconcile-current-data.mjs';
import { prepareSteamScoreCorrections, steamCorrectionEvidenceLifetime, verifyPreparedSteamCorrection } from './prepare-steam-score-corrections.mjs';

const seedPageSize = 128;
const batchLimit = 4;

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

export async function seedSteamScoreCorrections(sql) {
  return sql.begin(async tx => {
    await bounded(tx);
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

async function leaseCorrection(sql, token) {
  return sql.begin(async tx => {
    await bounded(tx);
    const [item] = await tx`UPDATE catalogue_score_maintenance.queue
      SET lease_id=${token}, lease_until=statement_timestamp()+interval '2 minutes', attempts=attempts+1
      WHERE game_id=(
        SELECT game_id FROM catalogue_score_maintenance.queue
        WHERE ((status IN ('queued','unavailable') AND next_attempt_at<=statement_timestamp())
          OR (status='prepared' AND expires_at<=statement_timestamp()))
          AND (lease_until IS NULL OR lease_until<=statement_timestamp())
        ORDER BY CASE status WHEN 'queued' THEN 0 WHEN 'unavailable' THEN 1 ELSE 2 END, next_attempt_at, game_id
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
    if (status === 'prepared') {
      const current = await readSteamCorrectionSource(tx, id, { lock: true });
      if (migrationDigest(current) !== result.sourceRowSha256) status = 'source-changed';
    }
    const evidence = status === 'prepared' ? result : null;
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
  token = randomUUID, canStart = () => true }) {
  const stats = { scanned: 0, prepared: 0, unavailable: 0, identityConflicted: 0, insufficientEvidence: 0,
    sourceChanged: 0, leaseLost: 0 };
  const keys = { prepared: 'prepared', unavailable: 'unavailable', 'identity-conflicted': 'identityConflicted',
    'insufficient-evidence': 'insufficientEvidence', 'source-changed': 'sourceChanged' };
  for (let i = 0; i < batchLimit && canStart() && hasCapacity(); i++) {
    const lease = token();
    const item = await leaseCorrection(sql, lease);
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
