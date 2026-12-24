import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {verifySteamDiscoveryReceipt} from './vercel-discovery-readiness.mjs';
import {migrationDigest} from '../../ops/catalogue/publication/reconcile-current-data.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const body = (file, marker) => readFileSync(new URL('../../ops/catalogue/publication/'+file,import.meta.url),'utf8')
  .replaceAll('\r\n','\n').split('$'+marker+'$')[1];
const operators = {
  materialize_igdb_discovery_identity:body('upgrade-igdb-discovery-materializer.sql','publish'),
  accept_discovery_identity:body('install-discovery-materializer.sql','accept'),
};
const claimGuard=readFileSync(new URL('../../supabase/migrations/20261223042500_lock_existing_provider_claims.sql',import.meta.url),'utf8')
  .replaceAll('\r\n','\n').split('$$')[1];
const exploreGuard=readFileSync(new URL('../../supabase/migrations/20261116101802_maintain_live_explore_inputs.sql',import.meta.url),'utf8')
  .replaceAll('\r\n','\n').split('$guard$')[1];

// The simple protocol takes no bind parameters. The only external SQL
// literals are canonical UUIDs. All other strings stay inside PostgreSQL.
function uuid(value) {
  assert.ok(typeof value==='string' && value.length===36 &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value),'Invalid discovery UUID');
  return `'${value}'::uuid`;
}

async function preflight(tx,expected) {
  const run=uuid(expected.run), id=uuid(expected.id);
  const [,,,,[scope],rows,[row]]=await tx.unsafe(`
    SET LOCAL lock_timeout='200ms';
    SET LOCAL statement_timeout='1400ms';
    SET LOCAL transaction_timeout='4500ms';
    SET LOCAL row_security=on;
    SELECT current_user='postgres' AND session_user='postgres'
      AND current_setting('transaction_isolation')='serializable'
      AND current_setting('session_replication_role')='origin'
      AND pg_try_advisory_xact_lock(1464297291,41603) AS ready;
    SELECT p.proname,p.prosrc,p.proconfig,p.prosecdef,r.rolname,r.rolcanlogin,r.rolsuper,r.rolbypassrls,
      pg_get_functiondef(p.oid) AS definition,p.proacl::text AS grants,
      has_function_privilege('postgres',p.oid,'EXECUTE') AS can_run,
      has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE')
        OR has_function_privilege('service_role',p.oid,'EXECUTE') AS api
      FROM pg_proc p JOIN pg_roles r ON p.proowner=r.oid WHERE p.oid IN (
        'catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text)'::regprocedure,
        'catalogue_mutation.accept_discovery_identity(uuid,uuid,text)'::regprocedure);
    WITH source AS (
      SELECT id,finished_at,metadata->'qualified_identity' AS proof,
        metadata->'qualified_identity'->'record' AS item
      FROM public.scheduler_runs WHERE id=${run} AND status='success' AND job_name='refresh-upcoming-snapshot'
        AND metadata->'qualified_identity'->>'state'='qualified-private-proposal'
    )
    SELECT id,finished_at,proof,now() AS clock,
      (SELECT p.prosrc FROM pg_proc p JOIN pg_trigger t ON t.tgfoid=p.oid
        WHERE p.oid='public.claim_game_provider_ids()'::regprocedure
        AND t.tgrelid='public.games'::regclass AND t.tgname='claim_game_provider_ids'
        AND t.tgenabled='O' AND t.tgdeferrable AND t.tginitdeferred
        AND NOT p.prosecdef AND p.proconfig=ARRAY['search_path=""']) AS claim_guard,
      (SELECT p.prosrc FROM pg_proc p WHERE p.oid='public.explore_source_unrestricted()'::regprocedure
        AND NOT p.prosecdef AND p.provolatile='s' AND p.proconfig=ARRAY['search_path=""']) AS explore_guard,
      ARRAY(SELECT game_id FROM catalogue_mutation.scoped_withdrawal ORDER BY game_id) AS denied,
      catalogue_mutation.software_freeze_valid() AS frozen,
      public.explore_public_content_allowed(
        ARRAY(SELECT jsonb_array_elements_text(item->'tags')),ARRAY(SELECT jsonb_array_elements_text(item->'genres')),
        item->>'description',item->>'title') AS allowed,
      (SELECT encode(sha256(convert_to('['||string_agg('"'||game_id::text||'"',',' ORDER BY game_id)||']','UTF8')),'hex')
        FROM catalogue_mutation.scoped_withdrawal) AS exclusions,
      EXISTS (SELECT FROM catalogue_mutation.discovery_release WHERE published_at IS NULL OR run_id=${run})
      OR EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal WHERE game_id=${id})
      OR EXISTS (SELECT FROM catalogue_mutation.slug_owner WHERE slug=item->>'slug' OR game_id=${id})
      OR EXISTS (SELECT FROM public.games WHERE id=${id} OR slug=item->>'slug'
        OR igdb_id=(item->>'igdb_id')::int OR steam_app_id=(item->>'steam_app_id')::int
        OR title ILIKE replace(replace(replace(item->>'title','!','!!'),'%','!%'),'_','!_') ESCAPE '!')
      OR EXISTS (SELECT FROM public.game_sources WHERE (source_name='igdb' AND source_game_id=item->>'igdb_id')
        OR (source_name='steam' AND source_game_id=item->>'steam_app_id')) AS collision
    FROM source`).simple();
  assert.ok(scope.ready,'Discovery lock or session unavailable');
  assert.equal(rows.length,2);
  for(const op of rows) {
    assert.ok(op.prosecdef && op.can_run && !op.api && !op.rolcanlogin && !op.rolsuper && !op.rolbypassrls &&
      op.rolname==='catalogue_discovery_materializer' && op.proconfig?.length===1 && op.proconfig[0]==='search_path=""' &&
      op.prosrc.replaceAll('\r\n','\n')===operators[op.proname], 'Unqualified discovery operator');
  }
  const op=rows.find(r=>r.proname==='materialize_igdb_discovery_identity');
  const operator=migrationDigest({definition:op.definition,owner:op.rolname,restricted:op.prosecdef,
    settings:op.proconfig,grants:op.grants,operator:op.can_run,api:op.api});
  assert.ok(row,'Missing hosted discovery receipt');
  assert.ok(row.claim_guard?.replaceAll('\r\n','\n')===claimGuard,'Provider claim trigger drift');
  assert.ok(row.explore_guard?.replaceAll('\r\n','\n')===exploreGuard,'Explore predicate drift');
  const {game,proposalDigest}=verifySteamDiscoveryReceipt(row,+row.clock);
  const actual={run:row.id,id:game.id,slug:game.slug,proposalDigest,operator};
  for(const key of Object.keys(actual)) assert.equal(actual[key],expected[key],'Discovery pin drift: '+key);
  assert.ok(row.frozen && row.allowed && row.collision===false && row.denied.length===7 &&
    row.exclusions==='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d',
    'Discovery collision, withdrawal or guard drift');
  return {game,row};
}

