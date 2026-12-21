import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve,dirname,sep} from 'node:path';
import {approvedStagingConfigs,releasePairConfigs} from './stage-private-bindings.mjs';
import {isolatedWorkerGroups,reviewWorkerRetirement} from './worker-retention.mjs';
import {verifyPrivateRelease} from './verify-private-release.mjs';

const check=value=>assert.ok(value,'Unverified private Worker replacement');
const sha=value=>createHash('sha256').update(value).digest('hex');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const panel=['NEXT_PUBLIC_SUPABASE_ANON_KEY','NEXT_PUBLIC_SUPABASE_URL','STEAM_API_KEY'];
const keys={
  account:[...panel,'SUPABASE_SERVICE_ROLE_KEY','RAWG_API_KEY','TWITCH_CLIENT_ID','TWITCH_CLIENT_SECRET',
    'CLOUDINARY_CLOUD_NAME','CLOUDINARY_API_KEY','CLOUDINARY_API_SECRET','CRON_SECRET'],
  origin:panel,owner:['NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'],
  search:[],explore:[],shell:[],
};

export function verifyPrivateBindings({config,role,settings,subdomain,deployment,version,expected,after=false}){
  check(Object.hasOwn(keys,role)&&config.name.endsWith('-'+role)&&
    subdomain.enabled===false&&subdomain.previews_enabled===false&&
    !settings.observability?.enabled&&!settings.logpush&&!settings.tail_consumers?.length&&
    deployment.versions.length===1&&deployment.versions[0].percentage===100&&
    deployment.versions[0].version_id===expected&&uuid.test(expected)&&version.id===expected);
  return verifyPrivateVersion({config,role,version,expected,after});
}

export function verifyPrivateVersion({config,role,version,expected,after}){
  check(Object.hasOwn(keys,role)&&version.id===expected&&uuid.test(expected));
  const {bindings,script}=version.resources;
  check(/^[a-f0-9]{64}$/.test(script.etag)&&new Set(bindings.map(b=>b.name)).size===bindings.length);
  const secretNames=bindings.filter(b=>b.type==='secret_text').map(b=>b.name).sort();
  assert.deepEqual(secretNames,[...keys[role]].sort());
  check(bindings.every(b=>['secret_text','plain_text','service','assets','durable_object_namespace'].includes(b.type)));
  if(after){
    const texts=bindings.filter(b=>b.type==='plain_text');
    check(texts.length===Object.keys(config.vars).length&&texts.every(b=>config.vars[b.name]===b.text));
    const services=bindings.filter(b=>b.type==='service');
    check(services.length===(config.services??[]).length&&services.every(b=>config.services.some(s=>
      s.binding===b.name&&s.service===b.service&&!b.entrypoint)));
    const assets=bindings.filter(b=>b.type==='assets');
    check(config.assets?assets.length===1&&assets[0].name===config.assets.binding:assets.length===0);
    const objects=bindings.filter(b=>b.type==='durable_object_namespace');
    const b=objects[0];
    check(config.durable_objects?objects.length===1&&b.name==='READ_ADMISSION'&&
      b.class_name==='CatalogueReadAdmission'&&(!b.script_name||b.script_name==='verdictgames-shared-catalogue-admission')&&
      /^[0-9a-f]{32}$/.test(b.namespace_id):objects.length===0);
  }
  return {name:config.name,version:expected,etag:script.etag,secretNames};
}

// Start with an empty directory and write only fixed Worker inputs. Reject
// duplicate paths, config injection and links to material outside this lane.
function materialize(dir,job,worker,files){
  mkdirSync(dir,{mode:0o700});
  function put(file,data){
    const path=resolve(dir,file);
    check(path.startsWith(resolve(dir)+sep)&&file.split('/').every(x=>x&&x!=='.'&&x!=='..'));
    mkdirSync(dirname(path),{recursive:true,mode:0o700});
    writeFileSync(path,data,{flag:'wx',mode:0o600});
  }
  if(job.role==='account'){
    for(const m of JSON.parse(worker.bytes)){
      check(/^(entry\.mjs|private-fallback\.mjs|app\/[a-zA-Z0-9_./~@()\[\]-]+\.m?js)$/.test(m.path));
      put(m.path,m.contents);
    }
  }else put('entry.mjs',worker.bytes);
  if(job.role==='shell')for(const [id,bytes] of files){
    check(sha(bytes)===id);
    put('bytes/'+id,bytes);
  }
  put('wrangler.json',JSON.stringify(job.config));
}

