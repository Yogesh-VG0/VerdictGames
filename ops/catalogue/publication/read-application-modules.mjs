import assert from 'node:assert/strict';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

// Read source modules only. Never fetch settings or inject account bindings
// into the offline renderer. Check the approved build before using any code.
export async function readApplicationModules({accountId,worker,build,token,client,request=fetch}){
  assert.match(accountId,/^[a-f0-9]{32}$/);
  assert.match(build,/^[a-f0-9]{64}$/);
  assert.match(worker.name,/^verdictgames-r[a-f0-9]{12}-account$/);
  const check=async()=>{
    assert.equal(await client.readDeployment(),worker.version);
    const version=await client.readVersion(worker.version);
    assert.ok(worker.etag&&version.resources.script.etag===worker.etag);
  };
  await check();
  const url='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/'+worker.name;
  const response=await request(url,{headers:{Authorization:'Bearer '+token,Accept:'multipart/form-data'},
    redirect:'error',signal:AbortSignal.timeout(45000)});
  assert.equal(response.status,200);
  const type=response.headers.get('content-type');
  assert.match(type,/^multipart\/form-data;\s*boundary=/);
  const chunks=[];
  let size=0;
  for await(const bytes of response.body){
    size+=bytes.length;
    assert.ok(size<=24*1024*1024);
    chunks.push(bytes);
  }
  const form=await new Response(Buffer.concat(chunks),{headers:{'content-type':type}}).formData();
  const modules=[],seen=new Set();
  for(const [name,file] of form){
    assert.ok(!seen.has(name));
    seen.add(name);
    if(name==='entry.mjs'||name==='private-fallback.mjs')continue;
    assert.ok(/^app\/[a-zA-Z0-9_./~@()\[\]-]+\.m?js$/.test(name)&&
      name.split('/').every(segment=>segment&&segment!=='.'&&segment!=='..'));
    const contents=typeof file==='string'?file:await file.text();
    modules.push({type:'ESModule',path:name.slice(4),contents});
  }
  modules.sort((a,b)=>a.path==='index.mjs'?-1:b.path==='index.mjs'?1:
    a.path.replaceAll('/','\\').localeCompare(b.path.replaceAll('/','\\'),'en-US'));
  assert.ok(seen.has('entry.mjs')&&seen.has('private-fallback.mjs')&&modules[0]?.path==='index.mjs');
  assert.ok(digest(modules)===build,'Application source changed');
  await check();
  return modules;
}