function accessQueries(id,denied) {
  const ids='ARRAY['+denied.map(uuid).join(',')+']';
  const probe=`SELECT current_user AS actor,
      (SELECT bool_and(row_security_active(relation)) FROM unnest(ARRAY['public.games'::regclass,
        'public.game_sources'::regclass,'public.explore_inputs'::regclass,'public.player_snapshots'::regclass,
        'public.mobile_store_listings'::regclass]) AS relation) AS enforced,
      (SELECT count(*)::int FROM public.games WHERE id=${id}) AS games,
      (SELECT count(*)::int FROM public.game_sources WHERE game_id=${id}) AS sources,
      public.explore_source_unrestricted() AS unrestricted,
      (SELECT count(*)::int FROM public.explore_inputs WHERE id=${id}) AS explore,
      EXISTS(SELECT FROM public.games WHERE id=ANY(${ids}))
      OR EXISTS(SELECT FROM public.game_sources WHERE game_id=ANY(${ids}))
      OR EXISTS(SELECT FROM public.explore_inputs WHERE id=ANY(${ids}))
      OR EXISTS(SELECT FROM public.player_snapshots WHERE game_id=ANY(${ids}))
      OR EXISTS(SELECT FROM public.mobile_store_listings WHERE game_id=ANY(${ids})) AS leaked;`;
  return `SET LOCAL ROLE anon; ${probe} SET LOCAL ROLE NONE;
          SET LOCAL ROLE authenticated; ${probe} SET LOCAL ROLE NONE;`;
}

function checkAccess(results,visible) {
  const [,[anon],,,[authenticated]]=results;
  for(const [actor,read] of Object.entries({anon,authenticated})) {
    // The compact table requires an unrestricted source. With RLS active
    // and SERIALIZABLE isolation both public roles must use the source path.
    assert.deepEqual({...read},{actor,enforced:true,games:+visible,sources:visible?2:0,unrestricted:false,explore:0,leaked:false},
      'Discovery visibility mismatch for '+actor);
  }
}

// Exactly three ordered PostgreSQL batches inside SERIALIZABLE. Neither
// operator is sent until all checks in the previous batch pass.
// The rehearsal entry point always rolls back.
export function rehearseDiscovery(sql, expected) {
  return executeDiscovery(sql,expected,null);
}

