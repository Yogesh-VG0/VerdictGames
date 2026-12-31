import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { selectDiscoveryIdentity } from '../../ops/catalogue/publication/hosted-discovery-release.mjs';
import { readIgdbDiscoveryOperator } from '../../ops/catalogue/publication/prepare-discovery-release.mjs';

// PostgreSQL jsonb normalizes property order. Reconstruct the producer's exact
// serialization before validating its digest. Unknown record shapes defer.
const keys = ('slug title rawg_id igdb_id steam_app_id steam_url release_date release_status is_free ' +
  'developer publisher header_image cover_image description tags genres platforms').split(' ');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function verifySteamDiscoveryReceipt(row, now) {
  const { record, mappings, observedAt } = row.proof;
  const store = record.console_store;
  const shape = store ? keys.slice(0,-4).concat('platforms','description','tags','genres','console_store') : keys;
  assert.deepEqual(Object.keys(record).sort(), [...shape].sort());
  const original = Object.fromEntries(shape.map(key => [key, record[key]]));
  if (store) {
    const order=['provider','id','url','releaseDate','platform'];
    assert.deepEqual(Object.keys(store).sort(), [...order].sort());
    original.console_store=Object.fromEntries(order.map(key=>[key,store[key]]));
  }
  assert.equal(row.proof.digest, digest({ mappings, record: original }), 'Discovery record drift');
  const observed = Date.parse(observedAt);
  assert.ok(observed <= +row.finished_at && now >= +row.finished_at && now - observed < 86400000,
    'Stale discovery receipt');
  const identity = selectDiscoveryIdentity([row],now);
  const day=new Date(observed).toISOString().slice(0,10);
  const official = store ? store.provider==='nintendo' && store.releaseDate===record.release_date &&
    record.platforms.length===1 && record.platforms[0]===store.platform && record.steam_app_id===null :
    [identity.game.steam_url, identity.game.steam_url.slice(0,-1)].includes(record.steam_url) && record.platforms.includes('PC');
  assert.ok(identity.provider==='igdb' && official && (record.release_status==='released'
    ? record.release_date<=day : record.release_status==='upcoming' && record.release_date>day),'Unconfirmed Steam release');
  return identity;
}

// Readiness only. A mutation must recheck the receipt and source in its own
// serializable transaction, and has separate approval and recovery gates.
export async function readDiscoveryReadiness(sql, run) {
  return sql.begin('isolation level repeatable read read only', async tx => {
    const [, [row], operator] = await Promise.all([
      tx.unsafe("SET LOCAL lock_timeout='200ms'; SET LOCAL statement_timeout='1400ms'; SET LOCAL transaction_timeout='4500ms'").simple(),
      tx`SELECT id,finished_at,metadata->'qualified_identity' AS proof,now() AS clock
      FROM public.scheduler_runs WHERE id=${run} AND status='success' AND job_name='refresh-upcoming-snapshot'
      AND metadata->'qualified_identity'->>'state'='qualified-private-proposal'`,
      readIgdbDiscoveryOperator(tx),
    ]);
    assert.ok(row, 'Missing hosted discovery receipt');
    const {game, proposalDigest} = verifySteamDiscoveryReceipt(row,+row.clock);
    const store=row.proof.record.console_store;
    assert.ok(operator, 'Unqualified IGDB operator');
    const [guard] = await tx`SELECT catalogue_mutation.software_freeze_valid() AS frozen,
      public.explore_public_content_allowed(${game.tags}::text[],${game.genres}::text[],${game.description},${game.title}) AS allowed,
      (SELECT encode(sha256(convert_to('['||string_agg('"'||game_id::text||'"',',' ORDER BY game_id)||']','UTF8')),'hex')
        FROM catalogue_mutation.scoped_withdrawal) AS exclusions,
      EXISTS (SELECT FROM catalogue_mutation.discovery_release WHERE published_at IS NULL OR run_id=${run})
      OR EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal WHERE game_id=${game.id})
      OR EXISTS (SELECT FROM catalogue_mutation.slug_owner WHERE slug=${game.slug})
      OR EXISTS (SELECT FROM public.games WHERE id=${game.id} OR slug=${game.slug}
        OR igdb_id=${game.igdb_id} OR steam_app_id=${game.steam_app_id} OR title ILIKE ${game.title.replace(/[\\%_]/g, '\\$&')})
      OR EXISTS (SELECT FROM public.game_sources WHERE (source_name='igdb' AND source_game_id=${String(game.igdb_id)})
        OR (source_name='steam' AND source_game_id=${String(game.steam_app_id)})
        OR (source_name='nintendo' AND source_game_id=${store?.id??null})) AS collision`;
    assert.ok(guard.frozen && guard.allowed && guard.collision === false &&
      guard.exclusions === '3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d',
    'Discovery collision, withdrawal or guard drift');
    return {run, id:game.id, slug:game.slug, proposalDigest, operator, checkedAt:row.clock};
  });
}
