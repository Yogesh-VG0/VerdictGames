import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {maintenanceAccess} from './maintenance-access.mjs';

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
  const db=new PGlite();
  const check=()=>maintenanceAccess(async ([sql])=>(await db.query(sql)).rows);
  try {
    await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE scheduler; CREATE ROLE inherited;'+
      tables.map(name=>'CREATE TABLE '+name+'(id int); ALTER TABLE '+name+' ENABLE ROW LEVEL SECURITY;').join('')+
      'GRANT ALL ON ALL TABLES IN SCHEMA public TO scheduler,service_role,anon,authenticated; SET ROLE scheduler;');
    const initial=await check();
    assert.equal(initial.client_grants,80);
    assert.equal(initial.caller_grants,40);
    assert.equal(initial.service_grants,40);
    assert.equal(initial.protected_tables,10);
    assert.equal(initial.session_role,false);
    assert.equal(initial.can_use_client_roles,false);
    assert.equal(initial.owns_all,false);
    await db.exec('RESET ROLE; BEGIN;'+plan+' SET LOCAL ROLE scheduler;');
    assert.deepEqual(await check(),{...initial,client_grants:0,client_column_pairs:0});
    await db.exec('RESET ROLE; GRANT UPDATE ON public.gx_cache TO inherited; GRANT inherited TO anon; GRANT INSERT(id) ON public.game_sources TO authenticated; GRANT DELETE ON public.ingest_runs TO PUBLIC; SET LOCAL ROLE scheduler;');
    assert.deepEqual(await check(),{...initial,client_grants:3,client_column_pairs:2});
    await db.exec('ROLLBACK; SET ROLE scheduler');
    assert.deepEqual(await check(),initial);
  } finally { await db.close(); }
});
