import {directDelivery,directSession,checkDelivery} from './verified-client-assets.mjs';
import {readAssetBytes} from '../edge/asset-bytes.mjs';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync,appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {inactiveVersion} from './inactive-upload.mjs';
import {stageOverlappingAdmission,stageRetainedCatalogue,stageGatewayVersion,runtimeUpload} from './paired-version-transport.mjs';
import {releasePairConfigs} from './stage-private-bindings.mjs';
import {verifyPrivateBindings} from './stage-private-pair.mjs';
import {verifyPrivateRelease} from './verify-private-release.mjs';
import {rolloutAuthority,rawDigest} from './paired-rollout-authority.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {buildCloudflareTransition,attachHeldRoutes} from './cloudflare-transition.mjs';
import {buildGatewayApproval} from './cloudflare-gateway-switch.mjs';
import {openHostedPublication} from './hosted-publication.mjs';
import {main as intake} from './run-protected-serving-intake.mjs';
import {run as publish,publicationPhase} from './run-hosted-publication.mjs';
import {verifyPublicationSource} from './hosted-publication-adapters.mjs';

const gateway='verdictgames-held-9a158de8-gateway';
const admission='verdictgames-shared-catalogue-admission';
const json=JSON.stringify;
const check=value=>assert.ok(value,'Protected pair handoff failed');
const one=d=>{
  check(d.versions.length===1&&d.versions[0].percentage===100);
  return d.versions[0].version_id;
};
const scriptRoot=id=>'https://api.cloudflare.com/client/v4/accounts/'+id+'/workers/';
const identity=({name,etag,version})=>({name,version,etag});

export async function confirmPrivatePair({verified,receipts,slots,read}){
  check(receipts.length===12&&new Set(receipts.map(v=>v.name)).size===12&&
    slots.length===2&&slots[0]!==slots[1]&&slots.every(s=>/^[a-f0-9]{12}$/.test(s)));
  const pair=releasePairConfigs(verified);
  const workers={};
  for(const [i,lane] of ['successor','recovery'].entries()){
    const {stage,configs}=pair[lane];
    const change=s=>s.replace('verdictgames-r'+stage.pin.slice(0,12)+'-','verdictgames-r'+slots[i]+'-');
    workers[lane]={};
    for(const [role,config] of Object.entries(configs)){
      config.name=change(config.name);
      for(const service of config.services??[])service.service=change(service.service);
      if(role==='gateway')continue;
      const name=config.name;
      const prior=receipts.find(r=>r.name===name&&r.role===role&&r.lane===lane);
      check(prior&&/^[0-9a-f-]{36}$/.test(prior.version));
      const [settings,subdomain,dep,version]=await Promise.all(['settings','subdomain','deployments','versions/'+prior.version]
        .map(path=>read(name+'/'+path)));
      const saved=verifyPrivateBindings({config,role,settings,subdomain,deployment:dep.deployments[0],version,
        expected:prior.version,after:true});
      assert.deepEqual(identity(saved),identity(prior));
      workers[lane][role==='account'?'PRIVATE_APPLICATION':role.toUpperCase()]=identity(saved);
    }
  }
  return {pair,workers};
}

export function assembleActivation({candidate,live,staged,applicationBuild,deployment}){
  const {accountId,sourceProjectRef,cloudflareRouting}=live;
  const held={accountId,sourceProjectRef,cloudflareRouting,applicationBuild};
  const opened={candidate,id:digest(candidate)};
  const configs={active:held,successor:{...held,cloudflareRouting:staged.successor},
    recovery:{...held,cloudflareRouting:staged.recovery}};
  const config=attachHeldRoutes({accountId,sourceProjectRef,workerName:live.workerName},held,staged);
  const routePin=digest(buildCloudflareTransition(opened,configs));
  const approval=buildGatewayApproval(opened,config,routePin,deployment,candidate.from,candidate.until);
  return {held,staged,routePin,approval};
}

