import {createHash} from 'node:crypto';
import {applyProjection} from '../edge/frozen-service.mjs';
import assert from 'node:assert/strict';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const roles=['SEARCH','EXPLORE','OWNER'];
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);

export function projectionDiff(base,next){
  const out=[];
  function visit(a,b,path){
    if(a===b)return;
    if(a&&b&&typeof a==='object'&&typeof b==='object'&&Array.isArray(a)===Array.isArray(b)&&
        JSON.stringify(Object.keys(a))===JSON.stringify(Object.keys(b))){
      for(const k of Object.keys(a))visit(a[k],b[k],[...path,k]);
    }else out.push([path,b]);
  }
  visit(base,next,[]);
  assert.deepEqual(applyProjection(base,out),next);
  return out;
}

// Private build only. Rebuild every interval from one verified frozen
// snapshot. Encode time-dependent changes relative to the first interval.
// A different source, expiry or policy requires a new protected release.
export async function prepareFrozenWindows({source,readVerifiedSource,compile,start,count}) {
  const {generation,revision,epoch,certificateExpires,ordersExpire}=source;
  const same=async()=>assert.deepEqual(await readVerifiedSource(),source,'Frozen source drift');
  assert.ok([generation,revision,source.build,source.ordersPin].every(hex)&&
    [epoch,certificateExpires,ordersExpire,start,count].every(Number.isSafeInteger)&&
    epoch>=0&&source.ownerCards===true&&count>0&&count<=480&&source.count>0&&
    start+(count-1)*180000+300000<=Math.min(ordersExpire,certificateExpires),'Invalid frozen source');
  await same();
  const baseline=[],variants=roles.map(()=>[]);
  const windows=[];
  for(let i=0;i<count;i++){
    const issued=start+180000*i,expires=issued+300000;
    const result=await compile({source,issued,expires});
    assert.ok(result.revision===revision&&result.epoch===epoch&&result.ordersPin===source.ordersPin,
      'Frozen projection drift');
    const stable=[],pins=[],indexes=[];
    for(const role of roles){
      const value=result[role];
      assert.ok(value.generation===generation && value.issued===issued && value.expires===expires &&
        (role==='OWNER'?value.cards&&Array.isArray(value.shapes):value.partition===(role==='SEARCH'?'search':'genre')),
      'Invalid rebuilt interval');
      const body={...value};
      delete body.issued;delete body.expires;
      const index=stable.length;
      stable.push(digest(body));
      let offset=variants[index].findIndex(v=>v.hash===stable[index]);
      if(offset<0){
        const clean=JSON.parse(JSON.stringify(body));
        baseline[index]??=clean;
        offset=variants[index].push({hash:stable[index],changes:projectionDiff(baseline[index],clean)})-1;
      }
      indexes.push(offset);
      pins.push(digest(value));
    }
    windows.push({issued,expires,pins,indexes});
  }
  await same();
  return {source,windows,variants,pin:digest([source,windows,variants])};
}

export function frozenRoleProof(plan,role,data) {
  const i=roles.indexOf(role);
  const {source,windows,variants,pin}=plan;
  const body={...data};delete body.issued;delete body.expires;
  assert.ok(i!==-1 && pin===digest([source,windows,variants])&&source.generation===data.generation&&
    digest(body)===variants[i][0].hash&&digest(data)===windows[0].pins[i],'Wrong frozen bundle');
  for(const variant of variants[i])assert.equal(digest(applyProjection(body,variant.changes)),variant.hash);
  return {pin,generation:source.generation,certificateExpires:source.certificateExpires,
    variants:variants[i].map(v=>v.changes),
    windows:windows.map(w=>[w.issued,w.expires,w.pins[i],w.indexes[i]])};
}
