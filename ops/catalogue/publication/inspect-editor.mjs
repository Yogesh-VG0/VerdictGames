import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

// Runs only after the separate read token has verified the private topology.
// Never use a write or a deliberately invalid deployment as a permission probe.
export async function inspectEditor(env,send=fetch) {
  let phase='scope';
  try {
    const {accountId,cloudflareRouting:{workers:{GATEWAY}}}=JSON.parse(env.HELD_ROUTE);
    const token=env.EDITOR?.trim();
    assert.ok(/^[a-f0-9]{32}$/.test(accountId) && /^[a-f0-9]{64}$/.test(env.EXPECTED) &&
      /^verdictgames-held-[a-f0-9]{8}-gateway$/.test(GATEWAY.name) && token?.length>=20);
    async function read(path) {
      const response=await send('https://api.cloudflare.com/client/v4/accounts/'+accountId+path,{
        method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),
        headers:{Authorization:'Bearer '+token,Accept:'application/json'}
      });
      if(response.status!==200) {phase+=' HTTP '+response.status;throw Error()}
      const {success,result}=await response.json();
      assert.equal(success,true);
      return result;
    }
    phase='token';
    const {id,status}=await read('/tokens/verify');
    assert.ok(status==='active' && /^[a-f0-9]{32}$/.test(id));
    const pair=[];
    for(const name of ['verdictgames-offline-scoped-preview',GATEWAY.name]) {
      phase=pair.length?'gateway':'catalogue';
      const {deployments}=await read('/workers/scripts/'+name+'/deployments');
      const versions=deployments[0].versions;
      assert.ok(versions.length===1 && versions[0].percentage===100 &&
        /^[a-f0-9-]{36}$/.test(versions[0].version_id));
      pair.push([name,versions[0].version_id]);
    }
    phase='identity';
    assert.ok(pair[1][1]===GATEWAY.version && createHash('sha256')
      .update(JSON.stringify([env.GITHUB_SHA,accountId,id,pair])).digest('hex')===env.EXPECTED);
    return {activeTokenMatched:true,currentDeploymentsMatched:2};
  } catch { throw Error('Editor readback failed during '+phase); }
}