// Owner connection only. The operator must separately verify origin, idle
// maintenance, approval and recovery before reserving this one operation.
export async function publishOneDiscovery(sql,expected,rehearsal,reserve) {
  const {run,id,slug,proposalDigest,operator}=expected;
  const generation=hash(JSON.stringify(['vercel-discovery-rehearsal-v1',run,id,slug,proposalDigest,operator]));
  assert.deepEqual(rehearsal,{run,id,slug,proposalDigest,operator,generation,rolledBack:true,constraintsChecked:true});
  assert.equal(await reserve({...rehearsal}),true,'Missing single-use reservation');
  return executeDiscovery(sql,{run,id,slug,proposalDigest,operator},generation);
}

const fingerprint = `encode(sha256(convert_to(jsonb_build_array(to_jsonb(d),to_jsonb(g),
  (SELECT jsonb_agg(to_jsonb(s) ORDER BY source_name,source_game_id)
    FROM public.game_sources s WHERE s.game_id=g.id))::text,'UTF8')),'hex')`;

async function executeDiscovery(sql, expected,approvedGeneration) {
  const {run,id,slug,proposalDigest,operator} = expected;
  const generation=hash(JSON.stringify(['vercel-discovery-rehearsal-v1',run,id,slug,proposalDigest,operator]));
  const commit=approvedGeneration===generation;
  let proof;
  const rollback = new Error('Discovery rehearsal complete');
  try {
    await sql.begin('isolation level serializable',async tx=>{
      const {game,row}=await preflight(tx,{run,id,slug,proposalDigest,operator});
      const gameId=uuid(id), runId=uuid(run);
      const args=`${runId},${gameId},'${generation}'`;
      const probes=accessQueries(gameId,row.denied);
      const derived=`EXISTS(SELECT FROM public.explore_inputs i JOIN public.games s ON i.id=s.id
        WHERE s.id=${gameId} AND (i.slug,i.title,i.steam_app_id,i.release_date,i.release_status,i.platforms,i.genres,i.tags)
          IS NOT DISTINCT FROM (s.slug,s.title,s.steam_app_id,s.release_date,s.release_status,s.platforms,s.genres,s.tags))`;
      const [[staged],,[saved],...pending]=await tx.unsafe(`
        SELECT catalogue_mutation.materialize_igdb_discovery_identity(${args}) AS receipt;
        SET CONSTRAINTS ALL IMMEDIATE;
        SELECT g.slug,title,rawg_id,igdb_id,steam_app_id,steam_url,release_status,release_date::text,
          developer,publisher,header_image,cover_image,description,genres,tags,platforms,is_free,is_provisional,verdict_label,monetization,
          EXISTS(SELECT FROM catalogue_mutation.slug_owner WHERE game_id=g.id AND slug=g.slug) AS owns_slug,
          (SELECT jsonb_agg(jsonb_build_array(source_name,source_game_id) ORDER BY source_name)
            FROM public.game_sources WHERE game_id=g.id) AS mappings
          FROM public.games g WHERE g.id=${gameId} AND ${derived};
        ${probes}`).simple();
      const receipt=staged.receipt;
      assert.ok(receipt.run_id===run && receipt.game_id===id && receipt.slug===slug && receipt.generation===generation &&
        receipt.proposal_digest===proposalDigest && receipt.published_at===null,'Discovery receipt drift');
      assert.ok(saved,'Missing staged game or mismatched derived Explore row');
      for(const [key,value] of Object.entries(saved)) assert.deepEqual(value,
        key==='owns_slug'?true:key==='mappings'?row.proof.mappings:game[key],'Staged field drift: '+key);
      checkAccess(pending,false);
      const [[result],[accepted],...released]=await tx.unsafe(`
        SELECT catalogue_mutation.accept_discovery_identity(${args}) AS accepted;
        SELECT d.published_at IS NOT NULL AS published,d.slug,d.generation,d.proposal_digest,${fingerprint} AS snapshot,
          catalogue_mutation.software_freeze_valid() AS frozen,${derived} AS derived
          FROM catalogue_mutation.discovery_release d JOIN public.games g ON g.id=d.game_id WHERE d.run_id=${runId} AND d.game_id=${gameId};
        ${probes}`).simple();
      assert.equal(result.accepted,true);
      assert.ok(accepted?.published && accepted.frozen && accepted.derived && accepted.slug===slug && accepted.generation===generation &&
        accepted.proposal_digest===proposalDigest,'Accepted discovery receipt or guard drift');
      checkAccess(released,true);
      assert.match(accepted.snapshot,/^[a-f0-9]{64}$/);
      if(!commit) throw rollback;
      proof={run,id,slug,proposalDigest,operator,generation,snapshot:accepted.snapshot};

    });
    assert.ok(commit && proof,'Expected transaction rollback was not observed');
    return proof;
  } catch(error) {
    if(error!==rollback) throw error;
  }
  const [after]=await sql`SELECT EXISTS(SELECT FROM public.games WHERE id=${id} OR slug=${slug})
    OR EXISTS(SELECT FROM catalogue_mutation.discovery_release WHERE run_id=${run} OR game_id=${id})
    OR EXISTS(SELECT FROM catalogue_mutation.slug_owner WHERE game_id=${id} OR slug=${slug})
    OR EXISTS(SELECT FROM public.game_sources WHERE game_id=${id})
    OR EXISTS(SELECT FROM public.explore_inputs WHERE id=${id}) AS residue`;
  assert.equal(after.residue,false,'Discovery rollback not confirmed');
  return {run,id,slug,proposalDigest,operator,generation,rolledBack:true,constraintsChecked:true};
}

