import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerRead} from '../edge/owner-read.mjs';
import {collectLibraryStats} from '../../../src/lib/services/library-statistics.mjs';

const owner='00000000-0000-4000-8000-000000000001';
const row=i=>({user_id:owner,game_id:owner.slice(0,-6)+String(i).padStart(6,'0'),
  status:i%2?'playing':'paused',hours_played:'0.1',personal_rating:[0,100,null][i%3],
  game:{genres:['Action','__proto__']}});
test('large libraries exhaust keyset pages even with a lower server limit',async()=>{
  const rows=Array.from({length:1236},(_,i)=>row(i));
  const stats=await collectLibraryStats(owner,async(after,limit)=>{
    const left=rows.filter(r=>!after||r.game_id>after);
    return {rows:left.slice(0,Math.min(131,limit)),count:left.length};
  });
  assert.deepEqual([stats.total,stats.paused,stats.playing,stats.totalHours,stats.averageRating,
    stats.genreBreakdown.Action,stats.genreBreakdown.__proto__],[1236,618,618,123.6,50,1236,1236]);
});
test('rejects truncation, changing counts, repeated keys and foreign accounts',async()=>{
  for(const next of [{rows:[],count:1},{rows:[row(2)],count:2},{rows:[row(1)],count:1},
    {rows:[{...row(2),user_id:'other'}],count:1}]){
    await assert.rejects(collectLibraryStats(owner,async after=>after?next:{rows:[row(1)],count:2}));
  }
});
test('stats fast path enforces opt-in, profile binding, exact count and no-store',async()=>{
  const origin='https://fixturetestonlyabcde.supabase.co';
  const cookie='sb-fixturetestonlyabcde-auth-token=base64-'+Buffer.from(JSON.stringify({
    expires_at:9999999999,access_token:'sample.test.only'})).toString('base64url');
  let status=200, range='0-0/1', rows=[row(1)], calls=0;
  const get=(libraryStats=true,query='')=>ownerRead({origin,publishableKey:'sb_publishable_test',
    libraryStats,send:async(url,init)=>{
      calls++;
      assert.equal(init.headers.authorization,'Bearer sample.test.only');
      const u=new URL(url);
      if(u.pathname==='/auth/v1/user')return Response.json({id:row(5).game_id});
      if(u.pathname==='/rest/v1/rpc/auth_profile_id')return Response.json(owner);
      assert.equal(u.pathname,'/rest/v1/user_games');
      assert.equal(u.searchParams.get('user_id'),'eq.'+owner);
      assert.equal(u.searchParams.get('order'),'game_id.asc');
      assert.equal(init.headers.prefer,'count=exact');
      return Response.json(rows,{status,headers:{'content-range':range}});
    }})(new Request('https://www.verdict.games/api/library/stats'+query,{headers:{cookie}}));
  assert.equal(await get(false),null);
  assert.equal(await get(true,'?owner=other'),null);
  assert.equal(calls,0);
  const response=await get();
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  assert.equal((await response.json()).data.playing,1);
  range='0-0/251';
  assert.equal(await get(),null);
  status=206;
  assert.equal(await get(),null);
  range='0-0/1';
  assert.equal((await get()).status,503);
  status=200;
  range='0-0/*';
  assert.equal((await get()).status,503);
  range='*/0'; rows=[];
  assert.equal((await (await get()).json()).data.total,0);
});
