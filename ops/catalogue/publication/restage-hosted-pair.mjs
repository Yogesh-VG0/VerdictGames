import {checkFrozenRenewal,nextRetirement,renewalPolicy} from './paired-renewal-policy.mjs';
import {workerInventory} from './worker-retention.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {appendFileSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {inspectWorkerIsolation} from './worker-retention.mjs';
import {reviewPairReuse,readIsolationApi} from './review-pair-reuse.mjs';
import {verifyPrivateRelease} from './verify-private-release.mjs';
import {stagePrivatePair} from './stage-private-pair.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const check=value=>assert.ok(value,'Invalid private staging request');
const pin=/^[0-9a-f]{64}$/;
const gateway='verdictgames-held-9a158de8-gateway';

export function privateRequest(env,now=Date.now()){
  const raw=env.PRIVATE_PAIR_REQUEST;
  check(env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_ACTOR_ID==='175027490'&&
    env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_ACTOR&&env.GITHUB_RUN_ATTEMPT==='1'&&
    env.GITHUB_REPOSITORY==='Yogesh-VG0/VerdictGames'&&env.GITHUB_REF==='refs/heads/main'&&
    env.CATALOGUE_PUBLISHER_ENABLED==='false'&&env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true'&&
    !env.PAIR_FEED_SLOT&&!env.PAIR_REUSE_REVIEW&&typeof raw==='string'&&raw.length<6000&&
    hash(raw)===env.CATALOGUE_PAIR_PRIVATE_ONCE);
  const request=JSON.parse(raw);
  const {from,until,head,run,review,receipt,plan}=request;
  check(Number.isSafeInteger(from)&&Number.isSafeInteger(until)&&from<=now&&now<until&&
    until-from<=3600000&&head===env.GITHUB_SHA&&/^[0-9a-f]{40}$/.test(head)&&
    Number.isSafeInteger(run)&&run>0&&receipt.rendered.full===true&&receipt.pages>until+300000&&
    receipt.rendered.expires>receipt.pages+3600000&&review.slots.length===2&&
    review.slots.every(slot=>/^[a-f0-9]{12}$/.test(slot))&&
    [plan,review.reviewPin,review.versionsPin,receipt.artifactSha256].every(x=>pin.test(x)));
  return request;
}

export function wranglerPrivateDeploy({accountId,token,runner,cli}){
  return ({name,dir})=>{
    check(/^verdictgames-r[a-f0-9]{12}-(account|origin|owner|search|explore|shell)$/.test(name));
    check(resolve(dir)===join(runner,name)&&/^[a-f0-9]{32}$/.test(accountId)&&token);
    const stdout=execFileSync(process.execPath,[cli,'deploy','--config',join(dir,'wrangler.json')],{
      cwd:dir,stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:150000,
      env:{PATH:process.env.PATH,HOME:runner,TMPDIR:runner,CI:'true',NO_COLOR:'1',WRANGLER_SEND_METRICS:'false',
        CLOUDFLARE_ACCOUNT_ID:accountId,CLOUDFLARE_API_TOKEN:token}});
    const versions=[...stdout.matchAll(/Current Version ID: ([a-f0-9-]{36})/g)];
    check(versions.length===1&&stdout.includes('Uploaded '+name));
    return versions[0][1];
  };
}

export async function restageHostedPair({env,staged,accountId,active,pages,readQueue,routes,quota,progress,routine}){
  const validate=()=>routine?renewalPolicy(env,routine.mode):privateRequest(env);
  const grant=validate();
  const receipt=routine?.receipt??grant.receipt;
  const archive={directory:routine?env.RUNNER_TEMP:join(env.RUNNER_TEMP,'verified-input'),key:env.CATALOGUE_PAIR_STORAGE_KEY,
    receipt,expectedBuild:JSON.parse(env.CATALOGUE_PRIVATE_ROUTE).applicationBuild,
    predecessor:active.generation,pages};
  const verified=verifyPrivateRelease(archive);
  assert.deepEqual(verified.result.draft.candidate.active,active);
  const read=readIsolationApi(accountId,env.CATALOGUE_PUBLISHER_CF_READ_TOKEN.trim(),progress);
  let request=grant;
  if(routine){
    const from=Date.now();
    checkFrozenRenewal({policy:grant,verified,prior:routine.prior,now:from});
    const inventory=await workerInventory({read,accountId,gateway});
    const review=await nextRetirement({policy:grant,inventory,staged,read,now:from});
    request={review,from,until:from+3600000};
  }
  const {review}=request;
  const {input,plan}=await reviewPairReuse({verified,read,staged,accountId,readQueue,approval:review});
  if(!routine)check(plan.planPin===request.plan);
  const approval={artifact:receipt.artifactSha256,pin:plan.planPin,inventoryPin:plan.allocation.inventoryPin,
    from:request.from,until:request.until};
  const runner=join(env.RUNNER_TEMP,'private-pair');
  mkdirSync(runner,{mode:0o700});
  const record=row=>appendFileSync(join(runner,'receipts.jsonl'),JSON.stringify(row)+'\n',{mode:0o600});
  const deploy=wranglerPrivateDeploy({accountId,runner,token:env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN.trim(),
    cli:resolve('ops/catalogue/staging/node_modules/wrangler/bin/wrangler.js')});
  const get=async suffix=>{
    const response=await read('/accounts/'+accountId+'/workers/scripts/'+suffix,{method:'GET',redirect:'error'});
    check(response.success);
    return response.result;
  };
  const deployment=async name=>(await get(name+'/deployments')).deployments[0];
  const observe=async name=>{
    const dep=await deployment(name);
    const versionId=dep.versions[0].version_id;
    check(/^[0-9a-f-]{36}$/.test(versionId));
    const [settings,subdomain,version]=await Promise.all(['settings','subdomain','versions/'+versionId].map(s=>get(name+'/'+s)));
    return {settings,subdomain,deployment:dep,version};
  };
  const guard=async({receipts})=>{
    validate();
    const current=await deployment(gateway);
    check(current.versions.length===1&&current.versions[0].percentage===100&&current.versions[0].version_id===input.inventory.live);
    const queue=await readQueue();
    assert.deepEqual({...queue,at:input.queue.at},input.queue);
    if(receipts.length%6===0){
      await routes();
      const usage=await quota();
      check(usage.scope==='account'&&usage.plan==='free'&&usage.rowsWritten+25000<95000&&usage.rowsRead+32000<4500000);
    }
  };
  const rescan=()=>inspectWorkerIsolation({read,inventory:input.inventory,staged,slots:review.slots,readQueue});
  const receipts=await stagePrivatePair({archive,root:runner,input,approval,observe,guard,deploy,record,rescan});
  return {outcome:'private-only',artifact:approval.artifact,plan:approval.pin,slots:review.slots,receipts};
}
