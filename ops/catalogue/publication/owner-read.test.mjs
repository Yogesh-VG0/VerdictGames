import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerRead} from '../edge/owner-read.mjs';
import {rowDigest} from '../edge/owner-evidence.mjs';

const origin='https://fixturetestonlyabcde.supabase.co';
const id='00000000-0000-4000-8000-000000000001',other=id.slice(0,-1)+'2';
const key='sb-fixturetestonlyabcde-auth-token';
const session=(expires_at=9999999999)=>key+'=base64-'+Buffer.from(JSON.stringify({
  expires_at,access_token:'sample.test.only',user:{id:other},role:'admin'
})).toString('base64url');
function setup({owner=id,auth=200,count=0,game}={}){
  const paths=[];
  const read=ownerRead({origin,publishableKey:'sb_publishable_test',columns:'id',
    project:list=>({id:list.id}),send:async (url,init)=>{
      const {origin:host,pathname,searchParams}=new URL(url);
      assert.equal(host,origin);
      assert.equal(init.redirect,'manual');
      assert.equal(init.cache,'no-store');
      assert.equal(init.headers.authorization,'Bearer sample.test.only');
      paths.push(pathname);
      if(pathname==='/auth/v1/user')return Response.json({id},{status:auth});
      if(pathname==='/rest/v1/rpc/auth_profile_id')return Response.json(id);
      assert.equal(searchParams.get('owner_id'),'eq.'+id);
      const entries=game?[{id,game_id:id,position:1,game}]:[];
      return Response.json([{id,slug:'example',owner_id:owner,membership:[{count}],entries}]);
    }});
  return {paths,get:(cookie=session(),method='GET')=>read(new Request(
    'https://www.verdict.games/api/lists/example?scope=mine',{headers:{cookie},method}))};
}
test('unverified identity, mixed cookie chunks and sessions requiring refresh cannot select an owner',async()=>{
  const {get,paths}=setup();
  for(const value of ['',session(1),session()+'; '+session(),session()+'; '+key+'.0=chunk'])
    assert.equal(await get(value),null);
  assert.equal(paths.length,0);
  const response=await get();
  assert.equal(response.status,200);
  assert.equal(paths.length,3);
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  assert.equal((await get(session(),'HEAD')).status,204);
});
test('fail closed on upstream faults or inconsistent response, delegate refresh and oversized collections',async()=>{
  for(const input of [{auth:503},{auth:302},{owner:other},{count:1,game:{id:other}}]){
    const response=await setup(input).get();
    assert.equal(response.status,503);
    assert.ok(!(await response.text()).includes(id));
  }
  for(const input of [{auth:401},{count:41}])assert.equal(await setup(input).get(),null);
});
test('digest binds every live public field and ignores top-level key order',async()=>{
  assert.equal(await rowDigest({id,tags:['a']}),await rowDigest({tags:['a'],id}));
  for(const value of [{id:other},{id,tags:[]},{id,tags:['a'],is_adult:true}])
    assert.notEqual(await rowDigest({id,tags:['a']}),await rowDigest(value));
});