// Quarantine only the identical committed postimage. No deletes or changes
// to ownership, receipts, accounts, mappings or existing withdrawals.
export async function quarantineDiscovery(sql,proof) {
  const {id,run,slug,proposalDigest,generation,snapshot}=proof;
  const gameId=uuid(id);
  uuid(run);
  for(const pin of [generation,proposalDigest,snapshot]) assert.match(pin,/^[a-f0-9]{64}$/);
  await sql.begin('isolation level serializable',async tx=>{
    const [,,,[guard]]=await tx.unsafe(`
      SET LOCAL lock_timeout='200ms'; SET LOCAL statement_timeout='1400ms';
      SET LOCAL transaction_timeout='4500ms';
      SELECT current_user='postgres' AND session_user='postgres'
        AND current_setting('session_replication_role')='origin'
        AND catalogue_mutation.software_freeze_valid()
        AND pg_try_advisory_xact_lock(1464297291,41603) AS ready,
        ARRAY(SELECT game_id FROM catalogue_mutation.scoped_withdrawal ORDER BY game_id) AS denied,
        (SELECT encode(sha256(convert_to('['||string_agg('"'||game_id::text||'"',',' ORDER BY game_id)||']','UTF8')),'hex')
          FROM catalogue_mutation.scoped_withdrawal) AS exclusions`).simple();
    assert.ok(guard.ready && guard.exclusions==='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d');
    const changed=await tx`UPDATE catalogue_mutation.discovery_release SET published_at=NULL
      WHERE game_id=${id} AND run_id=${run} AND slug=${slug} AND proposal_digest=${proposalDigest}
      AND generation=${generation} AND published_at IS NOT NULL
      AND EXISTS (SELECT FROM catalogue_mutation.discovery_release d JOIN public.games g ON g.id=d.game_id
        WHERE d.run_id=${run} AND encode(sha256(convert_to(jsonb_build_array(to_jsonb(d),to_jsonb(g),
          (SELECT jsonb_agg(to_jsonb(s) ORDER BY source_name,source_game_id)
           FROM public.game_sources s WHERE s.game_id=g.id))::text,'UTF8')),'hex')=${snapshot})
      RETURNING game_id`;
    assert.equal(changed.length,1,'Quarantine snapshot drift');
    checkAccess(await tx.unsafe(accessQueries(gameId,guard.denied)).simple(),false);
  });
}

// A separate snapshot verifies the committed receipt and both API roles.
// A failed read is never a reason to repeat the write.
export async function confirmDiscovery(sql,proof) {
  const {id,run,slug,proposalDigest,generation,snapshot}=proof;
  const gameId=uuid(id),runId=uuid(run);
  return sql.begin('isolation level repeatable read read only',async tx=>{
    const [,,,[row]]=await tx.unsafe(`
      SET LOCAL lock_timeout='200ms'; SET LOCAL statement_timeout='1400ms';
      SET LOCAL transaction_timeout='4500ms';
      SELECT d.slug,d.generation,d.proposal_digest,${fingerprint} AS snapshot,
        catalogue_mutation.software_freeze_valid() AS frozen,
        ARRAY(SELECT game_id FROM catalogue_mutation.scoped_withdrawal ORDER BY game_id) AS denied,
        (SELECT encode(sha256(convert_to('['||string_agg('"'||game_id::text||'"',',' ORDER BY game_id)||']','UTF8')),'hex')
          FROM catalogue_mutation.scoped_withdrawal) AS exclusions
      FROM catalogue_mutation.discovery_release d JOIN public.games g ON g.id=d.game_id
      WHERE d.game_id=${gameId} AND d.run_id=${runId} AND d.published_at IS NOT NULL
        AND EXISTS(SELECT FROM public.explore_inputs i WHERE i.id=g.id AND i.slug=g.slug);`).simple();
    assert.ok(row?.frozen && row.slug===slug && row.generation===generation &&
      row.proposal_digest===proposalDigest && row.snapshot===snapshot && row.denied.length===7 &&
      row.exclusions==='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d',
      'Discovery stored evidence mismatch');
    checkAccess(await tx.unsafe(accessQueries(gameId,row.denied)).simple(),true);
    return true;
  });
}
