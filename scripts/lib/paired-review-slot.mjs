import { isFreshSlot } from '../../ops/maintenance-cron/slots.mjs';
import { identityIndex, reviewNextRawg, reviewQueue } from './admission-reconciliation.mjs';
import { readRotationGuards, assertRotationGuards } from './vercel-rotation-source.mjs';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';

export function pairedReviewEnabled(env, slot, limit, capacity, now) {
  return env.VERDICT_PAIRED_MAPPING_REVIEW === 'evidence-v1' &&
    env.CATALOGUE_BUDGET_JOB === 'refresh-upcoming-snapshot' && limit === 20 &&
    env.GITHUB_REPOSITORY === 'Yogesh-VG0/VerdictGames' &&
    env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    env.CATALOGUE_ROTATION_CLAIMED === 'true' && env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'true' &&
    /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) && !!env.VERDICT_VERCEL_HOME_CHUNK &&
    env.CATALOGUE_VERCEL_ROTATION === env.GITHUB_SHA+':'+env.VERDICT_VERCEL_HOME_CHUNK &&
    /T(02|08|14|20):53:00[.]000Z$/.test(slot) &&
    env.AUTOMATIC_SLOT === slot && isFreshSlot(slot,now) && isFreshSlot(slot,now+30000) &&
    capacity('https://api.rawg.io',3);
}

function snapshot(sql,read) {
  return sql.begin('isolation level repeatable read read only',async tx=>{
    await tx`SET LOCAL lock_timeout='100ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    return read(tx);
  });
}

// Admission, publication, provenance and present ownership are separate gates.
// Keep history in the existing scheduler receipt. No provider I/O in a transaction.
async function publishedPairs(tx) {
  const rows=await tx`
      SELECT g.id,g.title,g.developer,g.platforms,g.release_date::text,g.release_status,
        g.updated_at::text,g.created_at::text,g.is_adult,g.tags,g.genres,g.description,
        g.rawg_id,g.igdb_id,g.steam_app_id,
        (SELECT jsonb_agg(jsonb_build_object('game_id',c.game_id,'source_name',c.source_name,
          'source_game_id',c.source_game_id)) FROM public.game_sources c WHERE c.game_id=g.id
          AND c.source_name IN ('steam','igdb','rawg')) AS claims
      FROM catalogue_mutation.discovery_release d
      JOIN public.scheduler_runs r ON r.id=d.run_id
      JOIN public.games g ON g.id=d.game_id AND g.slug=d.slug
      WHERE d.published_at IS NOT NULL AND r.status='success' AND r.job_name='refresh-upcoming-snapshot'
        AND r.metadata->>'storefront_confirmation'=d.generation
        AND r.metadata->>'storefront_reservation'=d.generation
        AND r.metadata#>>'{identity_attempt,lane}'='igdb-storefront'
        AND r.metadata#>>'{qualified_identity,state}'='qualified-private-proposal'
        AND r.metadata#>'{qualified_identity,record}' @> jsonb_build_object(
          'title',g.title,'slug',g.slug,'developer',g.developer,'release_date',g.release_date,
          'igdb_id',g.igdb_id,'steam_app_id',g.steam_app_id,'rawg_id',NULL,'release_status','released')
        AND g.rawg_id IS NULL AND g.igdb_id>0 AND g.steam_app_id>0
        AND g.is_adult IS FALSE AND g.explore_primary_safe IS TRUE AND g.release_status='released'
        AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal WHERE game_id=g.id)
        AND NOT EXISTS (SELECT FROM public.games o WHERE o.id<>g.id AND
          (o.steam_app_id=g.steam_app_id OR o.igdb_id=g.igdb_id))
        AND NOT EXISTS (SELECT FROM public.game_sources o WHERE o.game_id<>g.id AND
          ((o.source_name='steam' AND o.source_game_id=g.steam_app_id::text) OR
           (o.source_name='igdb' AND o.source_game_id=g.igdb_id::text)))
      ORDER BY g.created_at,g.id LIMIT 513`;
  if (rows.length>512) throw Error('Paired review scope needs requalification');
  return rows;
}

export async function pairedReviewInputs(sql) {
  return snapshot(sql,async tx=>{
    const rows=await publishedPairs(tx);
    const history = await tx`
      SELECT DISTINCT ON (metadata#>>'{paired_review,id}') metadata->'paired_review' AS receipt
      FROM public.scheduler_runs WHERE job_name='refresh-upcoming-snapshot'
        AND status='success' AND metadata#>>'{paired_review,id}' IS NOT NULL
      ORDER BY metadata#>>'{paired_review,id}',finished_at DESC LIMIT 513`;
    if (history.length>512) throw Error('Paired review history needs requalification');
    return {rows,receipts:history.map(r=>r.receipt)};
  });
}

export async function reviewPublishedPair(sql,read,now=Date.now()) {
  assertRotationGuards(await readRotationGuards(sql));
  const {rows,receipts}=await pairedReviewInputs(sql);
  const {games,index}=pairedIndex(rows);
  index.rawgTaken = id=>snapshot(sql,tx=>rawgTaken(tx,id));
  const result=await reviewNextRawg({games,index,receipts,now,read,budget:3});
  return confirmPublishedPair(sql,result);
}

function pairedIndex(rows) {
  const games=rows.map(g=>({...g,steam_app_id:Number(g.steam_app_id),igdb_id:Number(g.igdb_id),
    withdrawn:false,policyHold:!isPublicContentAllowed(g),baseConfirmed:true}));
  const index=identityIndex(games,rows.flatMap(g=>g.claims ?? []));
  return {games,index};
}

async function rawgTaken(tx,id) {
  const [row]=await tx`SELECT EXISTS(SELECT FROM public.games WHERE rawg_id=${id})
    OR EXISTS(SELECT FROM public.game_sources WHERE source_name='rawg'
      AND source_game_id=${String(id)}) AS taken`;
  return row?.taken !== false;
}

// Provider reads can race publication and ownership changes. Revalidate
// candidates only, from one fresh snapshot with no provider traffic. The
// evidence remains advisory and must be checked again at any future write.
export async function confirmPublishedPair(sql,result) {
  if (result?.status!=='candidate-for-review') return result;
  return snapshot(sql,async tx=>{
    const {games,index}=pairedIndex(await publishedPairs(tx));
    const item=reviewQueue(games,index,[],result.at).find(x=>x.game.id===result.id);
    if (item && item.version===result.version && item.game.updated_at===result.revision &&
        item.game.igdb_id===result.igdbId && item.game.steam_app_id===result.steamAppId &&
        Number.isSafeInteger(result.rawgId) && result.rawgId>0 && result.rawgId<=2147483647 &&
        !await rawgTaken(tx,result.rawgId)) return result;
    const {id,version,at,revision,reads}=result;
    return {id,version,at,revision,reads,status:'snapshot-changed',fullRefresh:false};
  });
}
