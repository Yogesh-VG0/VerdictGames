import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {applicationPaths,anonymousForms,viewPaths,cataloguePaths,publicShell} from '../edge/public-shell.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const check=ok=>assert.ok(ok,'Invalid rendered shell evidence');

// Consume private outputs from prepareApplicationShell and preparePublicShell.
// A valid rank list is independently read from the sealed index, never inferred
// from a rendered page. The publisher still verifies issuance and source state.
export function renderedAssets({application,catalogue,source,visible,ranking,now=Date.now()}){
  const {generation,build,certificateExpires}=source;
  const app=application.manifest,cat=catalogue.manifest;
  publicShell(cat,app);
  check(app.generation===build && cat.generation===generation && Number.isSafeInteger(now) &&
    Number.isSafeInteger(certificateExpires) && cat.expires<=certificateExpires &&
    ranking.generation===generation && ranking.revision===source.revision &&
    ranking.epoch===source.epoch && Number.isSafeInteger(source.epoch) &&
    /^[a-f0-9]{64}$/.test(source.revision) && Array.isArray(ranking.slugs) && ranking.slugs.length===20 &&
    new Set(ranking.slugs).size===20 && visible instanceof Map &&
    visible.size===source.count && visible.size>=ranking.slugs.length);
  const required=[...applicationPaths,...anonymousForms,...viewPaths];
  check(required.every(k=>app.pages.some(p=>p.path===k)) && required.length===app.pages.length &&
    cataloguePaths.every(k=>cat.pages.some(p=>p.path===k)));
  const files=new Map();
  for(const {manifest,files:store,pin} of [application,catalogue]){
    check(manifest.issued<=now && manifest.expires>now+30000 && sha(JSON.stringify(manifest))===pin);
    for(const {path,size,hash,validUntil} of manifest.pages){
      const bytes=store.get(hash);
      check(bytes instanceof Uint8Array && bytes.length===size && sha(bytes)===hash);
      files.set(hash,Buffer.from(bytes));
      if(manifest===app)continue;
      check(Number.isSafeInteger(validUntil)&&validUntil>=cat.expires);
      const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      if(path.startsWith('/api/')){
        const {items}=JSON.parse(text).data;
        check(items.length>0 && items.every(game=>visible.has(game.slug)&&
          visible.get(game.slug)===(path.startsWith('/api/search')?game.id:game.catalogueId)));
      }else{
        // Only count actual anchors. Flight payloads and image preloads do
        // not prove a usable HTML page. Reject withdrawn and foreign slugs.
        const slugs=Array.from(text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')
          .matchAll(/<a\b[^>]*?\shref="\/game\/([^"]+)"/gi),m=>m[1]);
        check(slugs.length>0 && slugs.every(slug=>visible.has(slug)));
        if(path==='/explore?type=all-time&sort=rating'){
          check(slugs.length===20 && slugs.every((slug,i)=>slug===ranking.slugs[i]));
        }
      }
    }
  }
  return files;
}

// Worker-first is mandatory. There is no public asset fallback. Only the
// private shell binding can read content-addressed HTML and discovery JSON.
export async function prepareRenderedService({build,pin,...inputs}){
  check(/^[a-f0-9]{64}$/.test(pin));
  const files=renderedAssets(inputs);
  const {application,catalogue,source}=inputs;
  let manifestPin=catalogue.pin;
  const timing={};
  let expression='publicShell('+JSON.stringify(catalogue.manifest)+','+JSON.stringify(application.manifest)+')';
  const {paired}=inputs;
  if(paired){
    const {plan,catalogues}=paired;
    const {windows,variants,source:frozen}=plan;
    const offset=windows.findIndex(w=>w.issued===catalogue.manifest.issued);
    check(plan.pin===sha(JSON.stringify([frozen,windows,variants]))&&
      ['generation','revision','epoch','build','certificateExpires','count'].every(k=>source[k]===frozen[k])&&
      offset>=0&&catalogues.length>1&&offset+catalogues.length<=windows.length&&windows.length<=480&&
      catalogues[0].pin===catalogue.pin);
    const sequence=catalogues.map((entry,i)=>{
      const {manifest,pin}=entry;
      const {issued,expires}=windows[offset+i];
      check(Number.isSafeInteger(issued)&&issued===windows[0].issued+(offset+i)*180000&&
        expires===issued+300000&&expires<=Math.min(application.manifest.expires,frozen.ordersExpire)&&
        manifest.issued===issued&&manifest.expires===expires&&application.manifest.issued<=issued);
      // Every interval has a separately rendered, checked set of pages.
      // Future intervals are checked at their own issue time, never served early.
      for(const [k,v] of renderedAssets({...inputs,catalogue:entry,now:issued}))files.set(k,v);
      return {manifest,pin};
    });
    timing.FROZEN_LEASE_PIN=plan.pin;
    timing.SHELL_FIRST_ISSUED=String(sequence[0].manifest.issued);
    timing.SHELL_LAST_EXPIRES=String(sequence.at(-1).manifest.expires);
    manifestPin=sha(JSON.stringify(sequence));
    expression='pairedShell('+[application.manifest,sequence,manifestPin,plan.pin,frozen.certificateExpires].map(v=>JSON.stringify(v)).join(',')+')';
  }
  const contents=[
    "import {pairedShell} from './ops/catalogue/edge/paired-shell.mjs';",
    "import {publicShell} from './ops/catalogue/edge/public-shell.mjs';",
    "import {pinnedService} from './ops/catalogue/edge/application-router.mjs';",
    'export default pinnedService('+JSON.stringify(pin)+',"SHELL",'+expression+');'
  ].join('\n');
  const result=await build({stdin:{contents,resolveDir:fileURLToPath(new URL('../../../',import.meta.url))},
    bundle:true,write:false,minify:true,platform:'browser',format:'esm'});
  const bytes=result.outputFiles[0].contents;
  const compressedBytes=gzipSync(bytes).length;
  check(compressedBytes<=3145728);
  return {bytes,files,bundleHash:sha(bytes),compressedBytes,
    assets:{binding:'SHELL_BYTES',directory:'./bytes',run_worker_first:true,html_handling:'none'},
    admission:{name:'READ_ADMISSION',script_name:'verdictgames-shared-catalogue-admission',class_name:'CatalogueReadAdmission'},
    bindings:{RELEASE_PIN:pin,APP_BUILD:source.build,APP_SHELL_MANIFEST:application.pin,
      ...timing,PUBLIC_SHELL_MANIFEST:manifestPin,PUBLIC_CATALOGUE_GENERATION:source.generation,
      READ_ADMISSION_GENERATION:source.generation,SHELL_GROUP_VISIBILITY:'1'}};
}
