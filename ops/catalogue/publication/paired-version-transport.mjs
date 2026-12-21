import {clientAssetRouting,directSettings} from './verified-client-assets.mjs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {stageHostedGeneration} from './stage-hosted-generation.mjs';
import {readUploadedModule,verifyStaticCheckpointIntake} from './hosted-static-provider.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const check=value=>assert.ok(value,'Unverified paired release transport');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const gateway='verdictgames-held-9a158de8-gateway';
const admission='verdictgames-shared-catalogue-admission';

export function pairedModule(verified,role){
  check(['successor','recovery','admission'].includes(role)&&verified.sample===false&&verified.result.rendered.full===true);
  const m=verified.result.modules[role];
  const bytes=gunzipSync(Buffer.from(m.gzip,'base64'),{maxOutputLength:6*1024*1024});
  check(bytes.length===m.bytes&&sha(bytes)===m.contentSha256);
  return bytes;
}

// Only byte-identical assets can be retained. If Cloudflare requests even one
// document, stop before a version upload. No fallback to a local asset tree.
export async function stageRetainedCatalogue({verified,uploadBase,control,key,config,cloud,writeToken,readToken,deadline,
  guard,record,send=fetch,progress=()=>{}}){
  const {candidate}=verified.result.draft;
  const {active,successor,servingRollback}=candidate;
  const {checkpoint,accepted}=await verifyStaticCheckpointIntake(control,active.assetSha256,key,
    candidate.plan.manifest.servingStaticCheckpointSha256);
  check(accepted&&digest(checkpoint.hashes)===active.assetSha256);
  const retainedPackage={manifest:checkpoint.manifest,byHash:new Map(),bytesFor:()=>{throw Error('Transfer refused')}};
  const receipts={};
  let latest=uploadBase??active;
  for(const role of ['recovery','successor']){
    const release=role==='recovery'?servingRollback.release:successor;
    const bundle=pairedModule(verified,role);
    const bundleSha256=sha(bundle);
    check(release.generation===digest(role==='recovery'?servingRollback.manifest:candidate.plan.manifest));
    progress(role+' upload guard');
    await guard(role);
    await record({role,phase:'intent',bundleSha256});
    progress(role+' retention session and upload');
    const result=await stageHostedGeneration({config,cloud,writeToken,active,release,
      retainedPackage,hashes:checkpoint.hashes,bundle,bundleSha256,expectedLatest:latest.workerVersion,
      trustedLatest:latest,servingRollback:true,deadline,send,progress:label=>progress(role+' '+label)});
    check(result.uploaded===0&&result.transferredBytes===0);
    latest=result.successor;
    progress(role+' module digest');
    const uploadedBytes=await readUploadedModule(config,latest.workerVersion,readToken,send);
    check(sha(uploadedBytes)===bundleSha256);
    await record({role,phase:'verified',version:latest.workerVersion,bundleSha256});
    receipts[role]=latest;
  }
  return receipts;
}

export function admissionBindings({current,candidate}){
  const {active,successor,servingRollback}=candidate;
  const generations=[active.generation,successor.generation,servingRollback.release.generation];
  check(new Set(generations).size===3&&generations.every(g=>/^[a-f0-9]{64}$/.test(g)));
  check(successor.expiresAt===servingRollback.release.expiresAt&&
    successor.expiresAt>active.expiresAt&&successor.epoch===active.epoch);
  const values={PUBLIC_CATALOGUE_GENERATION:successor.generation,READ_ADMISSION_GENERATION:successor.generation,
    ADMISSION_RECOVERY_GENERATION:servingRollback.release.generation,ADMISSION_PAIR_EXPIRES:String(successor.expiresAt),
    ADMISSION_PREVIOUS_GENERATION:active.generation,ADMISSION_PREVIOUS_EXPIRES:String(active.expiresAt),
    SHELL_GROUP_VISIBILITY:'1',SHELL_METERED_PROBES:'1'};
  const bindings=current.resources.bindings;
  const plain=bindings.filter(b=>b.type==='plain_text');
  assert.deepEqual(plain.map(b=>b.name).sort(),Object.keys(values).sort());
  const old=Object.fromEntries(plain.map(b=>[b.name,b.text]));
  check(old.PUBLIC_CATALOGUE_GENERATION===active.generation&&old.READ_ADMISSION_GENERATION===active.generation&&
    old.ADMISSION_PAIR_EXPIRES===String(active.expiresAt)&&old.SHELL_GROUP_VISIBILITY==='1'&&old.SHELL_METERED_PROBES==='1');
  const expected=bindings.map(b=>b.type==='plain_text'?{...b,text:values[b.name]}:b);
  check(expected.some(b=>b.type==='durable_object_namespace'&&b.name==='LOCAL'&&b.class_name==='CatalogueReadAdmission'));
  return {expected,upload:expected.map(b=>b.type==='plain_text'?b:{type:'inherit',name:b.name})};
}

