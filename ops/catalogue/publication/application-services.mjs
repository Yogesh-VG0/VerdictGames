import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {privateApplicationEntry} from '../edge/build-panel-origin.mjs';
import {verifyPublicBytes} from './public-build-credentials.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

function packet(bytes,bindings){
  return {bytes,bindings,bundleHash:createHash('sha256').update(bytes).digest('hex')};
}

export function applicationServices({application,buildId,release,pin,project,publishableKey,esbuildModule,stage=()=>{}}){
  assert.ok(digest(application)===buildId&&/^[a-z]{20}$/.test(project)&&/^sb_publishable_[\w-]+$/.test(publishableKey));
  const generation=release.generation;
  const bindings={RELEASE_PIN:pin,PUBLIC_CATALOGUE_GENERATION:generation};
  const modules=[
    {type:'ESModule',path:'entry.mjs',contents:privateApplicationEntry(pin,generation,'./app/index.mjs').replace('"./app/index.mjs"',"'./app/index.mjs'")+'\n'},
    {type:'ESModule',path:'private-fallback.mjs',contents:readFileSync(new URL('../edge/private-fallback.mjs',import.meta.url),'utf8')},
    ...application.map(partModule=>({...partModule,path:'app/'+partModule.path})),
  ];
  for(const partModule of modules)verifyPublicBytes(partModule.contents);
  stage(9);
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('../renderer/origin.mjs',import.meta.url))],{
    input:JSON.stringify({release,pin,esbuildModule}),timeout:120000,maxBuffer:12*1024*1024,
    env:{PATH:process.env.PATH,TZ:'UTC',NEXT_PUBLIC_SUPABASE_URL:'https://'+project+'.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY:publishableKey,
      ...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP}:{})},
    stdio:['pipe','ignore','ignore','pipe'],windowsHide:true
  });
  stage(result.status===0?17:result.status??18);
  assert.ok(!result.error&&result.status===0&&result.output[3]?.length,'Origin projection unavailable');
  verifyPublicBytes(result.output[3],[publishableKey]);
  return {account:packet(Buffer.from(JSON.stringify(modules)),{...bindings,NEXT_PUBLIC_SITE_URL:release.origin,
    CATALOGUE_SOURCE_MUTATION_GUARD:'1'}),origin:packet(result.output[3],bindings)};
}
