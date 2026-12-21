import assert from 'node:assert/strict';
import {directSettings} from './verified-client-assets.mjs';
import {createHash} from 'node:crypto';

// A JSON deployment config cannot set this capability. Only the verified
// withdrawal transition may select a bridge with no catalogue write secrets.
export const verifiedFrozenControls=Symbol('verified frozen withdrawal controls');
const roles=['GATEWAY','ORIGIN','SHELL','OWNER','SEARCH','EXPLORE'];
const boundRoles=route=>route?.workers&&Object.hasOwn(route.workers,'PRIVATE_APPLICATION')?
  [...roles,'PRIVATE_APPLICATION']:roles;
const aliases=['verdict.games','www.verdict.games'];
const sha=/^[a-f0-9]{64}$/;
const id=/^[a-f0-9]{32}$/;
const version=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const valid=(pattern,value)=>typeof value==='string'&&pattern.test(value);
const requireMatch=ok=>assert.ok(ok,'Cloudflare publication routing is incomplete or has drifted');

export const validRoutingVersion=value=>valid(/^(?:dpl_[a-zA-Z0-9]{6,}|cf_[a-f0-9]{64})$/,value);

// Only the protected publisher configuration supplies this manifest. Bind the
// signed route to every immutable Worker version, not to mutable script names.
export function cloudflareRouteIdentity({accountId,cloudflareRouting:route}){
  requireMatch(valid(id,accountId)&&valid(id,route?.zoneId)&&valid(sha,route.pin));
  const selected=boundRoles(route);
  if(selected!==roles)requireMatch(valid(sha,route.runtimePin));
  const workers=selected.map(role=>{
    const w=route.workers?.[role];
    requireMatch(valid(/^verdictgames-[a-z0-9-]{1,48}$/,w?.name)&&
      valid(version,w.version)&&valid(sha,w.etag));
    return [role,w.name,w.version,w.etag];
  });
  requireMatch(new Set(workers.map(w=>w[1])).size===selected.length);
  const identity=[accountId,route.zoneId,aliases,route.pin,workers];
  if(Object.hasOwn(route,'signedOrigin')){
    requireMatch(valid(sha,route.signedOrigin)&&!workers.some(([,name])=>name==='verdictgames-offline-scoped-preview'));
    identity.push(['SIGNED_CATALOGUE',route.signedOrigin]);
  }
  if(Object.hasOwn(route,'runtimePin')){
    requireMatch(valid(sha,route.runtimePin)&&valid(sha,route.signedOrigin));
    identity.push(['APP_RUNTIME_BYTES',route.runtimePin]);
  }
  if(Object.hasOwn(route,'freezeControls')){
    requireMatch(selected!==roles&&valid(sha,route.freezeControls)&&valid(sha,route.signedOrigin));
    identity.push(['FROZEN_SOURCE_ONLY',route.freezeControls]);
  }
  if(Object.hasOwn(route,'clientAssets')){
    requireMatch(valid(sha,route.clientAssets)&&valid(sha,route.freezeControls)&&selected!==roles);
    identity.push(['DIRECT_CLIENT',route.clientAssets]);
  }
  return 'cf_'+createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

// A private rehearsal cannot mint a routing proof. The production verifier
// always requires both custom domains and both public origin checks.
export async function verifyPrivateBindings(config,token,send=fetch){
  await inspectBindings(config,token,null,send,false);
  return {privateOnly:true,services:boundRoles(config.cloudflareRouting).length};
}

// Keep both hostnames on one gateway script. Versioned gateway bindings must
// never resolve to a secondary service also used by a different generation.
export function requireIsolatedGatewayVersions(configs){
  const [active]=configs;
  const versions=new Set(), services=new Set();
  requireMatch(configs.length>=2);
  for(const config of configs){
    cloudflareRouteIdentity(config);
    const {workers,zoneId,runtimePin}=config.cloudflareRouting;
    requireMatch(config.accountId===active.accountId&&zoneId===active.cloudflareRouting.zoneId&&
      valid(sha,runtimePin)&&workers.GATEWAY.name===active.cloudflareRouting.workers.GATEWAY.name&&
      !versions.has(workers.GATEWAY.version));
    versions.add(workers.GATEWAY.version);
    for(const role of boundRoles(config.cloudflareRouting).slice(1)){
      requireMatch(!services.has(workers[role].name));
      services.add(workers[role].name);
    }
  }
}

// Read the uploaded gateway version directly, without assigning it traffic.
// Only the incumbent gateway may be deployed. Its own services and the new
// isolated secondaries must already be pinned and privately deployed.
export async function verifyPrivateStagedBindings(config,incumbent,token,send=fetch){
  requireIsolatedGatewayVersions([incumbent,config]);
  requireMatch(config.cloudflareRouting.signedOrigin!==incumbent.cloudflareRouting.signedOrigin);
  await inspectBindings(incumbent,token,null,send,false);
  await inspectBindings(config,token,null,send,false,incumbent.cloudflareRouting.workers.GATEWAY.version);
  return {privateOnly:true,stagedGateway:true,services:boundRoles(config.cloudflareRouting).length};
}

// During a fenced transition both hostnames still belong to the incumbent.
// Inspect the non-serving version and its private services without issuing a
// routing proof for it. Live verification remains mandatory after promotion.
export async function inspectStagedGateway(config,incumbent,token,send=fetch,through=0){
  requireIsolatedGatewayVersions([incumbent,config]);
  requireMatch(config.cloudflareRouting.signedOrigin!==incumbent.cloudflareRouting.signedOrigin);
  await inspectBindings(config,token,null,send,true,incumbent.cloudflareRouting.workers.GATEWAY.version,through);
}

// Expired applications must remain closed while both replacement lanes are
// inspected. This proof is only for the predecessor of a sealed table swap.
export async function verifyClosedPredecessor(config,token,release,send=fetch){
  requireMatch(valid(sha,config.cloudflareRouting.freezeControls) &&
    config[verifiedFrozenControls]===config.cloudflareRouting.freezeControls);
  const routingVersion=await inspectBindings(config,token,release,send,true);
  for(const host of ['verdict.games','www.verdict.games']){
    const response=await send('https://'+host+'/',{method:'HEAD',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
    requireMatch(response.status===503 && !response.headers.has('location') &&
      !response.headers.has('x-verdict-generation') && !response.headers.has('set-cookie') &&
      response.headers.get('cdn-cache-control')==='no-store' &&
      response.headers.get('cache-control')?.split(',').map(s=>s.trim()).includes('no-store'));
  }
  return {routingVersion,origin:'https://verdict.games',expiredClosed:true};
}

async function inspectPublicRoute(config,token,release,send=fetch){
  const routingVersion=await inspectBindings(config,token,release,send,true);
  const response=await send('https://verdict.games/',{method:'HEAD',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
  requireMatch(response.status===308&&response.headers.get('location')==='https://www.verdict.games/'&&
    /\bno-store\b/i.test(response.headers.get('cache-control')??''));
  const canonical=await send('https://www.verdict.games/',{method:'HEAD',headers:{Accept:'text/html'},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
  return {routingVersion,canonical};
}

export async function verifyCloudflareRouting(config,token,release,send=fetch){
  const {routingVersion,canonical}=await inspectPublicRoute(config,token,release,send);
  requireMatch(canonical.status===200&&canonical.headers.get('content-type')?.startsWith('text/html'));
  return {routingVersion,origin:'https://verdict.games'};
}


// This negative proof is usable only before a settled withdrawal is activated.
// It cannot be returned by the serving verifier or acknowledge a deployment.
export function verifyHeldWithdrawalIngress(config,token,release,build,send=fetch){
  return verifyTransitionIngress(config,token,release,build,send,false);
}

// During an unexpired signed handoff the journal and predecessor certificate
// admit the exact successor. A closed shell is a failure in this case.
export async function verifyPairIngress(config,token,release,build,candidate,now,send=fetch,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  requireMatch(Number.isSafeInteger(candidate.predecessorPages) && Number.isSafeInteger(now) &&
    candidate.successor.generation===release.generation && candidate.from<=now && now<candidate.until);
  const closed=candidate.closedPages===true;
  requireMatch(closed ? candidate.predecessorPages<=now :
    !Object.hasOwn(candidate,'closedPages') && now<candidate.predecessorPages);
  const previous=candidate.active?.generation;
  const retry=!closed && valid(sha,previous) && previous!==release.generation &&
    Math.min(candidate.until,candidate.predecessorPages)>now+30000;
  return verifyTransitionIngress(config,token,release,build,send,!closed,retry?{previous,wait}:null);
}

async function verifyTransitionIngress(config,token,release,build,send,live,retry){
  requireMatch(valid(sha,build)&&valid(sha,config.cloudflareRouting.runtimePin)&&
    release?.generation===config.cloudflareRouting.signedOrigin);
  let {routingVersion,canonical}=await inspectPublicRoute(config,token,release,send);
  const safe=r=>!r.headers.has('set-cookie')&&!r.headers.has('location')&&
    /(?:^|,)\s*no-store\s*(?:,|$)/i.test(r.headers.get('cache-control')??'');
  requireMatch(safe(canonical));
  // A remote edge can still be serving the signed predecessor after the
  // deployment readback. Repeat only the read and never accept that response.
  if(retry && canonical.status===200 && canonical.headers.get('content-type')?.startsWith('text/html') &&
      canonical.headers.get('x-verdict-generation')===retry.previous){
    await retry.wait(5000);
    const next=await inspectPublicRoute(config,token,release,send);
    requireMatch(next.routingVersion===routingVersion && safe(next.canonical));
    canonical=next.canonical;
  }
  if(live)requireMatch(canonical.status===200 && canonical.headers.get('content-type')?.startsWith('text/html') &&
    canonical.headers.get('x-verdict-generation')===release.generation);
  else requireMatch(canonical.status===503&&!canonical.headers.has('x-verdict-generation'));
  const about=await send('https://www.verdict.games/about',{method:'HEAD',headers:{Accept:'text/html'},
    redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)});
  requireMatch(about.status===200&&safe(about)&&about.headers.get('x-verdict-build')===build&&
    about.headers.get('content-type')?.startsWith('text/html'));
  return {routingVersion,origin:'https://verdict.games',...(live?{handoff:true}:{withdrawalHeld:true})};
}

// Historical evidence only. Never return a routing credential, usable lease or
// promotion receipt. Both deployments must match the reviewed expired clocks.
export async function inspectExpiredGatewayPair(config,fallback,active,expired,token,send=fetch){
  requireIsolatedGatewayVersions([config,fallback]);
  requireMatch(!expired?.live && config.cloudflareRouting.signedOrigin!==fallback.cloudflareRouting.signedOrigin &&
    Number.isSafeInteger(expired?.pages) && expired.pages<=active.expiresAt &&
    expired.admission===active.expiresAt && active.expiresAt<=Date.now() &&
    valid(version,expired.version));
  await inspectBindings(config,token,active,send,true,undefined,0,expired);
  await inspectBindings(fallback,token,null,send,true,config.cloudflareRouting.workers.GATEWAY.version,0,expired);
}

// Only a signed recovery of a closed page lease may use this proof.
// It is never a serving result. In particular a provider 429 is not proof.
export async function verifyPageGapIngress(config,token,active,pages,send=fetch){
  requireMatch(Number.isSafeInteger(pages)&&pages>0&&pages<=Date.now()&&
    active.expiresAt>Date.now()+300000&&active.generation===config.cloudflareRouting.signedOrigin);
  const {routingVersion,canonical}=await inspectPublicRoute(config,token,active,send);
  requireMatch(canonical.status===503&&!canonical.headers.has('set-cookie')&&
    !canonical.headers.has('location')&&!canonical.headers.has('x-verdict-generation')&&
    canonical.headers.get('cdn-cache-control')==='no-store'&&
    canonical.headers.get('cache-control')?.split(',').map(s=>s.trim()).includes('no-store'));
  return {routingVersion,origin:'https://verdict.games',pagesClosed:true};
}

async function inspectClosedPagePair(config,fallback,active,pair,through,token,send){
  requireMatch(pair.live===true&&valid(version,pair.version)&&Number.isSafeInteger(through)&&
    Date.now()<through&&through+300000<active.expiresAt&&pair.admission===active.expiresAt&&
    Number.isSafeInteger(pair.pages)&&pair.pages>0&&pair.pages<=Date.now()&&
    config.cloudflareRouting.signedOrigin!==fallback.cloudflareRouting.signedOrigin);
  // through=0 selects the existing expired-shell inspection. The independent
  // admission and signed catalogue must still cover the recovery window.
  await inspectBindings(config,token,active,send,true,undefined,0,pair);
  await inspectBindings(fallback,token,null,send,true,config.cloudflareRouting.workers.GATEWAY.version,0,pair);
  await verifyPageGapIngress(config,token,active,pair.pages,send);
  for(const path of ['/sitemap.xml','/game/valheim']){
    const r=await send('https://www.verdict.games'+path,{method:'HEAD',redirect:'manual',cache:'no-store',
      signal:AbortSignal.timeout(6000)});
    requireMatch(r.status===200&&!r.headers.has('set-cookie')&&!r.headers.has('location')&&
      r.headers.get('x-verdict-generation')===active.generation&&
      r.headers.get('x-verdict-catalogue-until')===String(active.expiresAt));
  }
  requireMatch(Date.now()<through);
}

// Validate both existing slots and their exact admission lease while the
// incumbent is still serving. A closed ingress is never a live proof.
export async function inspectLiveGatewayPair(config,fallback,active,pair,through,token,send=fetch){
  requireIsolatedGatewayVersions([config,fallback]);
  if(pair?.closedPages===true)return inspectClosedPagePair(config,fallback,active,pair,through,token,send);
  requireMatch(pair?.live===true && valid(version,pair.version) &&
    Number.isSafeInteger(through) && Date.now()<through && Number.isSafeInteger(pair.pages) &&
    through+300000<pair.pages && pair.pages<=active.expiresAt && pair.admission===active.expiresAt &&
    config.cloudflareRouting.signedOrigin!==fallback.cloudflareRouting.signedOrigin);
  const lease={version:pair.version,pages:pair.pages,admission:pair.admission,through};
  await inspectBindings(config,token,active,send,true,undefined,through,lease);
  await inspectBindings(fallback,token,null,send,true,config.cloudflareRouting.workers.GATEWAY.version,through,lease);
  await verifyCloudflareRouting(config,token,active,send);
  requireMatch(Date.now()<through);
}

async function inspectBindings(config,token,release,send,publicTraffic,incumbentGateway,through=0,expired){
  requireMatch(incumbentGateway===undefined||(!release&&valid(version,incumbentGateway)));
  const routingVersion=cloudflareRouteIdentity(config);
  requireMatch(valid(/^[A-Za-z0-9_-]{20,}$/,token)&&(!release||release.routingVersion===routingVersion));
  const {zoneId,pin,workers}=config.cloudflareRouting;
  if(release&&config.cloudflareRouting.signedOrigin)requireMatch(release.generation===config.cloudflareRouting.signedOrigin);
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
      boundRoles(config.cloudflareRouting).some(role=>d.service===workers[role].name));
    if(!publicTraffic)return requireMatch(relevant.length===0);
    requireMatch(relevant.length===2&&aliases.every(host=>relevant.some(d=>d.hostname===host&&
      d.zone_id===zoneId&&d.service===workers.GATEWAY.name&&d.environment==='production')));
  }
  await domains();
  // Hold services intentionally deny queries. Neither replacement may inherit
  // that topology or create a second budget for a different role or lane.
  let authority;
  if(incumbentGateway||expired){
    const root=account+'/scripts/verdictgames-shared-catalogue-admission';
    const latest=async()=>{
      const weights=(await read(root+'/deployments')).deployments?.[0]?.versions;
      requireMatch(weights?.length===1&&weights[0].percentage===100&&valid(version,weights[0].version_id));
      return weights[0].version_id;
    };
    const current=await latest();
    const [v,sub]=await Promise.all([read(root+'/versions/'+current),read(root+'/subdomain')]);
    const bindings=v?.resources?.bindings;
    requireMatch(v?.id===current && Array.isArray(bindings) && sub.enabled===false && sub.previews_enabled===false);
    const one=name=>{
      const matches=bindings.filter(b=>b.name===name);
      requireMatch(matches.length===1);
      return matches[0];
    };
    const field=name=>{
      const b=one(name);
      requireMatch(b.type==='plain_text');
      return b.text;
    };
    const primary=field('PUBLIC_CATALOGUE_GENERATION'), recovery=field('ADMISSION_RECOVERY_GENERATION');
    const local=one('LOCAL');
    requireMatch(local.type==='durable_object_namespace'&&local.class_name==='CatalogueReadAdmission'&&
      valid(id,local.namespace_id)&&!local.script_name&&one('VISIBILITY').type==='d1'&&
      valid(version,config.visibilityDatabaseId)&&one('VISIBILITY').id===config.visibilityDatabaseId&&field('SHELL_GROUP_VISIBILITY')==='1'&&
      field('SHELL_METERED_PROBES')==='1'&&field('READ_ADMISSION_GENERATION')===primary&&
      valid(sha,primary)&&valid(sha,recovery)&&primary!==recovery&&
      [primary,recovery].includes(config.cloudflareRouting.signedOrigin)&&
      (expired ? current===expired.version && Number(field('ADMISSION_PAIR_EXPIRES'))===expired.admission :
        Number(field('ADMISSION_PAIR_EXPIRES'))>Date.now())&&/^\d{13}$/.test(field('ADMISSION_PAIR_EXPIRES')));
    authority={expires:Number(field('ADMISSION_PAIR_EXPIRES')),namespace:local.namespace_id,recheck:async()=>requireMatch(await latest()===current)};
  }
  async function check(role){
    const w=workers[role], root=account+'/scripts/'+w.name;
    async function current(){
      const weights=(await read(root+'/deployments')).deployments?.[0]?.versions;
      const expected=role==='GATEWAY'&&incumbentGateway?incumbentGateway:w.version;
      requireMatch(weights?.length===1&&weights[0].percentage===100&&weights[0].version_id===expected);
    }
    await current();
    const [v,sub]=await Promise.all([read(root+'/versions/'+w.version),read(root+'/subdomain')]);
    requireMatch(sub.enabled===false&&sub.previews_enabled===false&&v.id===w.version&&v.resources?.script?.etag===w.etag);
    const bindings=v.resources.bindings;
    requireMatch(Array.isArray(bindings));
    const pins=bindings.filter(b=>b.name==='RELEASE_PIN');
    requireMatch(pins.length===1&&pins[0].type==='plain_text'&&pins[0].text===pin);
    const {signedOrigin,runtimePin}=config.cloudflareRouting;
    const text=(name,value)=>{
      const matches=bindings.filter(b=>b.name===name);
      return matches.length===1&&matches[0].type==='plain_text'&&matches[0].text===value;
    };
    // Both rehearsal and live acceptance must reject stale packs when a route is
    // assigned. The release pin alone does not prove generation consistency.
    if(runtimePin){
      requireMatch(text('PUBLIC_CATALOGUE_GENERATION',signedOrigin));
      if(['SEARCH','EXPLORE','SHELL'].includes(role)||bindings.some(b=>b.name==='READ_ADMISSION_GENERATION'))
        requireMatch(text('READ_ADMISSION_GENERATION',signedOrigin));
    }
    if(authority&&['SEARCH','EXPLORE','OWNER','SHELL'].includes(role)){
      if(role==='SHELL'){
        // Version identity alone cannot prove the pages are still usable.
        const time=name=>{
          const value=bindings.find(b=>b.name===name)?.text;
          requireMatch(valid(/^\d{13}$/,value)&&text(name,value));
          return Number(value);
        };
        const first=time('SHELL_FIRST_ISSUED'),last=time('SHELL_LAST_EXPIRES');
        requireMatch(Number.isSafeInteger(through)&&through>=0&&first<=Date.now()&&
          last<=authority.expires&&last-first>=480000&&(last-first-300000)%180000===0);
        authority.checkLease=()=>requireMatch(expired ? last===expired.pages && (through ? Math.max(Date.now(),through)<last : last<=Date.now()) :
          Date.now()>=first&&Math.max(Date.now(),through)<last);
        authority.checkLease();
        const assets=bindings.filter(b=>b.type==='assets');
        requireMatch(assets.length===1&&assets[0].name==='SHELL_BYTES'&&
          v.resources.script_runtime?.assets?.raw_run_worker_first===true&&
          v.resources.script_runtime.assets.serve_directly===false&&
          ['APP_SHELL_MANIFEST','PUBLIC_SHELL_MANIFEST'].every(name=>{
            const value=bindings.find(b=>b.name===name)?.text;
            return valid(sha,value)&&text(name,value);
          }));
      }
      {
        const lease=bindings.find(b=>b.name==='FROZEN_LEASE_PIN')?.text;
        requireMatch(valid(sha,lease)&&text('FROZEN_LEASE_PIN',lease)&&
          (!authority.lease||authority.lease===lease));
        authority.lease=lease;
      }
      const objects=bindings.filter(b=>b.type==='durable_object_namespace'||b.name==='READ_ADMISSION');
      const b=objects[0];
      requireMatch(objects.length===1&&b.type==='durable_object_namespace'&&b.name==='READ_ADMISSION'&&
        b.namespace_id===authority.namespace&&b.class_name==='CatalogueReadAdmission'&&
        (!b.script_name||b.script_name==='verdictgames-shared-catalogue-admission')&&
        text('SHELL_GROUP_VISIBILITY','1'));
    }
    if(role==='ORIGIN'&&signedOrigin)requireMatch(text('PUBLIC_CATALOGUE_GENERATION',signedOrigin));
    if(role==='GATEWAY'){
      const assets=bindings.filter(b=>b.type==='assets');
      const direct=config.cloudflareRouting.clientAssets;
      const settings=v.resources.script_runtime?.assets;
      if(runtimePin)requireMatch(text('APP_RUNTIME_PIN',runtimePin)&&text('PUBLIC_CATALOGUE_GENERATION',signedOrigin)&&
        assets.length===1&&assets[0].name==='APP_RUNTIME_BYTES'&&
        (direct ? valid(sha,direct)&&text('APP_CLIENT_ASSETS',direct)&&directSettings(settings) :
          !bindings.some(b=>b.name==='APP_CLIENT_ASSETS')&&settings?.raw_run_worker_first===true&&settings.serve_directly===false));
      else requireMatch(!assets.length);
    }
    const services=bindings.filter(b=>b.type==='service');
    const isolated=boundRoles(config.cloudflareRouting)!==roles;
    if(isolated){
      // Credential values are never retrieved. Operational canaries must
      // separately verify the account, provider and mutation integrations.
      if(role==='PRIVATE_APPLICATION')requireMatch(text('CATALOGUE_SOURCE_MUTATION_GUARD','1')&&
        text('NEXT_PUBLIC_SITE_URL','https://www.verdict.games'));
      const accountOnly=['SUPABASE_SERVICE_ROLE_KEY','RAWG_API_KEY','TWITCH_CLIENT_ID',
        'TWITCH_CLIENT_SECRET','CLOUDINARY_CLOUD_NAME','CLOUDINARY_API_KEY','CLOUDINARY_API_SECRET',
        'CRON_SECRET','CATALOGUE_SOURCE_MUTATION_ORIGIN','CATALOGUE_SOURCE_MUTATION_PROOF'];
      const frozen=Object.hasOwn(config.cloudflareRouting,'freezeControls');
      if(frozen)requireMatch(config[verifiedFrozenControls]===config.cloudflareRouting.freezeControls);
      const mutation=['CATALOGUE_SOURCE_MUTATION_ORIGIN','CATALOGUE_SOURCE_MUTATION_PROOF'];
      if(frozen)requireMatch(!bindings.some(b=>mutation.includes(b.name)));
      const panel=['NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_ANON_KEY','STEAM_API_KEY'];
      const secrets=role==='PRIVATE_APPLICATION'?[...panel,...accountOnly.filter(name=>!frozen||!mutation.includes(name))]:
        role==='ORIGIN'?panel:role==='OWNER'?['NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY']:[];
      requireMatch(!bindings.some(b=>(accountOnly.includes(b.name)||b.name==='STEAM_API_KEY'||b.type==='secret_text')&&
        !secrets.includes(b.name)));
      for(const name of secrets){
        const matches=bindings.filter(b=>b.name===name);
        requireMatch(matches.length===1&&matches[0].type==='secret_text');
      }
    }
    const required=role==='GATEWAY'?roles.slice(1):role==='ORIGIN'?
      (isolated?['SIGNED_CATALOGUE','PRIVATE_APPLICATION']:signedOrigin?['SIGNED_CATALOGUE']:[]):
      role==='PRIVATE_APPLICATION'?[]:role==='SHELL'?['APP','OWNER']:['APP'];
    requireMatch(services.length===required.length&&required.every(name=>services.some(b=>
      b.name===name&&b.service===(name==='SIGNED_CATALOGUE'?'verdictgames-offline-scoped-preview':workers[name==='APP'?'ORIGIN':name].name)&&
      b.environment==='production'&&!b.entrypoint)));
    return current;
  }
  if(expired)requireMatch(!!authority);
  const checks=await Promise.all(boundRoles(config.cloudflareRouting).map(check));
  // Verify version-scoped and mutable settings together before every use.
  await Promise.all(checks.map(check=>check()));
  if(authority)await authority.recheck();
  await domains();
  if(authority)authority.checkLease();
  return routingVersion;
}
