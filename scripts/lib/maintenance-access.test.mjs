import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {maintenanceAccess,maintenanceAccessDrift} from './maintenance-access.mjs';

const plan = readFileSync(new URL('../../supabase/operations/revoke-unused-client-writes.sql',import.meta.url),'utf8');
const tables = plan.match(/public\.[a-z_]+/g);

test('access readback matches the exact plan and rejects missing tables', async () => {
  assert.equal(new Set(tables).size,10);
  await assert.rejects(maintenanceAccess(async ([sql]) => {
    for(const name of tables) assert.ok(sql.includes("'"+name.slice(7)+"'"));
    assert.doesNotMatch(sql,/\b(?:GRANT|REVOKE|SET ROLE)\b/i);
    return [{tables:9}];
  }),/Incomplete maintenance/);
});

test('effective grants include inherited, PUBLIC and surviving column rights', async t => {
  let PGlite;
  try { ({PGlite}=createRequire(import.meta.url)('@electric-sql/pglite')); }
  catch (err) {
    if(err.code!=='MODULE_NOT_FOUND') throw err;
    return t.skip('Optional disposable PostgreSQL fixture requires @electric-sql/pglite');
  }
  // Negative control reproduces the old unguarded table-only operation.
  const legacy='REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON '+tables.join(',')+' FROM anon,authenticated;';
  const db=new PGlite();
  const check=()=>maintenanceAccess(async ([sql])=>(await db.query(sql)).rows);
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE scheduler; CREATE ROLE inherited;'+
      tables.map(name=>'CREATE TABLE '+name+'(id int); ALTER TABLE '+name+' ENABLE ROW LEVEL SECURITY;').join('')+
      'GRANT ALL ON ALL TABLES IN SCHEMA public TO scheduler,service_role,anon,authenticated; SET ROLE scheduler;');
    const initial=await check();
    assert.deepEqual(maintenanceAccessDrift(initial),[]);
    for (const key of ['caller_grants','service_grants','protected_tables','client_column_pairs','direct_client_writes']) {
      assert.deepEqual(maintenanceAccessDrift({...initial,[key]:undefined}),[key]);
    }
    assert.equal(initial.client_grants,80);
    assert.equal(initial.direct_client_writes,80);
    assert.equal(initial.nonstandard_client_writes,0);
    assert.equal(initial.other_table_paths,0);
    assert.equal(initial.explicit_column_paths,0);
    // Direct writes already imply all column rights. The effective totals
    // below cannot reveal surviving ACLs or column grants lost on revoke.
    await db.exec('RESET ROLE; BEGIN; GRANT UPDATE ON public.gx_cache TO inherited; GRANT inherited TO anon; '+
      'GRANT INSERT(id) ON public.game_sources TO authenticated; GRANT DELETE ON public.ingest_runs TO PUBLIC; '+
      'GRANT UPDATE ON public.gx_cache TO anon WITH GRANT OPTION; SET LOCAL ROLE scheduler;');
    const masked=await check();
    assert.deepEqual(maintenanceAccessDrift(masked),['nonstandard_client_writes','other_table_paths','explicit_column_paths']);
    assert.deepEqual(masked,{...initial,nonstandard_client_writes:1,other_table_paths:2,explicit_column_paths:1});
    // The owner-issued column right disappears too. A table-only inverse
    // restores effective counts but cannot reproduce that original ACL.
    await db.exec('RESET ROLE; REVOKE GRANT OPTION FOR UPDATE ON public.gx_cache FROM anon;'+legacy+' SET LOCAL ROLE scheduler;');
    // PUBLIC DELETE counts once per client, plus inherited UPDATE for anon.
    assert.deepEqual(await check(),{...initial,client_grants:3,client_column_pairs:1,
      direct_client_writes:0,other_table_paths:2});
    await db.exec('RESET ROLE; GRANT INSERT,UPDATE,DELETE,TRUNCATE ON '+tables.join(',')+
      ' TO anon,authenticated; SET LOCAL ROLE scheduler;');
    assert.deepEqual(await check(),{...initial,other_table_paths:2});
    await db.exec('ROLLBACK; SET ROLE scheduler;');
    assert.deepEqual(await check(),initial);
    assert.equal(initial.caller_grants,40);
    assert.equal(initial.service_grants,40);
    assert.equal(initial.protected_tables,10);
    assert.equal(initial.session_role,false);
    assert.equal(initial.can_use_client_roles,false);
    assert.equal(initial.owns_all,false);
    await db.exec('RESET ROLE; BEGIN; GRANT UPDATE ON public.gx_cache TO inherited; GRANT inherited TO anon WITH INHERIT FALSE; SET LOCAL ROLE scheduler;');
    assert.deepEqual(await check(),{...initial,other_table_paths:1});
    await db.exec('ROLLBACK; SET ROLE scheduler;');
    for (const drift of [
      'GRANT UPDATE(id) ON public.steam_reviews TO authenticated',
      'GRANT UPDATE ON public.gx_cache TO anon WITH GRANT OPTION',
      'GRANT DELETE ON public.ingest_runs TO PUBLIC',
      'GRANT UPDATE ON public.gx_cache TO inherited; GRANT inherited TO anon WITH INHERIT FALSE',
      'REVOKE UPDATE ON public.gx_cache FROM anon',
      'REVOKE INSERT ON public.steam_reviews FROM service_role',
      'ALTER TABLE public.gx_cache DISABLE ROW LEVEL SECURITY',
      'SET LOCAL ROLE scheduler',
    ]) {
      await db.exec('RESET ROLE; BEGIN;'+drift+';');
      await assert.rejects(db.exec(plan),/Unexpected|permission denied/);
      await db.exec('ROLLBACK; SET ROLE scheduler;');
      assert.deepEqual(await check(),initial);
    }
    await db.exec('RESET ROLE; BEGIN;'+plan+' SET LOCAL ROLE scheduler;');
    assert.deepEqual(await check(),{...initial,client_grants:0,client_column_pairs:0,direct_client_writes:0});
    await db.exec('RESET ROLE; GRANT UPDATE ON public.gx_cache TO inherited; GRANT inherited TO anon; GRANT INSERT(id) ON public.game_sources TO authenticated; GRANT DELETE ON public.ingest_runs TO PUBLIC; SET LOCAL ROLE scheduler;');
    assert.deepEqual(await check(),{...initial,client_grants:3,client_column_pairs:2,direct_client_writes:0,other_table_paths:2,explicit_column_paths:1});
    await db.exec('ROLLBACK; SET ROLE scheduler');
    assert.deepEqual(await check(),initial);
  } finally { await db.close(); }
});
