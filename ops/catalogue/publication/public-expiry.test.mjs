import assert from 'node:assert/strict';
import test from 'node:test';
import {checkPublicExpiry} from '../../../scripts/public-expiry.mjs';
const before=Date.parse('2026-12-19T23:50:00Z');
const deadline=before+180*60000;
function probe(now,overrides={}){
  return checkPublicExpiry({clock:()=>now,send:async (url,options)=>{
    assert.equal(options.redirect,'manual');
    const keys=url.endsWith('/')?['runtime','pages']:['catalogue'];
    const headers=new Headers({'content-type':'text/html; charset=utf-8'});
    for(const k of keys)headers.set('x-verdict-'+k+'-until',String(overrides[k]??deadline));
    return new Response('ok',{headers});
  }});
}
test('public expiry distinguishes application and catalogue horizons through UTC midnight',async()=>{
  assert.deepEqual(await probe(before),[]);
  for(const kind of ['pages','catalogue','runtime']){
    for(const value of ['bad',before,before+150*60000]){
      const failures=await probe(before,{[kind]:value});
      assert.equal(failures.length,1);
      assert.ok(failures[0].startsWith(kind));
    }
  }
  assert.equal((await probe(before+30*60000)).length,3);
});
test('a failed homepage does not hide a broken signed document',async()=>{
  const failures=await checkPublicExpiry({send:async url=>{
    if(url.endsWith('/'))throw Error('unavailable');
    return new Response(null,{status:503});
  }});
  assert.equal(failures.length,2);
});
