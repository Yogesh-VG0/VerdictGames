import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readDiscoveryReadiness} from './vercel-discovery-readiness.mjs';
import {rehearseDiscovery} from './vercel-discovery-rehearsal.mjs';

const require=createRequire(import.meta.url);
const fixture=file=>readFileSync(new URL('../../ops/catalogue/publication/'+file,import.meta.url),'utf8').replaceAll('\r\n','\n');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const run='00000000-0000-4000-8000-000000000031';
const withdrawn=Array.from({length:7},(_,i)=>'00000000-0000-4000-8000-00000000005'+i);

test('a busy session rejects before either operator and never commits',async()=>{
  let rolledBack=false;
  const tx=async parts=>{
    assert.match(parts.join(''),/pg_try_advisory_xact_lock/);
    return [{ready:false}];
  };
  tx.unsafe=()=>({simple:async()=>{}});
  await assert.rejects(rehearseDiscovery({begin:async(mode,callback)=>{
    assert.equal(mode,'isolation level serializable');
    try { await callback(tx); } catch(e) { rolledBack=true; throw e; }
    assert.fail('commit');
  }},{run}),/lock or session unavailable/);
  assert.equal(rolledBack,true);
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
  query.unsafe=text=>({simple:()=>db.exec(text)});
  query.begin=async(mode,callback)=>{
    await db.exec('BEGIN '+mode);
    try {
      const result=await callback(query);
      assert.ok(mode.endsWith('read only'),'rehearsal attempted to commit');
      return result;
    } finally { await db.exec('ROLLBACK'); }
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
  const result=await rehearseDiscovery(sql,expected);
  assert.equal(result.rolledBack,true);
  await assert.rejects(rehearseDiscovery(sql,{...expected,operator:'a'.repeat(64)}),/pin drift/);
  await db.exec('ALTER POLICY scoped_public_catalogue_read ON public.games USING (true)');
  await assert.rejects(rehearseDiscovery(sql,expected),/visibility mismatch/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM catalogue_mutation.discovery_release')).rows[0].n,0);
  await db.exec('GRANT EXECUTE ON FUNCTION catalogue_mutation.accept_discovery_identity(uuid,uuid,text) TO anon');
  await assert.rejects(rehearseDiscovery(sql,expected),/Unqualified discovery operator/);
});