export async function publishVerifiedPair({env,mode,cursor,verified,receipt,privatePlan,receipts,slots,prior,live,
  bridge,expiredPair,previousRoutes,cloud,control,config,key,sql,quota,claim,initial,progress}){
  const {window,authorize,direct}=rolloutAuthority({env,mode,verified,prior,receipt,privatePlan});
  const {until}=window;
  check(env.CATALOGUE_HOSTED_BROWSE_ENABLED==='true'&&
    (env.CATALOGUE_HOSTED_EXTRA_BROWSE_ENABLED!=='true'||env.CATALOGUE_BROWSE_ORDER_KEY)&&
    rawDigest(env.CATALOGUE_RUNTIME_ADDRESSES)==='f63b85de17710ce7f691df50a64274ec8e6ee0a0ed59a47062df8ad12de52b17');
  const time=()=>check(Date.now()>=window.from&&Date.now()<until-300000);
  const readToken=env.CATALOGUE_PUBLISHER_CF_READ_TOKEN.trim();
  const writeToken=env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN.trim();
  const root=scriptRoot(config.accountId);
  const record=row=>appendFileSync(join(env.RUNNER_TEMP,'paired-public.jsonl'),json(row)+'\n',{mode:0o600});
  const request=async(path,body,token=readToken)=>{
    time();
    const response=await fetch(root+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+token,...(typeof body==='string'&&{'Content-Type':'application/json'})},body});
    check(response.ok);
    const data=await response.json();
    check(data.success===true&&data.result);
    return data.result;
  };
  const read=path=>request('scripts/'+path);
  const post=(path,body)=>request('scripts/'+path,body,writeToken);
  const current=async name=>(await read(name+'/deployments')).deployments[0];
  const dep=await current(gateway);
  const baseline=one(dep);
  check(baseline===live.cloudflareRouting.workers.GATEWAY.version&&one(await current(admission))===expiredPair.version);
  const guard=async()=>{
    time();
    const usage=await quota();
    check(usage.plan==='free'&&usage.scope==='account'&&usage.rowsWritten+25000<95000&&usage.rowsRead+500000<4500000);
    assert.deepEqual(await claim(),initial);
    const d=await current(gateway);
    check(one(d)===baseline&&d.id===dep.id&&one(await current(admission))===expiredPair.version&&
      await cloud.readDeployment()===prior.successor.workerVersion);
  };
  progress('private deployment readback');
  const {pair,workers}=await confirmPrivatePair({verified,receipts,slots,read});
  const {draft,runtime,modules}=verified.result;
  const candidate={...structuredClone(draft.candidate),...window};
  const history=await cloud.readDeploymentHistory();
  check(history[0].version===candidate.active.workerVersion);
  const base={livePair:expiredPair,acceptedBridge:{...bridge,deploymentId:history[0].id},completion:draft.frozenDocuments.seal};
  const input=final=>{
    const raw=json({...base,...(final&&{successorModuleSha256:modules.successor.contentSha256,
      rollbackModuleSha256:modules.recovery.contentSha256}),body:json(candidate)});
    const hash=rawDigest(raw);
    return {...env,...previousRoutes,SERVING_INTAKE:raw,SERVING_INTAKE_SHA256:hash,
      SERVING_INTAKE_MODE:final?'sign-and-queue':'verify-pin',
      ...(final&&{CATALOGUE_FROZEN_RESTORE_ONCE:json({head:env.GITHUB_SHA,intake:hash,...window})})};
  };
  progress('protected serving predecessor');
  await guard();
  const uploadBase=cursor?inactiveVersion(cursor,candidate.active,bridge.candidateSha256):candidate.active;
  await intake(input(false),cursor);
  const {build}=await import(pathToFileURL(env.ESBUILD_MODULE));
  const {createBLAKE3}=await import(pathToFileURL(resolve('ops/catalogue/staging/node_modules/hash-wasm/dist/index.umd.js'))).then(x=>x.default);
  const hasher=await createBLAKE3();
  const staged={};
  const previous=live.cloudflareRouting.clientAssets;
  // An existing delivery policy cannot be dropped or changed silently.
  check(!previous||previous===direct);
  check(!direct||previous===direct||env.PAIR_PUBLIC_REQUEST);
  const deliveries=direct&&runtime.map(r=>directDelivery(r,env.CATALOGUE_CLIENT_ADDRESSES,direct));
  let staticToken;
  if(deliveries){
    assert.deepEqual(deliveries[0],deliveries[1]);
    const seed=!previous&&env.PAIR_PUBLIC_REQUEST?async(path,size)=>{
      time();
      const url=new URL(path,'https://www.verdict.games');
      check(url.origin==='https://www.verdict.games'&&url.pathname===path);
      const response=await fetch(url,{headers:{'Accept-Encoding':'identity'},redirect:'error',credentials:'omit',signal:AbortSignal.timeout(8000)});
      return readAssetBytes(response,size);
    }:undefined;
    staticToken=await directSession({delivery:deliveries[0],seed,hasher,guard,
      session:manifest=>post(gateway+'/assets-upload-session',json({manifest})),
      bucket:(token,form)=>request('assets/upload?base64=true',form,token)});
  }
  for(const [i,lane] of ['successor','recovery'].entries()){
    progress('inactive gateway '+lane);
    const {manifest,receipt:client,pin,runtimePin}=runtime[i];
    const contents='import {overlayGateway} from "./ops/catalogue/edge/overlay-gateway.mjs";export default overlayGateway('+
      json(pin)+','+json({receipt:client,manifest,direct})+');';
    const bytes=(await build({stdin:{contents,resolveDir:process.cwd()},format:'esm',bundle:true,minify:true,
      write:false,external:['cloudflare:workers','node:*']})).outputFiles[0].contents;
    await guard();
    const jwt=direct&&i===0?staticToken:await (direct?directSession:runtimeUpload)({
      ...(direct?{delivery:deliveries[i],guard}:{runtime:runtime[i],addresses:env.CATALOGUE_RUNTIME_ADDRESSES}),hasher,
      session:manifest=>post(gateway+'/assets-upload-session',json({manifest})),
      bucket:(token,form)=>request('assets/upload?base64=true',form,token)});
    const saved=await stageGatewayVersion({config:pair[lane].configs.gateway,runtime:runtime[i],
      bytes,jwt,direct,baseline,read,post,guard,record});
    workers[lane].GATEWAY=identity(saved);
    staged[lane]={...live.cloudflareRouting,...(direct&&{clientAssets:direct}),pin,runtimePin,signedOrigin:manifest.generation,workers:workers[lane]};
  }
  progress('overlapping admission version');
  const overlap=await stageOverlappingAdmission({verified,baseline:expiredPair.version,read,post,guard,record});
  progress('retained asset pair');
  const versions=await stageRetainedCatalogue({verified,uploadBase,control,key,config,cloud,writeToken,readToken,
    deadline:until-300000,guard,record,progress});
  candidate.successor=versions.successor;
  candidate.servingRollback.release=versions.recovery;
  const {held,routePin,approval}=assembleActivation({candidate,live,staged,applicationBuild:receipt.applicationBuild,deployment:dep.id});
  const body=json(candidate),bodySha=rawDigest(body);
  let directCount=0;
  const activation=authorize({...env,...(direct&&{verifyDirect:async pin=>{
    check(pin===direct);
    directCount=await checkDelivery(deliveries[0],false);
  }}),CATALOGUE_PUBLISHER_MODE:'apply',CATALOGUE_PUBLISHER_STAGED_RELEASE:bodySha,
    CATALOGUE_SCOPED_WITHDRAWAL_BODY:body,CATALOGUE_PRIVATE_ROUTE:json(held),CATALOGUE_STAGED_ROUTES:json(staged),
    CATALOGUE_WITHDRAWAL_ROUTING_SHA256:routePin,
    CATALOGUE_HELD_BRIDGE:json({mode:'apply',head:env.GITHUB_SHA,body:bodySha,route:routePin,...window}),
    CATALOGUE_GATEWAY_ONCE:json({priorDeploymentId:dep.id,pin:digest(approval),...window})});
  progress('protected serving signature');
  await guard();
  await intake(input(true));
  progress('signed queue readback');
  const queued=await control.prepare('SELECT body,signature,candidate_sha256 FROM hosted_publication_candidate WHERE slot=1',4).bind().first();
  assert.deepEqual(openHostedPublication(queued,key).candidate,candidate);
  const ledger=await cloud.readLedger();
  check(ledger.epoch===candidate.active.epoch&&ledger.generation===candidate.active.generation&&ledger.pending===0);
  await verifyPublicationSource(candidate,sql,control);
  check(one(await current(admission))===overlap.baseline&&one(await current(gateway))===baseline&&
    (await read(admission+'/versions/'+overlap.version)).resources.script.etag===overlap.etag);
  progress('admission activation');
  time();
  const promoted=await post(admission+'/deployments',json({strategy:'percentage',versions:[{version_id:overlap.version,percentage:100}]}));
  const adm=await current(admission);
  check(adm.id===promoted.id&&one(adm)===overlap.version);
  record({phase:'admission',version:overlap.version,deployment:adm.id});
  progress('guarded public activation');
  const result=await publish(activation,false).catch(error=>{
    progress('guarded public activation / '+publicationPhase());
    throw error;
  });
  check(['accepted','reconciled'].includes(result.outcome)&&result.acceptedGeneration===candidate.successor.generation&&
    one(await current(gateway))===approval.next&&await cloud.readDeployment()===candidate.successor.workerVersion);
  const accepted=await claim();
  check(accepted.candidate_sha256===approval.candidate&&JSON.parse(accepted.receipt).pairedRoutes);
  if(direct){
    check(directCount===4);
    const count=previous?directCount:await checkDelivery(deliveries[0],true);
    record({phase:'direct',pin:direct,count});
  }
  record({phase:'accepted',candidate:approval.candidate,routePin,
    operation:env.PAIR_PUBLIC_REQUEST?'operator':'scheduled',head:env.GITHUB_SHA,run:env.GITHUB_RUN_ID,
    at:Date.now(),predecessor:candidate.active.generation,previousPages:candidate.predecessorPages,
    generation:candidate.successor.generation,recovery:candidate.servingRollback.release.generation,
    build:receipt.applicationBuild,pages:receipt.rendered.expires,catalogue:candidate.successor.expiresAt});
  return {outcome:'verified-pair-published',generation:candidate.successor.generation,recovery:candidate.servingRollback.release.generation,
    routePin,pages:receipt.rendered.expires};
}


