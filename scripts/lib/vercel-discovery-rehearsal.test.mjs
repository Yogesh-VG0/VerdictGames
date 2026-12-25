import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readDiscoveryReadiness} from './vercel-discovery-readiness.mjs';
import {confirmDiscovery,rehearseDiscovery,publishOneDiscovery,quarantineDiscovery} from './vercel-discovery-rehearsal.mjs';

const require=createRequire(import.meta.url);
const fixture=file=>readFileSync(new URL('../../ops/catalogue/publication/'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const run='00000000-0000-4000-8000-000000000031';
const withdrawn=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-00000000005'+i);

test('a busy session rejects before either operator and never commits',async()=>{
  let rolledBack=false;
  const tx={unsafe:text=>({simple:async()=>{
    assert.match(text,/pg_try_advisory_xact_lock/);
    assert.match(text,/transaction_timeout='4500ms'/);
    assert.doesNotMatch(text,/SELECT catalogue_mutation\.(materialize|accept)/);
    return [[],[],[],[],[{ready:false}],[],[]];
  }})};
  await assert.rejects(rehearseDiscovery({begin:async(mode,callback)=>{
    assert.equal(mode,'isolation level serializable');
    try { await callback(tx); } catch(e) { rolledBack=true; throw e; }
    assert.fail('commit');
  }},{run,id:run}),/lock or session unavailable/);
  assert.equal(rolledBack,true);
});

test('simple batches reject SQL fragments before sending any statements',async()=>{
  const sql={begin:(_,callback)=>callback({unsafe:()=>assert.fail('unexpected query')})};
  for(const value of ["';SELECT 1;--",run+'\n',run.slice(0,35)+"'",[run]]) {
    await assert.rejects(rehearseDiscovery(sql,{run,id:value}),/Invalid discovery UUID/);
    await assert.rejects(rehearseDiscovery(sql,{run:value,id:run}),/Invalid discovery UUID/);
  }
});

// Optional offline integration with @electric-sql/pglite 0.3.14 on NODE_PATH.
// Translate only the exact synthetic withdrawal digest to the production pin.
function client(db) {
  const query=async(parts,...values)=>{
    const text=parts.reduce((acc,part,i)=>acc+(i?'$'+i:'')+part,'');
    const {rows}=await db.query(text,values);
    if(rows[0]?.exclusions===digest(withdrawn))
      rows[0].exclusions='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d';
    return rows;
  };
  query.batches=[];
  query.unsafe=text=>({simple:async()=>{
    query.batches.push(text);
    return (await db.exec(text)).map(({rows})=>{
      if(rows[0]?.exclusions===digest(withdrawn))
        rows[0].exclusions='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d';
      return rows;
    });
  }});
  query.begin=async(mode,callback)=>{
    await db.exec('BEGIN '+mode);
    try {
      const result=await callback(query);
      assert.ok(mode.endsWith('read only') || query.canCommit,'rehearsal attempted to commit');
      await db.exec('COMMIT');
      return result;
    } catch(e) { await db.exec('ROLLBACK'); throw e; }
  };
  return query;
}

test('disposable PostgreSQL exercises both real operators, RLS, drift rejection and rollback',async t=>{
  let PGlite;
  try { ({PGlite}=require('@electric-sql/pglite')); }
  catch(e) {
    if(e.code!=='MODULE_NOT_FOUND') throw e;
    t.skip('Optional local PostgreSQL fixture requires @electric-sql/pglite');
    return;
  }
  const db=new PGlite();
  t.after(()=>db.close());
  const sql=client(db);
  const base=fixture('check-discovery-materializer.sql').split('\\ir install-discovery-materializer.sql')[0];
  await db.exec(base.slice(base.indexOf('CREATE ROLE')));
  // Replace the ID-only fixture table with the actual source predicate,
  // role grants, compact projection and synchronization trigger.
  const migration=fixture('../../../supabase/migrations/20261116101802_maintain_live_explore_inputs.sql');
  await db.exec(`DROP TRIGGER explore_fixture ON public.games;
    DROP TABLE public.explore_inputs;
    ALTER TABLE public.games ADD COLUMN review_count integer, ADD COLUMN current_players integer,
      ADD COLUMN verdict_score integer, ADD COLUMN score integer, ADD COLUMN confidence numeric,
      ADD COLUMN explore_title_key text, ADD COLUMN explore_year_suffix text,
      ADD COLUMN explore_franchise_key text, ADD COLUMN explore_developer_key text,
      ADD COLUMN explore_publisher_key text, ADD COLUMN explore_primary_safe boolean,
      ADD COLUMN explore_early_access boolean;
    ${migration.slice(migration.indexOf('CREATE FUNCTION public.explore_source_unrestricted'),
      migration.indexOf('CREATE INDEX games_explore_unclassified_idx'))}
    CREATE POLICY scoped_public_catalogue_read ON public.explore_inputs AS RESTRICTIVE FOR SELECT
      TO anon,authenticated USING (id <> '00000000-0000-4000-8000-000000000050'::uuid);`);
  await db.exec(fixture('install-discovery-materializer.sql'));
  await db.exec(fixture('upgrade-igdb-discovery-materializer.sql'));
  await db.exec(`CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid PRIMARY KEY);
    CREATE FUNCTION catalogue_mutation.software_freeze_valid() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$`);
  await db.query('INSERT INTO catalogue_mutation.scoped_withdrawal SELECT unnest($1::uuid[])',[withdrawn]);
  const mappings=[['igdb','123'],['steam','456']];
  const record={
    slug:'fixture-game',title:'Fixture Game',rawg_id:null,igdb_id:123,steam_app_id:456,
    steam_url:'https://store.steampowered.com/app/456',release_date:'2020-01-01',release_status:'released',
    is_free:false,developer:'Fixture Studio',publisher:'Fixture Studio',
    header_image:'https://images.igdb.com/igdb/image/upload/t_screenshot_big/sc123.jpg',
    cover_image:'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co123.jpg',
    description:'Game description',tags:[],genres:['Strategy'],platforms:['PC'],
  };
  const proof={record,mappings,digest:digest({mappings,record}),observedAt:new Date(Date.now()-2000).toISOString(),
    state:'qualified-private-proposal'};
  await db.query("INSERT INTO public.scheduler_runs VALUES ($1,'refresh-upcoming-snapshot','success',now(),$2)",
    [run,{qualified_identity:proof}]);
  const expected=await readDiscoveryReadiness(sql,run);
  sql.batches.length=0;
  await db.exec(fixture('../../../supabase/migrations/20261215121000_provider_claims.sql'));
  await assert.rejects(rehearseDiscovery(sql,expected),/Provider claim trigger drift/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM catalogue_mutation.discovery_release')).rows[0].n,0);
  const migrationSql=fixture('../../../supabase/migrations/20261223042500_lock_existing_provider_claims.sql');
  await db.exec(migrationSql);
  await assert.rejects(db.exec(migrationSql),/Unexpected provider claim trigger/);
  sql.batches.length=0;
  const result=await rehearseDiscovery(sql,expected);
  assert.equal(result.rolledBack,true);
  assert.equal(sql.batches.length,3);
  assert.match(sql.batches[0],/pg_try_advisory_xact_lock/);
  assert.match(sql.batches[1],/SELECT catalogue_mutation.materialize_igdb_discovery_identity/);
  assert.match(sql.batches[2],/SELECT catalogue_mutation.accept_discovery_identity/);
  sql.batches.length=0;
  await assert.rejects(rehearseDiscovery(sql,{...expected,operator:'a'.repeat(64)}),/pin drift/);
  assert.equal(sql.batches.length,1);
  await db.exec('ALTER FUNCTION public.explore_source_unrestricted() SECURITY DEFINER');
  await assert.rejects(rehearseDiscovery(sql,expected),/Explore predicate drift/);
  await db.exec('ALTER FUNCTION public.explore_source_unrestricted() SECURITY INVOKER');
  await db.exec('ALTER TABLE public.games DISABLE TRIGGER refresh_explore_inputs');
  await assert.rejects(rehearseDiscovery(sql,expected),/derived Explore row/);
  await db.exec('ALTER TABLE public.games ENABLE TRIGGER refresh_explore_inputs');
  sql.batches.length=0;
  await db.exec('CREATE POLICY leaked_inputs ON public.explore_inputs FOR SELECT TO authenticated USING (true)');
  await assert.rejects(rehearseDiscovery(sql,expected),/visibility mismatch for authenticated/);
  assert.equal(sql.batches.length,3);
  await db.exec('DROP POLICY leaked_inputs ON public.explore_inputs');
  sql.batches.length=0;
  const original=(await db.query("SELECT qual FROM pg_policies WHERE schemaname='public' AND tablename='games' AND policyname='scoped_public_catalogue_read'")).rows[0].qual;
  await db.exec('ALTER POLICY scoped_public_catalogue_read ON public.games USING (true)');
  await assert.rejects(rehearseDiscovery(sql,expected),/visibility mismatch/);
  assert.equal(sql.batches.length,2);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM catalogue_mutation.discovery_release')).rows[0].n,0);
  await db.exec(`ALTER POLICY scoped_public_catalogue_read ON public.games USING (${original})`);
  {
    sql.canCommit=true;
    const reserve=async()=>true;
    await assert.rejects(publishOneDiscovery(sql,expected,result,async()=>false),/reservation/);
    await assert.rejects(publishOneDiscovery(sql,expected,{...result,rolledBack:false},reserve));
    const {checkAdmissionPressure,reserveAdmission,acknowledgeAdmission}=await import('./storefront-admission.mjs');
    await db.exec('ALTER TABLE public.scheduler_runs ADD COLUMN started_at timestamptz DEFAULT now()');
    const source={nominal_slot:'2026-12-24T08:53:00.000Z',github_run_id:'123'};
    await db.query('UPDATE public.scheduler_runs SET metadata=metadata || $1::jsonb WHERE id=$2',[source,run]);
    sql.json=value=>JSON.stringify(value);
    const once=({generation})=>reserveAdmission(sql,run,source,proof,generation);
    assert.equal(await reserveAdmission(sql,run,source,{...proof,digest:'wrong'},result.generation),false);
    await checkAdmissionPressure(sql);
    const saved=await publishOneDiscovery(sql,expected,result,once);
    await assert.rejects(checkAdmissionPressure(sql),/Unresolved storefront reservation/);
    assert.equal(await once(result),false);
    assert.equal(await confirmDiscovery(sql,saved),true);
    await acknowledgeAdmission(sql,saved);
    await checkAdmissionPressure(sql);
    await assert.rejects(acknowledgeAdmission(sql,saved),/acknowledgement drift/);
    await assert.rejects(confirmDiscovery(sql,{...saved,snapshot:'0'.repeat(64)}),/stored evidence/);
    await assert.rejects(publishOneDiscovery(sql,expected,result,reserve));
    await assert.rejects(quarantineDiscovery(sql,{...saved,snapshot:'0'.repeat(64)}),/snapshot drift/);
    assert.equal((await db.query('SELECT count(*)::int n FROM catalogue_mutation.discovery_release WHERE published_at IS NOT NULL')).rows[0].n,1);
    await quarantineDiscovery(sql,saved);
    await assert.rejects(quarantineDiscovery(sql,saved),/snapshot drift/);
    assert.equal((await db.query('SELECT count(*)::int n FROM catalogue_mutation.discovery_release WHERE published_at IS NULL')).rows[0].n,1);
  }
  await db.exec('GRANT EXECUTE ON FUNCTION catalogue_mutation.accept_discovery_identity(uuid,uuid,text) TO anon');
  await assert.rejects(rehearseDiscovery(sql,expected),/Unqualified discovery operator/);
});
