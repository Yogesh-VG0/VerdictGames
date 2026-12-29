import {readCandidate} from './probe-failure.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,appendFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import {originTrialGrant,authorizeSlot} from './trial-policy.mjs';
import {slot} from './rehearse.mjs';
import {verifyUploadedModules} from './verify-upload.mjs';
import {verifiedOriginInput,compareOriginReadback,qualifyOrigin,originSlot} from './retained-origin.mjs';

const env=process.env;
const read=name=>JSON.parse(readFileSync(name+'.json'));
const save=(name,record)=>writeFileSync(name+'.json',JSON.stringify(record),{flag:'wx',mode:0o600});
let phase='context',status;
try {
  authorizeSlot(env);
  assert.equal(env.SERVICE_RUN,'true');
  assert.equal(env.RETAINED_ORIGIN,'paired-v1');
  const {accountId}=JSON.parse(env.PROJECT_CONFIG);
  assert.match(accountId,/^[a-f0-9]{32}$/);
  const token=env.WORKER_TOKEN.trim();
  assert.ok(token);
  const root='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/';
  const script='scripts/'+originSlot, versions='workers/'+originSlot+'/versions/';
  async function api(path,method='GET',payload) {
    const response=await fetch(root+path,{method,redirect:'error',signal:AbortSignal.timeout(12000),
      headers:{Authorization:'Bearer '+token,'Content-Type':method==='PATCH'?'application/merge-patch+json':'application/json'},
      body:payload && JSON.stringify(payload)});
    status=response.status;
    assert.ok(response.ok);
    const data=await response.json();
    assert.equal(data.success,true);
    return data.result;
  }
  async function active(target=script) {
    const list=(await api(target+'/deployments')).deployments[0].versions;
    assert.equal(list.length,1);
    assert.equal(list[0].percentage,100);
    return list[0].version_id;
  }
  const deploy=id=>api(script+'/deployments','POST',{strategy:'percentage',versions:[{version_id:id,percentage:100}],
    annotations:{'workers/message':'Origin qualification '+env.GITHUB_RUN_ID}});
  const tag='origin-check-'+env.GITHUB_RUN_ID;
  const previous=read('origin-base');
  assert.equal(previous.run,env.GITHUB_RUN_ID);
  const base=previous.id;
  assert.match(base,/^[a-f0-9-]{36}$/);
  if(process.argv[2]==='recover') {
    if(existsSync('origin-candidate.json')) {
      const {candidate,run}=read('origin-candidate');
      assert.equal(run,env.GITHUB_RUN_ID);
      assert.match(candidate,/^[a-f0-9-]{36}$/);
      if(await active()===candidate) {
        assert.equal((await api(versions+candidate)).annotations['workers/tag'],tag);
        assert.equal(await active(),candidate);
        await deploy(base);
        assert.equal(await active(),base);
      }
    }
  } else {
    assert.equal(process.argv[2],'qualify');
    const input={primary:read('private-upload'),origin:read('retained-upload'),freshness:read('freshness'),
      service:read('verified-service'),receipt:read('private-rehearsal'),delivery:read('delivery/receipt')};
    const {origin,service,delivery}=input;
    const confirm=async phase=>{
      assert.equal(await active('scripts/'+slot),service.id);
      if(phase==='after') {
        // Source age gates the switch. The independent remote readback
        // must finish on the same live service with renewal margin.
        assert.ok(origin.expires>Date.now()+10800000);
      } else verifiedOriginInput(env,input);
    };
    phase='isolation';
    const sub=await api(script+'/subdomain');
    assert.equal(sub.enabled,false);
    assert.equal(sub.previews_enabled,false);
    assert.deepEqual((await api(script+'/schedules')).schedules,[]);
    await confirm();
    const latest=await api(versions+'latest');
    assert.equal(latest.id,origin.id);
    assert.equal(latest.annotations['workers/tag'],'retained-'+env.GITHUB_RUN_ID);
    assert.equal(await active(),base);
    phase='prepare';
    const grant=originTrialGrant(env,origin.generation);
    assert.ok(grant.CATALOGUE_TRIAL_ACCESS);
    const secret=text=>({type:'secret_text',text});
    const ledger=env.LEDGER_READ.trim();
    assert.match(ledger,/^[a-f0-9]{64}$/);
    const {id:candidate}=await api(versions+'latest','PATCH',{annotations:{'workers/tag':tag,'workers/message':'Inactive origin verification'},
      env:{...grant,VERDICT_VISIBILITY_ACCESS:secret(ledger),CLIENT_SHA256:secret(origin.current),
        ACTIVE_GENERATION:secret(origin.generation),PUBLIC_GENERATION:secret(origin.generation),FLIGHT_GENERATION:secret(origin.generation)}});
    assert.match(candidate,/^[a-f0-9-]{36}$/);
    assert.notEqual(candidate,origin.id);
    const version=await api(versions+candidate+'?include=modules');
    assert.equal(version.annotations['workers/tag'],tag);
    assert.equal(version.env.LEDGER.service,'verdictgames-withdrawal-ledger-rehearsal');
    assert.equal(version.env.ASSETS.type,'assets');
    for(const k of ['VERDICT_VISIBILITY_ACCESS','CLIENT_SHA256','ACTIVE_GENERATION','PUBLIC_GENERATION','FLIGHT_GENERATION','CATALOGUE_TRIAL_ACCESS'])
      assert.equal(version.env[k].type,'secret_text');
    verifyUploadedModules(version,candidate,origin,delivery);
    save('origin-candidate',{candidate,run:env.GITHUB_RUN_ID});
    phase='verification';
    await qualifyOrigin({active,deploy(id){
      if(id===candidate) verifiedOriginInput(env,input);
      return deploy(id);
    },confirm,candidate,base,async readback(){
      await wait(12000);
      await readCandidate({wait,confirm:async()=>{
        assert.equal(await active(),candidate);
        await confirm();
      },read:()=>execFileSync(process.execPath,['ops/catalogue/runner/remote-probe.mjs','retained-read'],{
        stdio:'pipe',timeout:100000,killSignal:'SIGKILL',env:{PATH:env.PATH,HOME:env.RUNNER_TEMP,CI:'true',SERVICE_RUN:'true',
          WRANGLER_SEND_METRICS:'false',CLOUDFLARE_ACCOUNT_ID:accountId,CLOUDFLARE_API_TOKEN:token}})});
      compareOriginReadback(input,read('retained-rows'));
    }});
    phase='receipt';
    save('origin-qualified',{...service,id:candidate,base,privateVersion:service.id,
      verifiedAt:Date.now(),public:false,files:origin.files});
    appendFileSync(env.GITHUB_OUTPUT,'pointer='+candidate+'-'+origin.current+'-'+origin.expires+'\n');
    console.log('Verified two documents and their browser graph in the isolated origin');
  }
} catch {
  console.error('Isolated origin stopped',phase,status>=400?'HTTP '+status:'verification');
  process.exitCode=1;
}
