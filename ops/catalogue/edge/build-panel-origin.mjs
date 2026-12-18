// Compose the existing application with signed pages and public panel reads.
// Accept only API paths covered by the same verified publication generation.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {signedOrigin} from './signed-origin.mjs';

export function preparedOriginManifest(manifest,release){
  const {origin,generation,runtime,expires}=manifest;
  // Service bindings preserve the request URL. A document Worker will reject
  // requests addressed to a different origin, even with the correct generation.
  assert.equal(release.origin,origin,'Signed document origin mismatch');
  if(origin==='https://www.verdict.games'){
    assert.ok(Array.isArray(release.runtime) && Array.isArray(runtime));
    assert.deepEqual([...runtime].sort(),[...release.runtime].sort(),'Signed runtime inventory mismatch');
  }
  assert.equal(release.generation,generation);
  assert.equal(release.expiresAt,expires);
  assert.ok(Array.isArray(release.gameApi));
  const input={origin,generation,runtime,expires,gameApi:release.gameApi.map(([path])=>path)};
  signedOrigin(input,{});
  // An empty inventory supports private dynamic profiling. Once prepared,
  // every canonical game must have a signed recommendation pool.
  if(input.gameApi.length){
    const games=new Set(release.documents.map(([path])=>path).filter(path=>path.startsWith('/game/')));
    const paths=new Set(input.gameApi);
    for(const path of games)
      assert.ok(paths.has('/api/games/'+path.slice(6)+'/related'),'Missing prepared recommendations');
    for(const [path,api] of release.gameApi){
      assert.ok(games.has('/game/'+api.slug)&&path==='/api/games/'+api.slug+'/'+api.kind&&
        Number.isSafeInteger(api.expiresAt)&&api.expiresAt>0&&api.expiresAt<=expires,
      'Prepared panel does not match its signed document');
    }
  }
  const related=release.gameApi.filter(([,api])=>api.kind==='related');
  if(related.length&&related.every(([,api])=>api.id)){
    input.listInventory=related.map(([,api])=>[api.id,api.slug]);
    assert.equal(new Set(input.listInventory.map(([id])=>id)).size,related.length,'Duplicate prepared list identity');
  }
  if(release.managedOverview){
    const snapshot=release.managedOverview;
    const inventory=new Map(input.listInventory);
    assert.ok(snapshot.generation===generation && /^[a-f0-9]{64}$/.test(snapshot.fingerprint) &&
      Number.isSafeInteger(snapshot.expires) && snapshot.expires>0 && snapshot.expires<=expires &&
      snapshot.result.page===1 && typeof snapshot.result.hasNext==='boolean' &&
      Array.isArray(snapshot.result.items) && snapshot.result.items.length<=24 &&
      snapshot.result.items.every(list=>list.isSystemManaged===true && list.isPublic===true &&
        !list.ownerId && list.games.length<=4 && list.games.every(g=>inventory.has(g.id)&&inventory.get(g.id)===g.slug)) &&
      Buffer.byteLength(JSON.stringify(snapshot))<=128*1024,'Invalid prepared list projection');
    input.managedOverview=snapshot;
  }
  return input;
}

// Compile the exact same public reader for hosted regeneration. Only trusted
// source code enters the module. The public client never receives a user token.
async function managedProjection(build,root,alias,input){
  const result=await build({stdin:{resolveDir:root,contents:`
    import {prepareManagedOverview} from './src/lib/services/lists.ts';
    import {getPublicSupabase} from './ops/catalogue/edge/panel-public.mjs';
    export default (generation,inventory,expires)=>
      prepareManagedOverview(getPublicSupabase(),generation,new Map(inventory),expires);`},
    alias,bundle:true,write:false,platform:'node',format:'esm'});
  const url='data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64');
  const prepare=(await import(url)).default;
  return prepare(input.generation,input.listInventory,Math.min(input.expires,Date.now()+86400000));
}

export async function buildPanelOrigin({build,manifest,release,pin,application,prepareLists=false,privateApplication=false}){
  assert.match(pin,/^[a-f0-9]{64}$/);
  assert.ok(privateApplication===true ? !application : application&&typeof application==='string');
  const root=fileURLToPath(new URL('../../../',import.meta.url));
  const adapter='./ops/catalogue/edge/panel-adapter.mjs';
  const alias=Object.fromEntries(['next/cache','next/server','@/lib/supabase/auth','@/lib/supabase/server'].map(k=>[k,adapter]));
  alias['@/lib/supabase/public']='./ops/catalogue/edge/panel-public.mjs';
  let input=preparedOriginManifest(manifest,release);
  if(prepareLists){
    assert.ok(!release.managedOverview && input.listInventory?.length && !process.env.SUPABASE_SERVICE_ROLE_KEY,
      'Overview preparation requires an isolated public build');
    const managedOverview=await managedProjection(build,root,alias,input);
    assert.ok(managedOverview && managedOverview.expires>Date.now(),'No current managed projection');
    input=preparedOriginManifest(manifest,{...release,managedOverview});
  }
  const contents=`import {pinnedService} from './ops/catalogue/edge/application-router.mjs';
    import {panelOrigin} from './ops/catalogue/edge/panel-handlers.mjs';
    ${privateApplication?`import {privateFallback} from './ops/catalogue/edge/private-fallback.mjs';
      const application=privateFallback('${pin}','${input.generation}');`:`import application from ${JSON.stringify(application)};`}
    export default pinnedService('${pin}','ORIGIN',panelOrigin(${JSON.stringify(input)},application));`;
  // The fallback is an external Worker module. Never compile authenticated
  // handlers through the public-only aliases.
  const result=await build({stdin:{contents,resolveDir:root},alias,external:privateApplication?['node:*']:['node:*',application],
    bundle:true,write:false,format:'esm',platform:'browser',minify:true,metafile:true,
    define:{'process.env.NODE_ENV':'"production"'}});
  assert.equal(result.outputFiles.length,1);
  assert.ok(!Object.keys(result.metafile.inputs).some(name=>/supabase\/(auth|server)\.ts$|node_modules\/(next|@supabase\/supabase-js)\//.test(name)));
  return result.outputFiles[0].contents;
}

// Emit a separate entry alongside the unmodified authenticated app bundle.
// Neither its privileged bindings nor its code enter the public panel build.
export function privateApplicationEntry(pin,generation,application){
  for(const value of [pin,generation])assert.match(value,/^[a-f0-9]{64}$/);
  assert.match(application,/^\.\/[a-zA-Z0-9_/-]+\.m?js$/);
  return `import {privateFallback} from './private-fallback.mjs';
import app from ${JSON.stringify(application)};
export default privateFallback('${pin}','${generation}',app);`;
}
