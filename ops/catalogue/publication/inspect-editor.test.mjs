import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inspectEditor} from './inspect-editor.mjs';

test('read back editor identity and both deployment pins without a write or credential disclosure',async()=>{
  const accountId='a'.repeat(32),id='b'.repeat(32),head='c'.repeat(40);
  const pair=[['verdictgames-offline-scoped-preview','00000000-0000-4000-8000-000000000001'],
    ['verdictgames-held-abcdef12-gateway','00000000-0000-4000-8000-000000000002']];
  const env={GITHUB_SHA:head,EDITOR:'mock-credential-for-test-only',EXPECTED:createHash('sha256')
    .update(JSON.stringify([head,accountId,id,pair])).digest('hex'),
    HELD_ROUTE:JSON.stringify({accountId,cloudflareRouting:{workers:{GATEWAY:{name:pair[1][0],version:pair[1][1]}}}})};
  const root='https://api.cloudflare.com/client/v4/accounts/'+accountId;
  const paths=['/tokens/verify',...pair.map(([name])=>'/workers/scripts/'+name+'/deployments')];
  const run=(patch={},fault=()=>{})=>{
    let index=0;
    return inspectEditor({...env,...patch},async(url,init)=>{
      assert.equal(init.method,'GET');
      assert.equal(init.redirect,'error');
      assert.equal(init.body,undefined);
      assert.equal(url,root+paths[index]);
      const result=index?{deployments:[{versions:[{percentage:100,version_id:pair[index-1][1]}]}]}:{id,status:'active'};
      return fault(index++,result) || Response.json({result,success:true});
    });
  };
  assert.deepEqual(await run(),{activeTokenMatched:true,currentDeploymentsMatched:2});
  await assert.rejects(run({GITHUB_SHA:'wrong'}),/identity/);
  await assert.rejects(run({},(i,r)=>{if(i===0)r.status='disabled'}),/during token$/);
  await assert.rejects(run({},(i,r)=>{if(i===0)r.id='f'.repeat(32)}),/identity/);
  await assert.rejects(run({},(i,r)=>{if(i===1)r.deployments[0].versions[0].percentage=90}),/catalogue/);
  await assert.rejects(run({},i=>i===2?new Response(env.EDITOR,{status:403}):null),
    /^Error: Editor readback failed during gateway HTTP 403$/);
});
