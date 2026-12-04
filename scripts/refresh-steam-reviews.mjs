import { connectDb, closeDb } from './lib/db-connect.mjs';
import { acquireLock, releaseLock, startRun, finishRun, isInfrastructureDbError } from './lib/scheduler-logger.mjs';
import { fetchSteamReviews } from '../src/lib/external/steam-reviews-api.mjs';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const integer = value => Math.max(0, Math.trunc(Number(value) || 0));
const timestamp = value => Number.isFinite(value) ? new Date(value * 1000).toISOString() : null;
const REVIEW_COLUMNS = [
  'steam_app_id', 'language', 'voted_up', 'review_text', 'playtime_at_review', 'playtime_forever',
  'author_steam_id', 'author_playtime_forever', 'authored_at', 'updated_at', 'votes_up', 'votes_funny',
  'weighted_vote_score', 'steam_purchase', 'received_for_free', 'fetched_at',
];

async function shortReviewTransaction(tx) {
  await tx`SET LOCAL lock_timeout = '250ms'`;
  await tx`SET LOCAL statement_timeout = '1200ms'`;
  await tx`SET LOCAL transaction_timeout = '4500ms'`;
}

export async function refreshReviewBatch(sql, { limit = 50, pauseMs = 1000, hosted = false } = {}) {
  const cap = hosted ? 1 : Math.max(1, Math.min(1000, limit));
  const select = tx => tx`
    SELECT g.id, g.steam_app_id FROM public.games g
    LEFT JOIN public.steam_review_refresh_state s ON s.game_id = g.id
    WHERE g.steam_app_id > 0 AND (s.next_attempt_at IS NULL OR s.next_attempt_at <= now())
    ORDER BY s.last_success_at ASC NULLS FIRST, g.trending DESC, g.review_count DESC
    LIMIT ${cap}
  `;
  const games = hosted ? await sql.begin('read only', async tx => {
    await shortReviewTransaction(tx);
    const seed = createHash('sha256').update(process.env.AUTOMATIC_SLOT ?? new Date().toISOString()).digest('hex');
    const after = `${seed.slice(0, 8)}-${seed.slice(8, 12)}-${seed.slice(12, 16)}-${seed.slice(16, 20)}-${seed.slice(20, 32)}`;
    // Limit the primary-key walk before the join and due-state filter.
    // A sparse page defers to the next rotating slot.
    await tx`SET LOCAL ROLE anon`;
    const candidates = await tx`SELECT id, slug, steam_app_id FROM public.games
      WHERE id >= ${after}::uuid ORDER BY id LIMIT 32`;
    await tx`RESET ROLE`;
    const eligible = candidates.filter(game => game.steam_app_id > 0);
    if (!eligible.length) return [];
    const waiting = await tx`SELECT game_id FROM public.steam_review_refresh_state
      WHERE game_id=ANY(${eligible.map(game => game.id)}::uuid[]) AND next_attempt_at>now()`;
    const deferred = new Set(waiting.map(row => row.game_id));
    return eligible.filter(game => !deferred.has(game.id)).slice(0, 1);
  }) : await select(sql);
  const stats = { scanned: 0, refreshed: 0, failed: 0, deletedReviews: 0, writtenReviews: 0, failureReasons: {} };
  for (const game of games) {
    stats.scanned++;
    try {
      const payload = await fetchSteamReviews(game.steam_app_id, { languages: ['english'], limit: 21 });
      const fetchedAt = new Date().toISOString();
      const seen = new Set();
      const reviews = payload.reviews.filter(r => {
        if (typeof r?.recommendationid !== 'string' || !r.recommendationid || typeof r.review !== 'string') {
          throw new Error('Steam returned a review without a valid identity or text');
        }
        if (!r.review.trim() || seen.has(r.recommendationid)) return false;
        seen.add(r.recommendationid);
        return true;
      })
        .map(r => ({ game_id: game.id, steam_app_id: game.steam_app_id, recommendation_id: r.recommendationid,
          language: r.language || 'english', voted_up: Boolean(r.voted_up), review_text: r.review.trim(),
          playtime_at_review: integer(r.author?.playtime_at_review), playtime_forever: integer(r.author?.playtime_forever),
          author_steam_id: r.author?.steamid ?? null, author_playtime_forever: integer(r.author?.playtime_forever),
          authored_at: timestamp(r.timestamp_created), updated_at: timestamp(r.timestamp_updated),
          votes_up: integer(r.votes_up), votes_funny: integer(r.votes_funny), weighted_vote_score: Number(r.weighted_vote_score) || 0,
          steam_purchase: Boolean(r.steam_purchase), received_for_free: Boolean(r.received_for_free), fetched_at: fetchedAt }));
      if (!reviews.length && payload.query_summary?.total_reviews > 0) {
        throw new Error('Steam returned an empty review set with a positive review count');
      }
      // Keep retained review IDs and creation times. fetched_at records the
      // latest successful observation even when the retained text is unchanged.
      const persisted = await sql.begin(async tx => {
        if (hosted) {
          await shortReviewTransaction(tx);
          const [sameGame] = await tx`SELECT id FROM public.games WHERE id = ${game.id}
            AND steam_app_id = ${game.steam_app_id} FOR SHARE`;
          if (!sameGame) return null;
          await tx`SET LOCAL ROLE anon`;
          const [visible] = await tx`SELECT id FROM public.games WHERE id=${game.id} AND NOT is_adult`;
          await tx`RESET ROLE`;
          if (!visible) return null;
        }
        const removed = await tx`DELETE FROM public.steam_reviews
          WHERE game_id = ${game.id} AND recommendation_id <> ALL(${reviews.map(review => review.recommendation_id)}::text[])`;
        const retained = reviews.length ? await tx`INSERT INTO public.steam_reviews ${tx(reviews, 'game_id', 'recommendation_id', ...REVIEW_COLUMNS)}
          ON CONFLICT (game_id, recommendation_id) DO UPDATE
          SET (${tx(REVIEW_COLUMNS)}) = (${tx(REVIEW_COLUMNS.map(column => `excluded.${column}`))})` : null;
        await tx`INSERT INTO public.steam_review_refresh_state (game_id, attempted_at, next_attempt_at, last_success_at, failures)
          VALUES (${game.id}, now(), now() + interval '72 hours', now(), 0)
          ON CONFLICT (game_id) DO UPDATE SET attempted_at = now(), next_attempt_at = now() + interval '72 hours', last_success_at = now(), failures = 0`;
        return { deleted: removed.count, written: retained?.count ?? 0 };
      });
      if (!persisted) continue;
      stats.deletedReviews += persisted.deleted;
      stats.writtenReviews += persisted.written;
      stats.refreshed++;
      if (hosted) stats.lastRefresh = { slug: game.slug, fetchedAt };
    } catch (error) {
      // Do not issue another database write to record a capacity failure.
      // Leave the durable refresh marker and last good snapshot unchanged.
      if (isInfrastructureDbError(error)) throw error;
      stats.failed++;
      const reason = error.steamReviewReason ?? (error.name === 'TimeoutError' ? 'timeout' : 'processing_error');
      stats.failureReasons[reason] = (stats.failureReasons[reason] ?? 0) + 1;
      const malformed = ['missing_envelope','invalid_summary','missing_reviews','zero_summary_without_reviews','invalid_json','non_json'].includes(reason);
      const baseDelayHours = malformed ? 72 : 1;
      const defer = tx => tx`INSERT INTO public.steam_review_refresh_state (game_id, attempted_at, next_attempt_at, failures)
        VALUES (${game.id}, now(), now() + ${baseDelayHours} * interval '1 hour', 1)
        ON CONFLICT (game_id) DO UPDATE SET attempted_at = now(), failures = steam_review_refresh_state.failures + 1,
          next_attempt_at = now() + least(336, ${baseDelayHours} * power(2, least(steam_review_refresh_state.failures, 5))) * interval '1 hour'`;
      if (hosted) await sql.begin(async tx => { await shortReviewTransaction(tx); await defer(tx); });
      else await defer(sql);
      console.warn(`Steam review refresh failed (${stats.failed}, ${reason})`);
      // A provider outage must not fan out across hundreds of games.
      if (!malformed || stats.failed >= 3) break;
    }
    if (pauseMs) await new Promise(resolve => setTimeout(resolve, pauseMs));
  }
  return stats;
}