// The deployment API is intentionally absent from this transport.
export async function uploadInactiveVersion({name,bytes,bindings,compatibility,assets,post,read,baseline,guard,record}){
  check([gateway,admission].includes(name)&&Boolean(assets)===(name===gateway)&&uuid.test(baseline));
  const metadata={main_module:'entry.mjs',compatibility_date:compatibility.date,bindings,
    ...(compatibility.flags&&{compatibility_flags:compatibility.flags}),...(assets&&{assets})};
  const form=new FormData();
  form.append('metadata',JSON.stringify(metadata));
  form.append('entry.mjs',new Blob([bytes],{type:'application/javascript+module'}),'entry.mjs');
  const live=async()=>{
    const current=(await read(name+'/deployments')).deployments[0].versions;
    check(current.length===1&&current[0].percentage===100&&current[0].version_id===baseline);
  };
  await live();
  await guard(name);
  await record({phase:'intent',name,sha256:sha(bytes)});
  const {id}=await post(name+'/versions?bindings_inherit=strict',form);
  check(uuid.test(id)&&id!==baseline);
  const version=await read(name+'/versions/'+id);
  check(version.id===id&&/^[a-f0-9]{64}$/.test(version.resources.script.etag));
  await live();
  return version;
}

export async function stageOverlappingAdmission({verified,baseline,read,post,guard,record}){
  check(uuid.test(baseline));
  const current=await read(admission+'/versions/'+baseline);
  check(current.id===baseline);
  const {expected,upload}=admissionBindings({current,candidate:verified.result.draft.candidate});
  const runtime=current.resources.script_runtime;
  const compatibility={date:runtime.compatibility_date,flags:runtime.compatibility_flags};
  const version=await uploadInactiveVersion({name:admission,bytes:pairedModule(verified,'admission'),bindings:upload,
    compatibility,post,read,baseline,guard,record});
  const sorted=rows=>[...rows].sort((a,b)=>a.name.localeCompare(b.name));
  assert.deepEqual(sorted(version.resources.bindings),sorted(expected));
  for(const field of ['handlers','named_handlers'])assert.deepEqual(version.resources.script[field],current.resources.script[field]);
  check(version.resources.script_runtime.compatibility_date===compatibility.date&&
    version.resources.script.etag!==current.resources.script.etag);
  const receipt={name:admission,version:version.id,etag:version.resources.script.etag,baseline};
  await record({phase:'verified',...receipt});
  return receipt;
}

// Only the new receipt may need uploading. All other client assets must be
// retained under their exact content addresses on the same gateway.
export async function runtimeUpload({runtime,addresses,hasher,session,bucket}){
  check(sha(addresses)==='f63b85de17710ce7f691df50a64274ec8e6ee0a0ed59a47062df8ad12de52b17');
  const hashes=JSON.parse(addresses);
  const {manifest,receipt,runtimePin}=runtime;
  const bytes=Buffer.from(JSON.stringify(receipt));
  check(sha(bytes)===runtimePin&&sha(JSON.stringify(manifest))===receipt.overlay&&
    manifest.generation===receipt.generation&&manifest.entries.length===Object.keys(hashes).length);
  const inventory={};
  for(const [,size,id] of manifest.entries){
    check(Object.hasOwn(hashes,id)&&Number.isSafeInteger(size)&&size>0&&!inventory['/'+id]);
    inventory['/'+id]={hash:hashes[id],size};
  }
  const hash=hasher.init().update(bytes.toString('base64')).digest('hex').slice(0,32);
  check(/^[a-f0-9]{32}$/.test(hash)&&!Object.values(hashes).includes(hash));
  inventory['/'+runtimePin]={hash,size:bytes.length};
  const {jwt,buckets}=await session(inventory);
  const valid=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+){2}$/.test(value);
  check(valid(jwt)&&Array.isArray(buckets));
  if(!buckets.length)return jwt;
  assert.deepEqual(buckets,[[hash]]);
  const form=new FormData();
  form.append(hash,new Blob([bytes.toString('base64')],{type:'application/octet-stream'}),hash);
  const result=await bucket(jwt,form);
  check(valid(result.jwt));
  return result.jwt;
}

export async function stageGatewayVersion({config,runtime,bytes,jwt,direct,baseline,read,post,guard,record}){
  check(config.name===gateway&&config.vars.RELEASE_PIN===runtime.pin&&
    config.vars.PUBLIC_CATALOGUE_GENERATION===runtime.manifest.generation&&config.vars.APP_RUNTIME_PIN===runtime.runtimePin&&
    config.workers_dev===false&&config.preview_urls===false&&config.services.length===5);
  if(direct!==undefined)assert.match(direct,/^[a-f0-9]{64}$/);
  check(!Object.hasOwn(config.vars,'APP_CLIENT_ASSETS'));
  const bindings=[
    ...(direct?[{type:'plain_text',name:'APP_CLIENT_ASSETS',text:direct}]:[]),
    ...Object.entries(config.vars).map(([name,text])=>({type:'plain_text',name,text})),
    ...config.services.map(({binding,service})=>({type:'service',name:binding,service})),
    {type:'assets',name:'APP_RUNTIME_BYTES'}];
  const compatibility={date:config.compatibility_date,flags:config.compatibility_flags};
  const assets={jwt,config:direct?clientAssetRouting:{html_handling:'none',run_worker_first:true}};
  const version=await uploadInactiveVersion({name:gateway,bytes,bindings,compatibility,assets,post,read,baseline,guard,record});
  const current=version.resources.bindings;
  check(current.length===bindings.length&&bindings.every(b=>current.some(c=>Object.entries(b).every(([k,v])=>c[k]===v))));
  const settings=version.resources.script_runtime.assets;
  check(direct?directSettings(settings):settings.raw_run_worker_first===true&&settings.serve_directly===false&&settings.html_handling==='none');
  const receipt={name:gateway,version:version.id,etag:version.resources.script.etag,baseline,pin:runtime.pin};
  await record({phase:'verified',...receipt});
  return receipt;
}