export function publicRequest(env,now=Date.now()){
  const raw=env.PAIR_PUBLIC_REQUEST;
  check(typeof raw==='string'&&raw.length<6000&&rawDigest(raw)===env.CATALOGUE_PAIR_PUBLIC_ONCE&&
    !env.PRIVATE_PAIR_REQUEST&&!env.PAIR_REUSE_REVIEW&&env.GITHUB_ACTOR_ID==='175027490'&&
    env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_ACTOR&&env.GITHUB_RUN_ATTEMPT==='1'&&
    env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_REF==='refs/heads/main');
  const request=JSON.parse(raw);
  check(request.head===env.GITHUB_SHA&&request.from<=now&&now<request.until&&request.until-request.from<=3600000&&
    request.receipt.rendered.full===true&&Number.isSafeInteger(request.run)&&request.run>0&&
    Number.isSafeInteger(request.stagingRun)&&request.stagingRun>0&&request.stagingRun!==request.run);
  if (Object.hasOwn(request,'sourceHead')) {
    check(/^[a-f0-9]{40}$/.test(request.sourceHead) && request.sourceHead!==request.head &&
      Number.isSafeInteger(request.from) && Number.isSafeInteger(request.until) &&
      request.receipt.closedPages===undefined && /^[a-f0-9]{64}$/.test(request.readback) &&
      request.plan===request.receipt.reuseReview?.planPin && /^[a-f0-9]{64}$/.test(request.plan));
  }
  return request;
}

export async function publishReviewedArchive(options){
  const {env,live,expiredPair}=options;
  const request=publicRequest(env);
  const {receipt,slots,plan:privatePlan}=request;
  const raw=readFileSync(join(env.RUNNER_TEMP,'checked-stage','receipts.jsonl'),'utf8');
  check(rawDigest(raw)===request.readback);
  const records=raw.trim().split('\n').map(line=>JSON.parse(line));
  check(records.length===24&&records.every((row,i)=>i%2?
    row.phase==='verified'&&row.name===records[i-1].name:row.phase==='intent'&&row.plan===privatePlan));
  const verified=verifyPrivateRelease({directory:join(env.RUNNER_TEMP,'verified-input'),key:env.CATALOGUE_PAIR_STORAGE_KEY,
    receipt,expectedBuild:options.bridge.applicationBuild,predecessor:live.cloudflareRouting.signedOrigin,pages:expiredPair.pages,publicUntil:request.until});
  return publishVerifiedPair({...options,verified,receipt,privatePlan,receipts:records.filter((_,i)=>i%2),slots});
}