async function main() {
  const sql = connectDb('refresh-steam-reviews');
  let locked = false;
  let run;
  try {
    locked = await acquireLock(sql, 'refresh-steam-reviews');
    if (!locked) return;
    run = await startRun(sql, 'refresh-steam-reviews');
    const limitArg = process.argv.find(arg => arg.startsWith('--limit='));
    const requestedLimit = limitArg ? integer(limitArg.split('=')[1]) : integer(process.env.STEAM_REVIEW_LIMIT || 25);
    const hosted = process.argv.includes('--hosted-bounded');
    const stats = await refreshReviewBatch(sql, { limit: Math.max(1, Math.min(25, requestedLimit)), hosted });
    const error = stats.failed ? `${stats.failed} Steam refreshes failed; remaining work deferred` : null;
    await finishRun(sql, run.id, { rows_scanned: stats.scanned, rows_updated: stats.refreshed, error_message: error,
      outcome: hosted && !error && !stats.refreshed ? 'deferred' : undefined, metadata: stats, strict: hosted });
    console.log(JSON.stringify(stats));
    if (error) process.exitCode = 1;
  } catch (error) {
    if (run) await finishRun(sql, run.id, { error_message: error.message });
    throw error;
  } finally {
    if (locked) await releaseLock(sql, 'refresh-steam-reviews');
    await closeDb(sql, 'refresh-steam-reviews');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
