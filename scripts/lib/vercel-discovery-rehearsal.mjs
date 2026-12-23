import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readDiscoveryReadiness, verifySteamDiscoveryReceipt} from './vercel-discovery-readiness.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const body = (file, marker) => readFileSync(new URL('../../ops/catalogue/publication/'+file,import.meta.url),'utf8')
  .replaceAll('\r\n','\n').split('$'+marker+'$')[1];
const operators = {
  materialize_igdb_discovery_identity:body('upgrade-igdb-discovery-materializer.sql','publish'),
  accept_discovery_identity:body('install-discovery-materializer.sql','accept'),
};

async function checkOperators(tx) {
  const rows = await tx`SELECT p.proname,p.prosrc,p.proconfig,p.prosecdef,r.rolname,r.rolcanlogin,r.rolsuper,r.rolbypassrls,
    has_function_privilege('postgres',p.oid,'EXECUTE') AS can_run,
    has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE')
      OR has_function_privilege('service_role',p.oid,'EXECUTE') AS api
    FROM pg_proc p JOIN pg_roles r ON p.proowner=r.oid WHERE p.oid IN (
      'catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text)'::regprocedure,
      'catalogue_mutation.accept_discovery_identity(uuid,uuid,text)'::regprocedure)`;
  assert.equal(rows.length,2);
  for(const row of rows) {
    assert.ok(row.prosecdef && row.can_run && !row.api && !row.rolcanlogin && !row.rolsuper && !row.rolbypassrls &&
      row.rolname==='catalogue_discovery_materializer' && row.proconfig?.length===1 && row.proconfig[0]==='search_path=""' &&
      row.prosrc.replaceAll('\r\n','\n')===operators[row.proname], 'Unqualified discovery operator');
  }
}

async function checkAccess(tx,id,denied,visible) {
  for(const role of ['anon','authenticated']) {
    if(role==='anon') await tx`SET LOCAL ROLE anon`;
    else await tx`SET LOCAL ROLE authenticated`;
    const [read] = await tx`SELECT current_user AS actor,
      (SELECT bool_and(row_security_active(relation)) FROM unnest(ARRAY['public.games'::regclass,
        'public.game_sources'::regclass,'public.explore_inputs'::regclass,'public.player_snapshots'::regclass,
        'public.mobile_store_listings'::regclass]) AS relation) AS enforced,
      (SELECT count(*)::int FROM public.games WHERE id=${id}) AS games,
      (SELECT count(*)::int FROM public.game_sources WHERE game_id=${id}) AS sources,
      (SELECT count(*)::int FROM public.explore_inputs WHERE id=${id}) AS explore,
      EXISTS(SELECT FROM public.games WHERE id=ANY(${denied}::uuid[]))
      OR EXISTS(SELECT FROM public.game_sources WHERE game_id=ANY(${denied}::uuid[]))
      OR EXISTS(SELECT FROM public.explore_inputs WHERE id=ANY(${denied}::uuid[]))
      OR EXISTS(SELECT FROM public.player_snapshots WHERE game_id=ANY(${denied}::uuid[]))
      OR EXISTS(SELECT FROM public.mobile_store_listings WHERE game_id=ANY(${denied}::uuid[])) AS leaked`;
    await tx`SET LOCAL ROLE NONE`;
    assert.deepEqual({...read},{actor:role,enforced:true,games:+visible,sources:visible?2:0,explore:+visible,leaked:false},
      'Discovery visibility mismatch for '+role);
  }
}

