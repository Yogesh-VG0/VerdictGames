import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readUploadedModule} from './hosted-static-provider.mjs';
import {verifyStagedWorker} from './hosted-publication-adapters.mjs';
import {renewalPolicy} from './paired-renewal-policy.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
const verified=new WeakSet();

// A never-deployed upload is neither an incumbent nor a recovery target.
// Bind the independently inspected failure receipt as a staging cursor only.
// All ordinary publications still require the deployed version to be latest.
export async function verifyInactiveCursor({env,mode,opened,cloud,config,send=fetch}){
  const receipt=renewalPolicy(env,mode).inactive;
  assert.equal(digest(JSON.stringify(receipt)),'67d190107d4b86637fb894ca708c8631f0260ae3f2002ba84c097de9053807fc');
  const {version,hash,previous,queue,deployment,expires}=receipt;
  const {successor,servingRollback}=opened.candidate;
  assert.ok(opened.id===queue && previous===successor.workerVersion &&
    config.workerName==='verdictgames-offline-scoped-preview' && Date.now()<expires &&
    ![previous,servingRollback.release.workerVersion].includes(version.workerVersion));
  for(const k of ['epoch','assetSha256','sitemapSha256','projectionSha256','sourceControlsSha256'])
    assert.equal(version[k],successor[k]);
  const check=async()=>{
    const [live]=await cloud.readDeploymentHistory();
    assert.ok(live.id===deployment && live.version===previous && await cloud.readDeployment()===previous &&
      await cloud.readLatestVersion()===version.workerVersion && Date.now()<expires);
  };
  await check();
  await verifyStagedWorker(cloud,version,config);
  const bytes=await readUploadedModule(config,version.workerVersion,env.CATALOGUE_PUBLISHER_CF_READ_TOKEN.trim(),send);
  assert.equal(digest(bytes),hash);
  await check();
  const cursor=Object.freeze({version:Object.freeze(version),previous,queue,expires});
  verified.add(cursor);
  return cursor;
}

export function inactiveVersion(cursor,active,id){
  assert.ok(verified.has(cursor)&&cursor.queue===id&&cursor.previous===active.workerVersion&&Date.now()<cursor.expires);
  return cursor.version;
}
