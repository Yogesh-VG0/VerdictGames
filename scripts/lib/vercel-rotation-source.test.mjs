import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readRotationGuards,assertRotationGuards,bindRotationLease,ownedRotationCandidate} from './vercel-rotation-source.mjs';

function definitions(action) {
  const sql=readFileSync(new URL('../../ops/catalogue/publication/'+action+'-vercel-rotation.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
  const digest=part=>createHash('sha256').update(sql.split('$'+part+'$')[1]).digest('hex');
  assert.ok(sql.includes(digest('guard')));
  return {guard:digest('guard'),verifier:digest('check'),sql};
}

test('rotation requires the exact withdrawal verifier, trigger set, login and enabled states',()=>{
  const install=definitions('install'),restore=definitions('restore');
  assert.ok(restore.sql.includes(install.verifier));
  assert.ok(install.sql.includes(restore.verifier));
  const rows=['scoped_publication_games_membership','scoped_publication_games_update',
    'claim_game_provider_ids','refresh_explore_inputs','set_games_updated_at','steam_player_mirror_receipt','zzz_refresh_explore_classification',
    'catalogue_capture_change','catalogue_capture_game_update','dirty_projected_games_membership','dirty_projected_games_update','dirty_truncate_games']
    .map((tgname,i)=>({tgname,tgenabled:i<2?'A':i<7?'O':'D',actor:'postgres',login:'postgres',frozen:true,exclusions_match:true,guard:install.guard}));
  assertRotationGuards(rows);
  for(const patch of [{tgname:'other'},{guard:restore.guard},{actor:'authenticated'},{login:'authenticator'},{frozen:false},{tgenabled:'O'},{exclusions_match:null},{exclusions_match:false},{exclusions_match:undefined}])
    assert.throws(()=>assertRotationGuards([{...rows[0],...patch},...rows.slice(1)]));
  assert.throws(()=>assertRotationGuards(rows.slice(1)));
  assert.throws(()=>assertRotationGuards([...rows,rows[0]]));
});

test('no transaction settings on missing deployment approval or bad exclusion digest',async()=>{
  let calls=0;
  const tx=()=>{calls++};
  await bindRotationLease(tx,'a',null,{});
  await assert.rejects(bindRotationLease(tx,'a',new Date().toISOString(),{VERDICT_VERCEL_HOME_CHUNK:'wrong.js'}));
  assert.equal(calls,0);
});

test('inspect exact provider claims before spending Vercel refresh quota',()=>{
  const query=parts=>parts.join('');
  assert.equal(ownedRotationCandidate(query,false),'');
  const active=ownedRotationCandidate(query,true);
  for (const source of ['rawg','igdb','steam']) {
    assert.ok(active.includes(source+'.game_id=g.id'));
    assert.ok(active.includes(source+".source_name='"+source+"'"));
    assert.ok(active.includes(source+'.source_game_id=g.'+(source==='steam'?'steam_app':source)+'_id::text'));
    const field=source==='steam'?'steam_app_id':source+'_id';
    assert.ok(active.includes('NOT EXISTS (SELECT FROM public.games o WHERE o.'+field+'=g.'+field+' AND o.id<>g.id)'));
  }
  assert.ok(active.includes('g.steam_app_id IS NULL OR'));
  assert.ok(active.includes('NOT EXISTS (SELECT 1 FROM catalogue_mutation.scoped_withdrawal'));
});

test('both writer paths bind a scalar withdrawal digest to the ordered live set',async()=>{
  const queries=[];
  await readRotationGuards({begin:async(mode,run)=>{
    assert.equal(mode,'read only');
    return run((strings,...args)=>queries.push([strings.join('?'),args]));
  }});
  const [query,params]=queries.at(-1);
  assert.match(query,/count\(\*\)=7/);
  assert.match(query,/ORDER BY w.game_id/);
  assert.match(query,/AS exclusions_match/);
  assert.deepEqual(params,['3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d']);
});
