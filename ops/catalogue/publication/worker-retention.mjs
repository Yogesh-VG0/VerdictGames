import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const roles=['account','origin','owner','search','explore','shell'];
const group=/^verdictgames-r([0-9a-f]{12})-(account|origin|owner|search|explore|shell)$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha=/^[a-f0-9]{64}$/;
const lanes=['successor','recovery'];
const name=(slot,role)=>'verdictgames-r'+slot+'-'+role;
const check=value=>assert.ok(value,'Unverified Worker inventory or route dependency');
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

// Read-only account scan. Include every retained gateway version, even if
// it never received traffic. Service bindings use names, not immutable IDs.
export async function workerInventory({read,gateway,accountId}){
  check(/^verdictgames-[a-z0-9-]+-gateway$/.test(gateway)&&/^[0-9a-f]{32}$/.test(accountId));
  const root='/accounts/'+accountId+'/workers/scripts';
  const get=async suffix=>{
    const response=await read(root+suffix,{method:'GET',redirect:'error'});
    check(response.success===true);
    return response;
  };
  async function snapshot(){
    const [scripts,deployments,versions]=await Promise.all([
      get(''),get('/'+gateway+'/deployments'),get('/'+gateway+'/versions?per_page=100')]);
    const ids=scripts.result.map(x=>x.id).sort();
    check((!scripts.result_info||scripts.result_info.total_count===ids.length)&&
      ids.includes(gateway)&&new Set(ids).size===ids.length);
    const current=deployments.result.deployments[0].versions;
    const retained=versions.result.items.map(x=>x.id);
    check(retained.length===versions.result_info.total_count&&new Set(retained).size===retained.length&&
      retained.every(id=>uuid.test(id))&&current.length===1&&current[0].percentage===100&&
      retained.includes(current[0].version_id));
    return {ids,retained,live:current[0].version_id};
  }
  const before=await snapshot();
  const versions=[];
  for(const id of before.retained){
    const {result}=await get('/'+gateway+'/versions/'+id);
    check(result.id===id&&Array.isArray(result.resources.bindings));
    const services=result.resources.bindings.filter(b=>b.type==='service').map(b=>b.service).sort();
    check(services.length>0&&services.every(s=>before.ids.includes(s)));
    versions.push({id,services});
  }
  assert.deepEqual(await snapshot(),before,'Worker inventory changed during retention check');
  return {...before,versions,accountId,gateway};
}

// A release group is indivisible. In particular the account service is
// referenced by ORIGIN, not directly by GATEWAY. Never recycle just leaves.
// An unreferenced group still needs a separately verified private isolation
// receipt covering incoming bindings, domains, routes and pending releases.
export function workerCapacity(inventory,staged){
  const {ids,versions,live,retained,gateway}=inventory;
  check(new Set(ids).size===ids.length&&ids.includes(gateway)&&retained.includes(live)&&
    new Set(retained).size===retained.length&&retained.every(id=>uuid.test(id))&&
    versions.length===retained.length&&versions.every((v,i)=>v.id===retained[i]));
  const groups=new Map();
  for(const id of ids){
    const [,slot,role]=group.exec(id)??[];
    if(!slot)continue;
    if(!groups.has(slot))groups.set(slot,{slot,roles:[],references:[]});
    groups.get(slot).roles.push(role);
  }
  for(const {id,services} of versions){
    check(services.length>0&&services.every(service=>ids.includes(service)));
    for(const service of new Set(services)){
      const [,slot]=group.exec(service)??[];
      if(!slot)continue;
      check(ids.includes(service));
      const refs=groups.get(slot).references;
      if(!refs.includes(id))refs.push(id);
    }
  }
  const protectedSlots=lanes.map(lane=>{
    const workers=staged[lane].workers;
    const slot=group.exec(workers.ORIGIN.name)?.[1];
    const v=versions.find(x=>x.id===workers.GATEWAY.version);
    check(slot&&workers.GATEWAY.name===gateway&&v&&
      (lane==='successor'?v.id===live:v.id!==live)&&roles.every(role=>{
        const service=name(slot,role);
        return ids.includes(service)&&workers[role==='account'?'PRIVATE_APPLICATION':role.toUpperCase()].name===service&&
          (role==='account'||v.services.includes(service));
      }));
    return slot;
  });
  check(protectedSlots[0]!==protectedSlots[1]);
  const slots=[...groups.values()];
  const unreferenced=slots.filter(s=>!s.references.length&&s.roles.length===roles.length).map(s=>s.slot);
  return {inventoryPin:digest(inventory),used:ids.length,free:100-ids.length,
    freshPairs:Math.max(0,Math.floor((100-ids.length)/12)),protectedSlots,slots,unreferenced};
}

// A retirement review lists every historical gateway version that would
// lose rollback support. This is never a deletion or permission to deploy.
export function reviewWorkerRetirement({inventory,staged,slots}){
  const capacity=workerCapacity(inventory,staged);
  const protectedVersions=lanes.map(lane=>staged[lane].workers.GATEWAY.version);
  check(Array.isArray(slots)&&slots.length===2&&new Set(slots).size===2);
  const groups=slots.map(slot=>{
    const entry=capacity.slots.find(s=>s.slot===slot);
    check(entry?.roles.length===roles.length&&!capacity.protectedSlots.includes(slot)&&
      !entry.references.some(v=>protectedVersions.includes(v)));
    return {slot,services:roles.map(role=>name(slot,role)),retireGatewayVersions:entry.references};
  });
  const plan={inventoryPin:capacity.inventoryPin,protectedVersions,groups};
  return {...plan,reviewPin:digest(plan)};
}

export function planWorkerReuse({inventory,staged,pins,isolated=[],retirement}){
  check(pins.successor!==pins.recovery);
  // Never infer retirement from age or a gateway's current traffic weight.
  const reviewed=retirement?reviewWorkerRetirement({inventory,staged,slots:retirement.slots}):null;
  if(reviewed)check(reviewed.reviewPin===retirement.reviewPin);
  const capacity=workerCapacity(inventory,staged);
  const selected=new Set();
  let additional=0;
  const jobs=[];
  for(const lane of lanes){
    const pin=pins[lane];
    check(sha.test(pin));
    const available=isolated.find(item=>!selected.has(item.slot)&&
      (reviewed?reviewed.groups.some(g=>g.slot===item.slot):capacity.unreferenced.includes(item.slot))&&
      item.inventoryPin===capacity.inventoryPin&&item.privateOnly===true&&
      item.externalReferences===0&&item.pending===false);
    if(reviewed)check(available);
    const slot=available?.slot??pin.slice(0,12);
    check(!selected.has(slot)&&!capacity.protectedSlots.includes(slot));
    selected.add(slot);
    if(!available){
      check(!capacity.slots.some(s=>s.slot===slot));
      additional+=roles.length;
    }
    for(const role of roles)jobs.push({lane,role,service:name(slot,role),pin,reuse:!!available});
  }
  check(additional<=capacity.free);
  return {inventoryPin:capacity.inventoryPin,additional,remaining:capacity.free-additional,jobs,
    retiredVersions:reviewed?.groups.flatMap(g=>g.retireGatewayVersions)??[]};
}