// Repeat the same isolation sweep when its five-minute evidence expires.
// The only permitted version changes are exact receipts from earlier jobs.
export function renewIsolation(input,evidence,receipts,now){
  const {inventory,staged}=input;
  const retirement=reviewWorkerRetirement({inventory,staged,slots:input.retirement.slots});
  assert.equal(retirement.reviewPin,input.retirement.reviewPin);
  const isolated=isolatedWorkerGroups({...evidence,inventory,staged,retirement,now});
  const expected=new Map(input.isolated.flatMap(group=>Object.keys(keys).map((role,i)=>
    ['verdictgames-r'+group.slot+'-'+role,group.versions[i]])));
  const changed=new Set();
  for(const {name,version} of receipts){
    check(expected.has(name)&&uuid.test(version)&&!changed.has(name)&&expected.get(name)!==version);
    changed.add(name);
    expected.set(name,version);
  }
  for(const {name,version} of evidence.incoming.services)if(expected.has(name))check(expected.get(name)===version);
  return Math.min(...isolated.map(group=>group.validUntil));
}

// Only private jobs can reach the deploy adapter. A failed or interrupted
// write leaves its intent in the journal and requires a new inventory review.
export async function stagePrivatePair({archive,root,input,approval,observe,guard,deploy,record,rescan,clock=Date.now}){
  const now=clock();
  check(!archive.sample&&archive.receipt.rendered.full===true&&approval.artifact===archive.receipt.artifactSha256);
  const verified=verifyPrivateRelease({...archive,sample:false,now});
  const pair=releasePairConfigs(verified);
  const jobs=approvedStagingConfigs({...input,pair},approval,now).filter(j=>j.action==='private-stage');
  const prior=new Map(input.isolated.flatMap(group=>Object.keys(keys).map((role,i)=>
    ['verdictgames-r'+group.slot+'-'+role,group.versions[i]])));
  check(prior.size===12&&jobs.length===12&&new Set(jobs.map(j=>j.config.name)).size===12);
  const receipts=[];
  let validUntil=Math.min(...input.isolated.map(group=>group.validUntil));
  const deadline=archive.receipt.closedPages===true?
    Math.min(verified.result.draft.candidate.active.expiresAt,verified.result.rendered.expires):archive.pages;
  const inWindow=()=>check(now<=clock()&&clock()<approval.until&&clock()<deadline-3600000);
  const fresh=()=>{inWindow();check(clock()<validUntil);};
  const refresh=async()=>{
    inWindow();
    if(validUntil-clock()<60000)validUntil=renewIsolation(input,await rescan(),receipts,clock());
    fresh();
  };
  for(const job of jobs){
    await refresh();
    const {role,lane,config}=job;
    const old=prior.get(config.name);
    check(uuid.test(old)&&Object.hasOwn(keys,role));
    const dir=join(root,config.name);
    const worker=verified.lanes[lane==='successor'?0:1][role];
    materialize(dir,job,worker,verified.files);
    const {secretNames}=verifyPrivateBindings({...await observe(config.name),config,role,expected:old});
    await guard({receipts:structuredClone(receipts),name:config.name,old});
    fresh();
    await record({phase:'intent',name:config.name,old,plan:approval.pin});
    fresh();
    const expected=await deploy({name:config.name,config,role,worker,files:verified.files,old,secretNames,fresh});
    check(uuid.test(expected)&&expected!==old);
    const saved=verifyPrivateBindings({...await observe(config.name,{old,expected,fresh}),config,role,expected,after:true});
    await record({phase:'verified',lane,role,...saved});
    receipts.push({lane,role,...saved});
  }
  await refresh();
  await guard({receipts:structuredClone(receipts)});
  fresh();
  return receipts;
}
