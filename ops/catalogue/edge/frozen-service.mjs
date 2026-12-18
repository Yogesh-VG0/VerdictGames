import {shellWindow} from './read-admission.mjs';

const sha=/^[a-f0-9]{64}$/;
const reject=()=>new Response(null,{status:503,headers:{'cache-control':'private, no-store',
  'cdn-cache-control':'no-store','x-robots-tag':'noindex'}});

// Only immutable, independently compiled windows. Never advance a lease using
// the clock alone. No caller-provided pack, clock, header or fall-through.
// Apply build-produced sparse replacements only to the serialized public
// projection. Never mutate a pack still in use by an earlier request.
export function applyProjection(base,changes){
  const next={...base};
  for(const [path,value] of changes){
    if(!path.length||['generation','issued','expires','partition'].includes(path[0]))throw Error('Invalid patch');
    let target=next,prior=base;
    for(const k of path.slice(0,-1)){
      if(!Object.hasOwn(prior,k)||['__proto__','constructor','prototype'].includes(k))throw Error('Unknown path');
      if(target[k]===prior[k])target[k]=Array.isArray(prior[k])?[...prior[k]]:{...prior[k]};
      target=target[k];prior=prior[k];
    }
    const k=path.at(-1);
    if(!Object.hasOwn(target,k)||['__proto__','constructor','prototype'].includes(k))throw Error('Unknown field');
    target[k]=value;
  }
  return next;
}

export function frozenService(factory,pack,proof,role,clock=Date.now) {
  const {generation,windows,certificateExpires,pin}=proof;
  const owner=role==='OWNER';
  if(!['SEARCH','EXPLORE','OWNER'].includes(role)||!sha.test(pin)||!sha.test(generation)||
    generation!==pack.generation||!Number.isSafeInteger(certificateExpires)||
    !Array.isArray(windows)||!windows.length||windows.length>480||
    windows.some(([issued,expires,key],i)=>!Number.isSafeInteger(issued)||
      !Number.isSafeInteger(expires)||!sha.test(key)||expires!==issued+300000||
      expires>certificateExpires||(i && issued!==windows[i-1][0]+180000))||
    pack.issued!==windows[0][0]||pack.expires!==windows[0][1])
    throw Error('Invalid frozen service');
  let selected,handler;
  return {async fetch(request,env){
    try{
      const now=clock();
      const index=Math.min(windows.length-1,Math.floor((now-pack.issued)/180000));
      if(index<0||!windows[index])return reject();
      const [issued,expires,key,variant]=windows[index];
      const current=()=>clock()>=issued && clock()<expires && env.FROZEN_LEASE_PIN===pin &&
        env.PUBLIC_CATALOGUE_GENERATION===generation&&env.READ_ADMISSION_GENERATION===generation&&
        env.SHELL_GROUP_VISIBILITY==='1'&&env[owner?'OWNER_CARD_PIN':'QUERY_PACK_PIN']===windows[0][2];
      if(!current())return reject();
      if(selected!==index){
        const data=applyProjection(pack,proof.variants[variant]);
        handler=factory({...data,issued,expires},key);
        selected=index;
      }
      const scoped=Object.create(env,{[owner?'OWNER_CARD_PIN':'QUERY_PACK_PIN']:{value:key}});
      // Query handlers check the same shared authority immediately before
      // returning results. Owner projections also require fresh Auth and RLS.
      const response=await handler.fetch(request,scoped);
      if(owner&&response.status===200&&request.method==='GET'&&new URL(request.url).pathname!=='/api/library/stats'){
        const window=shellWindow(clock());
        if(!window||await env.READ_ADMISSION.getByName('catalogue-r4-projection').confirmShell(generation,window.start)!==true||
           clock()>=window.deadline){
          await response.body?.cancel();return reject();
        }
      }
      if(!current()){await response.body?.cancel();return reject()}
      return response;
    }catch{return reject()}
  }};
}
