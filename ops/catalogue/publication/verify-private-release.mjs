import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {openPair} from './paired-artifact.mjs';
import {readPart} from './private-parts.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {verifyPublicBytes} from './public-build-credentials.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=value=>assert.ok(value,'Unverified private release artifact');

// Ordinary preparation and private staging must reserve the full hour.
// An already staged public handoff has a fixed, independently authorized end.
export function requireLiveCoverage(pages, now, until = now + 3600000){
  check(Number.isSafeInteger(pages) && Number.isSafeInteger(until) &&
    now + 600000 < until && until <= now + 3600000 && until + 300000 < pages);
  return until;
}

export function verifyPrivateRelease({directory,key,receipt,expectedBuild,predecessor,pages,now=Date.now(),sample=false,publicUntil}){
  const bytes=readFileSync(join(directory,'paired-draft.bin'));
  check(receipt.outcome==='prepared-only'&&sha(bytes)===receipt.artifactSha256&&
    receipt.applicationBuild===expectedBuild&&receipt.predecessor===predecessor&&receipt.pages===pages);
  const result=openPair(bytes,key,receipt.resultPin);
  const {draft:{release,candidate},runtime,services,parts,rendered}=result;
  const generation=release.generation;
  check(receipt.generation===generation&&generation===digest(candidate.plan.manifest)&&
    candidate.active.generation===predecessor&&candidate.predecessorPages===pages&&
    receipt.recovery===digest(candidate.servingRollback.manifest)&&receipt.recovery!==generation&&
    candidate.servingRollback.release.generation===receipt.recovery&&release.expiresAt===receipt.expiresAt&&
    rendered.expires<=release.expiresAt&&rendered.expires===receipt.rendered.expires&&
    receipt.rendered.full===rendered.full&&receipt.rendered.windows===rendered.windows&&
    rendered.windows>=2&&rendered.windows<=480&&rendered.expires===rendered.issued+(rendered.windows-1)*180000+300000);
  check(receipt.closedPages===candidate.closedPages);
  if(Object.hasOwn(candidate,'closedPages')){
    check(candidate.closedPages===true&&!sample&&rendered.full===true&&pages>0&&pages<=now&&
      rendered.issued>pages&&rendered.expires>now+65*60000&&candidate.active.expiresAt>now+65*60000);
  }else if(sample!==true){
    requireLiveCoverage(pages,now,publicUntil);
    check(rendered.full===true&&rendered.expires>pages+3600000);
  }
  check(parts.length===receipt.rendered.partCount&&parts.length<=128&&
    parts.reduce((sum,x)=>sum+x.size,0)<=64*1024*1024);
  const used=new Set();
  const take=(index,role)=>{
    check(Number.isInteger(index)&&!used.has(index)&&parts[index]?.index===index&&parts[index].role===role);
    used.add(index);
    return readPart(directory,key,generation,parts[index]);
  };
  const files=new Map();
  for(const index of rendered.assets)for(const [hash,body] of take(index,'page-assets')){
    const bytes=Buffer.from(body,'base64');
    check(!files.has(hash)&&sha(bytes)===hash&&bytes.length>0&&bytes.length<=1048576);
    verifyPublicBytes(bytes);
    files.set(hash,bytes);
  }
  const unpack=part=>{
    const compressed=Buffer.from(part.gzip,'base64');
    check(compressed.length<=3145728);
    const bytes=gunzipSync(compressed,{maxOutputLength:32*1024*1024});
    check(sha(bytes)===part.bundleHash);
    return bytes;
  };
  const lanes=[];
  for(const [index,id] of [generation,receipt.recovery].entries()){
    const {manifest,receipt:client,runtimePin,pin}=runtime[index];
    check(client.build===expectedBuild&&client.generation===id&&manifest.generation===id&&
      client.expires===release.expiresAt&&sha(JSON.stringify(client))===runtimePin&&
      sha(JSON.stringify(manifest))===client.overlay&&pin===digest({generation:id,build:expectedBuild,
        runtimePin,epoch:candidate.successor.epoch}));
    const {bundleParts,lease}=services[index];
    const workers={};
    for(const name of ['account','origin','shell','OWNER','SEARCH','EXPLORE']){
      const role=name.toLowerCase();
      const part=take(bundleParts[name],index+'-'+role);
      const bytes=unpack(part),v=part.bindings;
      check(v.RELEASE_PIN===pin&&v.PUBLIC_CATALOGUE_GENERATION===id);
      if(role==='account'){
        const modules=JSON.parse(bytes);
        check(modules[0].path==='entry.mjs'&&modules[1].path==='private-fallback.mjs'&&
          v.CATALOGUE_SOURCE_MUTATION_GUARD==='1'&&modules.length===receipt.applicationModules+2);
        const app=modules.slice(2).map(partModule=>{
          check(partModule.path.startsWith('app/'));
          return {...partModule,path:partModule.path.slice(4)};
        });
        check(digest(app)===expectedBuild);
        for(const partModule of modules)verifyPublicBytes(partModule.contents);
      }else{
        verifyPublicBytes(bytes);
        if(role!=='origin')check(v.FROZEN_LEASE_PIN===lease&&v.READ_ADMISSION_GENERATION===id);
        if(role==='shell')check(v.APP_BUILD===expectedBuild&&+v.SHELL_FIRST_ISSUED===rendered.issued&&
          +v.SHELL_LAST_EXPIRES===rendered.expires&&!bytes.includes('globalThis.Date='));
      }
      workers[role]={bytes,bindings:v};
    }
    lanes.push(workers);
  }
  check(used.size===parts.length);
  for(const name of ['successor','recovery','admission']){
    const partModule=result.modules[name];
    check(partModule.contentSha256===receipt.modulePins[name]);
    const bytes=unpack({...partModule,bundleHash:partModule.contentSha256});
    check(bytes.length===partModule.bytes);
  }
  return {result,lanes,files,sample};
}