// No commit mode. Use only after external origin, maintenance and recovery
// checks. The connection must be an unwrapped postgres.js client.
export async function rehearseDiscovery(sql, expected) {
  const {run,id,slug,proposalDigest,operator} = expected;
  const generation=hash(JSON.stringify(['vercel-discovery-rehearsal-v1',run,id,slug,proposalDigest,operator]));
  const rollback = new Error('Discovery rehearsal complete');
  try {
    await sql.begin('isolation level serializable',async tx=>{
      await tx.unsafe("SET LOCAL lock_timeout='200ms'; SET LOCAL statement_timeout='1400ms'; SET LOCAL transaction_timeout='4500ms'; SET LOCAL row_security=on").simple();
      const [scope]=await tx`SELECT current_user='postgres' AND session_user='postgres'
        AND current_setting('transaction_isolation')='serializable'
        AND current_setting('session_replication_role')='origin'
        AND pg_try_advisory_xact_lock(1464297291,41603) AS ready`;
      assert.ok(scope.ready,'Discovery lock or session unavailable');
      await checkOperators(tx);
      // Reuse all receipt, exclusion digest, collision and freeze checks in
      // this transaction, without opening another connection or a savepoint.
      const actual=await readDiscoveryReadiness({begin:(_,read)=>read(tx)},run);
      for(const key of ['run','id','slug','proposalDigest','operator']) assert.equal(actual[key],expected[key],'Discovery pin drift: '+key);
      const [row]=await tx`SELECT id,finished_at,metadata->'qualified_identity' AS proof,
        ARRAY(SELECT game_id FROM catalogue_mutation.scoped_withdrawal ORDER BY game_id) AS denied
        FROM public.scheduler_runs WHERE id=${run}`;
      assert.equal(row.denied.length,7);
      const {game}=verifySteamDiscoveryReceipt(row,+actual.checkedAt);
      const [staged]=await tx`SELECT catalogue_mutation.materialize_igdb_discovery_identity(
        ${run}::uuid,${id}::uuid,${generation}) AS receipt`;
      const receipt=staged.receipt;
      assert.ok(receipt.run_id===run && receipt.game_id===id && receipt.slug===slug && receipt.generation===generation &&
        receipt.proposal_digest===proposalDigest && receipt.published_at===null,'Discovery receipt drift');
      const [saved]=await tx`SELECT slug,title,rawg_id,igdb_id,steam_app_id,steam_url,release_status,release_date::text,
        developer,publisher,header_image,cover_image,description,genres,tags,platforms,is_free,is_provisional,verdict_label,monetization,
        EXISTS(SELECT FROM catalogue_mutation.slug_owner WHERE game_id=${id} AND slug=${slug}) AS owns_slug,
        (SELECT jsonb_agg(jsonb_build_array(source_name,source_game_id) ORDER BY source_name)
          FROM public.game_sources WHERE game_id=${id}) AS mappings
        FROM public.games WHERE id=${id}`;
      assert.ok(saved,'Missing staged game');
      for(const [key,value] of Object.entries(saved)) assert.deepEqual(value,
        key==='owns_slug'?true:key==='mappings'?row.proof.mappings:game[key],'Staged field drift: '+key);
      await checkAccess(tx,id,row.denied,false);
      const [result]=await tx`SELECT catalogue_mutation.accept_discovery_identity(
        ${run}::uuid,${id}::uuid,${generation}) AS accepted`;
      assert.equal(result.accepted,true);
      const [accepted]=await tx`SELECT published_at IS NOT NULL AS published,
        catalogue_mutation.software_freeze_valid() AS frozen
        FROM catalogue_mutation.discovery_release WHERE run_id=${run} AND game_id=${id}
        AND slug=${slug} AND generation=${generation} AND proposal_digest=${proposalDigest}`;
      assert.ok(accepted?.published && accepted.frozen,'Accepted discovery receipt or guard drift');
      await checkAccess(tx,id,row.denied,true);
      throw rollback;
    });
    throw Error('Expected transaction rollback was not observed');
  } catch(error) {
    if(error!==rollback) throw error;
  }
  const [after]=await sql`SELECT EXISTS(SELECT FROM public.games WHERE id=${id} OR slug=${slug})
    OR EXISTS(SELECT FROM catalogue_mutation.discovery_release WHERE run_id=${run} OR game_id=${id})
    OR EXISTS(SELECT FROM catalogue_mutation.slug_owner WHERE game_id=${id} OR slug=${slug})
    OR EXISTS(SELECT FROM public.game_sources WHERE game_id=${id})
    OR EXISTS(SELECT FROM public.explore_inputs WHERE id=${id}) AS residue`;
  assert.equal(after.residue,false,'Discovery rollback not confirmed');
  return {run,id,slug,proposalDigest,operator,generation,rolledBack:true};
}
