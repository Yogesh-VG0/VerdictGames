import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const roles=['GATEWAY','ORIGIN','SHELL','OWNER','SEARCH','EXPLORE'];
const aliases=['verdict.games','www.verdict.games'];
const sha=/^[a-f0-9]{64}$/;
const id=/^[a-f0-9]{32}$/;
const version=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const valid=(pattern,value)=>typeof value==='string'&&pattern.test(value);
const requireMatch=ok=>assert.ok(ok,'Cloudflare publication routing is incomplete or has drifted');

export const validRoutingVersion=value=>valid(/^(?:dpl_[a-zA-Z0-9]{6,}|cf_[a-f0-9]{64})$/,value);

// Only the protected publisher configuration supplies this manifest. Bind the
// signed route to all six immutable Worker versions, not to mutable script names.
export function cloudflareRouteIdentity({accountId,cloudflareRouting:route}){
  requireMatch(valid(id,accountId)&&valid(id,route?.zoneId)&&valid(sha,route.pin));
  const workers=roles.map(role=>{
    const w=route.workers?.[role];
    requireMatch(valid(/^verdictgames-[a-z0-9-]{1,48}$/,w?.name)&&
      valid(version,w.version)&&valid(sha,w.etag));
    return [role,w.name,w.version,w.etag];
  });
  requireMatch(new Set(workers.map(w=>w[1])).size===roles.length);
  return 'cf_'+createHash('sha256').update(JSON.stringify([accountId,route.zoneId,aliases,route.pin,workers])).digest('hex');
}

// A private rehearsal cannot mint a routing proof. The production verifier
// always requires both custom domains and both public origin checks.
export async function verifyPrivateBindings(config,token,send=fetch){
  await inspectBindings(config,token,null,send,false);
  return {privateOnly:true,services:roles.length};
}

export async function verifyCloudflareRouting(config,token,release,send=fetch){
  const routingVersion=await inspectBindings(config,token,release,send,true);
  const response=await send('https://verdict.games/',{method:'HEAD',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
  requireMatch(response.status===308&&response.headers.get('location')==='https://www.verdict.games/'&&
    /\bno-store\b/i.test(response.headers.get('cache-control')??''));
  const canonical=await send('https://www.verdict.games/',{method:'HEAD',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
  requireMatch(canonical.status===200&&canonical.headers.get('content-type')?.startsWith('text/html'));
  return {routingVersion,origin:'https://verdict.games'};
}

async function inspectBindings(config,token,release,send,publicTraffic){
  const routingVersion=cloudflareRouteIdentity(config);
  requireMatch(valid(/^[A-Za-z0-9_-]{20,}$/,token)&&(!release||release.routingVersion===routingVersion));
  const {zoneId,pin,workers}=config.cloudflareRouting;
  const zone='/zones/'+zoneId;
  const account='/accounts/'+config.accountId+'/workers';
  async function read(path,list=false){
    const response=await send('https://api.cloudflare.com/client/v4'+path,{
      method:'GET',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+token,Accept:'application/json'}
    });
    if(response.status!==200){await response.body?.cancel();throw Error('Cloudflare routing read failed HTTP '+response.status)}
    const {success,result,result_info:info}=await response.json();
    requireMatch(success===true&&result!=null);
    if(list)requireMatch(Array.isArray(result)&&info?.page===1&&info.total_count===result.length);
    return result;
  }
  async function domains(){
    const [z,routes,domains]=await Promise.all([read(zone),read(zone+'/workers/routes'),read(account+'/domains?per_page=100',true)]);
    requireMatch(z.id===zoneId&&z.account?.id===config.accountId&&z.name===aliases[0]&&
      z.status==='active'&&z.paused===false&&Array.isArray(routes)&&routes.length===0);
    const relevant=domains.filter(d=>d.zone_id===zoneId||aliases.includes(d.hostname)||
      roles.some(role=>d.service===workers[role].name));
    if(!publicTraffic)return requireMatch(relevant.length===0);
    requireMatch(relevant.length===2&&aliases.every(host=>relevant.some(d=>d.hostname===host&&
      d.zone_id===zoneId&&d.service===workers.GATEWAY.name&&d.environment==='production')));
  }
  await domains();
  async function check(role){
    const w=workers[role], root=account+'/scripts/'+w.name;
    async function current(){
      const weights=(await read(root+'/deployments')).deployments?.[0]?.versions;
      requireMatch(weights?.length===1&&weights[0].percentage===100&&weights[0].version_id===w.version);
    }
    await current();
    const [v,sub]=await Promise.all([read(root+'/versions/'+w.version),read(root+'/subdomain')]);
    requireMatch(sub.enabled===false&&sub.previews_enabled===false&&v.id===w.version&&v.resources?.script?.etag===w.etag);
    const bindings=v.resources.bindings;
    requireMatch(Array.isArray(bindings));
    const pins=bindings.filter(b=>b.name==='RELEASE_PIN');
    requireMatch(pins.length===1&&pins[0].type==='plain_text'&&pins[0].text===pin);
    const services=bindings.filter(b=>b.type==='service');
    const required=role==='GATEWAY'?roles.slice(1):role==='ORIGIN'?[]:role==='SHELL'?['APP','OWNER']:['APP'];
    requireMatch(services.length===required.length&&required.every(name=>services.some(b=>
      b.name===name&&b.service===workers[name==='APP'?'ORIGIN':name].name&&
      b.environment==='production'&&!b.entrypoint)));
    return current;
  }
  const checks=await Promise.all(roles.map(check));
  // Verify version-scoped and mutable settings together before every use.
  await Promise.all(checks.map(check=>check()));
  await domains();
  return routingVersion;
}
