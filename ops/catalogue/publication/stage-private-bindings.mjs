import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {planWorkerReuse,isolatedWorkerGroups,reviewWorkerRetirement} from './worker-retention.mjs';

const sha=/^[a-f0-9]{64}$/;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const check=value=>assert.ok(value,'Unverified private staging bindings');
const lanes=['recovery','successor'];
const edges={
  account:{},origin:{SIGNED_CATALOGUE:'signed',PRIVATE_APPLICATION:'account'},
  owner:{APP:'origin'},search:{APP:'origin'},explore:{APP:'origin'},shell:{APP:'origin',OWNER:'owner'},
  gateway:{SHELL:'shell',OWNER:'owner',SEARCH:'search',EXPLORE:'explore',ORIGIN:'origin'}
};
const roles=Object.keys(edges);
const read=file=>JSON.parse(readFileSync(file,'utf8'));

// Inputs are existing private stage artifacts. Do not copy credentials,
// patch the original files or make any Cloudflare calls from this process.
export function readPairConfigs(root){
  const pair={};
  for(const lane of lanes){
    const stage=read(join(root,'service-pair',lane,'stage.json'));
    check(sha.test(stage.pin)&&stage.account==='verdictgames-r'+stage.pin.slice(0,12)+'-account');
    const configs={};
    for(const role of roles){
      const dir=role==='account'?join(root,'service-pair',stage.account):
        join(root,role==='shell'?'renew':'service-pair',lane,role.toUpperCase());
      configs[role]=read(join(dir,'wrangler.json'));
    }
    pair[lane]={stage,configs};
  }
  return pair;
}

export function planStagingBindings({pair,inventory,staged,isolated,retirement}){
  const pins=Object.fromEntries(lanes.map(lane=>[lane,pair[lane].stage.pin]));
  const allocation=planWorkerReuse({inventory,staged,isolated,retirement,pins});
  const jobs=[];
  check(pair.successor.stage.generation!==pair.recovery.stage.generation&&
    pair.successor.stage.applicationBuild===pair.recovery.stage.applicationBuild);
  for(const lane of lanes){
    const {stage,configs}=pair[lane];
    check(sha.test(stage.generation)&&sha.test(stage.applicationBuild)&&lanes.every(l=>
      staged[l].pin!==stage.pin&&staged[l].signedOrigin!==stage.generation));
    const names=Object.fromEntries(allocation.jobs.filter(j=>j.lane===lane).map(j=>[j.role,j.service]));
    const old=role=>role==='gateway'?inventory.gateway:role==='signed'?'verdictgames-offline-scoped-preview':
      'verdictgames-r'+stage.pin.slice(0,12)+'-'+role;
    for(const role of roles){
      const cfg=configs[role];
      check(cfg.name===old(role)&&cfg.vars.RELEASE_PIN===stage.pin&&
        cfg.vars.PUBLIC_CATALOGUE_GENERATION===stage.generation&&cfg.workers_dev===false&&
        cfg.preview_urls===false&&cfg.observability.enabled===false&&
        !['route','routes','triggers','migrations','env','tail_consumers','queues'].some(k=>Object.hasOwn(cfg,k)));
      const required=edges[role];
      const input=cfg.services??[];
      assert.deepEqual(input.map(b=>b.binding).sort(),Object.keys(required).sort());
      const services=input.map(binding=>{
        const target=required[binding.binding];
        assert.deepEqual(binding,{binding:binding.binding,service:old(target)});
        return {...binding,service:names[target]??old(target)};
      });
      const name=names[role]??old(role);
      const patch={name,...(cfg.services?{services}:{})};
      jobs.push({lane,role,action:role==='gateway'?'upload-version-only':'private-stage',
        before:hash(cfg),after:hash({...cfg,...patch}),patch});
    }
  }
  const priorVersions=allocation.jobs.filter(j=>j.reuse).map(job=>{
    const group=isolated.find(i=>job.service.startsWith('verdictgames-r'+i.slot+'-'));
    const index=['account','origin','owner','search','explore','shell'].indexOf(job.role);
    return group?.versions?.[index];
  });
  const plan={allocation,jobs,priorVersions};
  return {...plan,planPin:hash(plan)};
}

// A staging adapter can use this only after obtaining the independently
// reviewed pin from its protected dispatch. No deployment is attempted here.
export function approvedStagingConfigs(input,approval,now=Date.now()){
  const plan=planStagingBindings(input);
  if(plan.priorVersions.length){
    check(input.retirement && input.incoming && input.zones && input.queue);
    const retirement=reviewWorkerRetirement({...input,slots:input.retirement.slots});
    const isolated=isolatedWorkerGroups({...input,retirement,now});
    assert.deepEqual(input.isolated,isolated);
    check(plan.priorVersions.length===12);
  }
  check(approval?.pin===plan.planPin&&approval.inventoryPin===plan.allocation.inventoryPin&&
    Number.isSafeInteger(approval.from)&&Number.isSafeInteger(approval.until)&&
    approval.from<=now&&now<approval.until&&approval.until-approval.from<=3600000);
  return plan.jobs.map(({lane,role,action,patch,after})=>{
    const config=structuredClone({...input.pair[lane].configs[role],...patch});
    check(hash(config)===after);
    return {lane,role,action,config};
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [root,inventory,routing,output,review]=process.argv.slice(2);
  check(output);
  const {isolated,retirement}=review?read(review):{};
  const plan=planStagingBindings({pair:readPairConfigs(root),inventory:read(inventory),
    staged:read(routing).staged,isolated,retirement});
  writeFileSync(output,JSON.stringify(plan),{flag:'wx',mode:0o600});
  console.log(JSON.stringify({outcome:'review-only',pin:plan.planPin,remaining:plan.allocation.remaining}));
}
