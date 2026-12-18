import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cloudflareRouteIdentity,verifyPrivateBindings} from './cloudflare-routing.mjs';

const scope = path => path.endsWith('/workers/routes') ? 'routes' :
  path.includes('/domains?') ? 'domains' : path.includes('/scripts/') ? 'workers' : 'zone';

export async function inspectHeldRoute(env,send=fetch) {
  let phase='dispatch';
  try {
    assert.ok(env.GITHUB_REPOSITORY==='Yogesh-VG0/VerdictGames' &&
      env.GITHUB_REF==='refs/heads/main' && env.GITHUB_ACTOR_ID==='175027490' &&
      env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_ACTOR && env.GITHUB_EVENT_NAME==='workflow_dispatch' &&
      env.GITHUB_RUN_ATTEMPT==='1' && env.GITHUB_WORKFLOW==='Catalogue publication' &&
      env.HOLD==='true' && env.PUBLISHER==='false' && env.PIN===env.GITHUB_SHA+':'+
        createHash('sha256').update(env.HELD_ROUTE).digest('hex'));
    phase='scope';
    const held=JSON.parse(env.HELD_ROUTE), base=JSON.parse(env.BASE);
    assert.ok(held.accountId===base.accountId && held.sourceProjectRef===base.sourceProjectRef &&
      base.workerName==='verdictgames-offline-scoped-preview' && held.cloudflareRouting.runtimePin &&
      held.cloudflareRouting.signedOrigin && env.READ_TOKEN?.trim().length>=20);
    cloudflareRouteIdentity(held);
    phase='topology';
    const result=await verifyPrivateBindings(held,env.READ_TOKEN.trim(),async(url,options)=>{
      assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/') &&
        options.method==='GET' && options.redirect==='manual');
      const response=await send(url,options);
      if(!response.ok)phase=scope(url)+' HTTP '+response.status;
      return response;
    });
    return {privateOnly:result.privateOnly,services:result.services};
  } catch { throw new Error('Private routing check failed during '+phase); }
}
