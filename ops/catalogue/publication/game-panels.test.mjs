import assert from 'node:assert/strict';
import test from 'node:test';
import {gamePanels} from '../edge/game-panels.mjs';

const paths=['editorial','reviews','steam-reviews','achievements','system-requirements','related','news'];
function fixture({before=200,after=200,related=200}={}){
  const calls=[];
  const probe=async r=>{
    assert.equal(r.method,'HEAD');
    assert.equal(r.headers.has('cookie'),false);
    const slug=new URL(r.url).pathname;
    const status=slug==='/game/peer'?related:calls.length?after:before;
    calls.push(slug);
    return new Response(null,{status});
  };
  const handlers=Object.fromEntries(paths.map(k=>[k,async(r,{params})=>{
    assert.equal(r.headers.has('cookie'),false);
    assert.equal((await params).slug,'title');
    calls.push(k);
    return Response.json({success:true,data:k==='related'?[{slug:'peer'}]:r.nextUrl.search});
  }]));
  const serve=gamePanels(probe,handlers,{fetch(){calls.push('app');return new Response('private')}});
  return {calls,get:(path,headers)=>serve.fetch(new Request('https://www.verdict.games/api/games/title/'+path,{headers}))};
}
test('game panel reads use public handlers inside the signed fence',async()=>{
  for(const path of paths){
    const {calls,get}=fixture();
    const r=await get(path+'?limit=2');
    assert.equal(r.status,200);
    assert.equal(r.headers.get('cache-control'),'private, no-store');
    assert.deepEqual(calls,['/game/title',path,...(path==='related'?['/game/peer']:[]),'/game/title']);
    if(path==='reviews')assert.match((await r.json()).data,/public=1/);
  }
});
test('withdrawals, failed peer visibility and invalid generations fail closed',async()=>{
  for(const [options,status] of [[{before:404},404],[{before:307},503],[{after:503},503],[{related:404},503]]){
    const {get,calls}=fixture(options);
    assert.equal((await get('related')).status,status);
    if(options.before)assert.equal(calls.length,1);
  }
});
test('private review access keeps the real session handler',async()=>{
  const {get,calls}=fixture();
  assert.equal(await (await get('reviews',{cookie:'session=fixture'})).text(),'private');
  assert.deepEqual(calls,['/game/title','app','/game/title']);
});
