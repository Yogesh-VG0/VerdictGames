// Compose the existing application with signed pages and public panel reads.
// Accept only API paths covered by the same verified publication generation.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {signedOrigin} from './signed-origin.mjs';

export function preparedOriginManifest(manifest,release){
  const {origin,generation,runtime,expires}=manifest;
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
  return input;
}

export async function buildPanelOrigin({build,manifest,release,pin,application}){
  assert.match(pin,/^[a-f0-9]{64}$/);
  assert.ok(application&&typeof application==='string');
  const root=fileURLToPath(new URL('../../../',import.meta.url));
  const adapter='./ops/catalogue/edge/panel-adapter.mjs';
  const alias=Object.fromEntries(['next/cache','next/server','@/lib/supabase/auth','@/lib/supabase/server'].map(k=>[k,adapter]));
  alias['@/lib/supabase/public']='./ops/catalogue/edge/panel-public.mjs';
  const input=preparedOriginManifest(manifest,release);
  const contents=`import {pinnedService} from './ops/catalogue/edge/application-router.mjs';
    import {panelOrigin} from './ops/catalogue/edge/panel-handlers.mjs';
    import application from ${JSON.stringify(application)};
    export default pinnedService('${pin}','ORIGIN',panelOrigin(${JSON.stringify(input)},application));`;
  // The fallback is an external Worker module. Never compile authenticated
  // handlers through the public-only aliases.
  const result=await build({stdin:{contents,resolveDir:root},alias,external:['node:*',application],
    bundle:true,write:false,format:'esm',platform:'browser',minify:true,metafile:true,
    define:{'process.env.NODE_ENV':'"production"'}});
  assert.equal(result.outputFiles.length,1);
  assert.ok(!Object.keys(result.metafile.inputs).some(name=>/supabase\/(auth|server)\.ts$|node_modules\/(next|@supabase\/supabase-js)\//.test(name)));
  return result.outputFiles[0].contents;
}
