import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyPrivateVersion} from './stage-private-pair.mjs';

const check=value=>assert.ok(value,'Invalid private version upload');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validJwt=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+){2}$/.test(s);

export async function shellAssets({files,hasher,session,bucket}){
  const manifest={},payloads=new Map();
  for(const [id,bytes] of files){
    check(createHash('sha256').update(bytes).digest('hex')===id&&bytes.length>0&&bytes.length<=1048576);
    const data=bytes.toString('base64');
    const hash=hasher.init().update(data).digest('hex').slice(0,32);
    check(/^[a-f0-9]{32}$/.test(hash)&&!payloads.has(hash));
    manifest['/'+id]={hash,size:bytes.length};
    payloads.set(hash,data);
  }
  check(payloads.size>0);
  const {jwt,buckets}=await session(manifest);
  check(validJwt(jwt)&&Array.isArray(buckets));
  if(!buckets.length)return jwt;
  const forms=buckets.map(group=>{
    check(Array.isArray(group)&&group.length>0);
    const form=new FormData();
    for(const hash of group){
      check(payloads.has(hash));
      form.append(hash,new Blob([payloads.get(hash)],{type:'application/octet-stream'}),hash);
      payloads.delete(hash);
    }
    return form;
  });
  let completion;
  for(const form of forms){
    const result=await bucket(jwt,form);
    if(result.jwt){check(validJwt(result.jwt));completion=result.jwt;}
  }
  check(validJwt(completion));
  return completion;
}

// Only existing private scripts in the approved allocation are addressable.
// The token is never sent to paths supplied by a provider or artifact.
export function privateVersionDeploy({accountId,token,get,allowed,hasher,progress,send=fetch}){
  return async ({name,role,config,worker,files,old,secretNames,fresh})=>{
    check(/^verdictgames-r[a-f0-9]{12}-(account|origin|owner|search|explore|shell)$/.test(name)&&
      name.endsWith('-'+role)&&allowed.has(name)&&config.name===name&&uuid.test(old)&&
      config.workers_dev===false&&config.preview_urls===false&&!config.observability.enabled&&
      config.main==='entry.mjs'&&config.no_bundle===true&&Boolean(config.assets)===(role==='shell')&&
      /^[a-f0-9]{32}$/.test(accountId)&&token);
    const root='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/';
    const post=async (step,path,body,key=token)=>{
      progress('private '+role+' '+step);
      fresh();
      const response=await send(root+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(40000),
        headers:{Authorization:'Bearer '+key,...(typeof body==='string'&&{'Content-Type':'application/json'})},body});
      const data=await response.json();
      const code=data.errors?.[0]?.code;
      if(!response.ok||data.success!==true||!data.result){
        progress('private '+role+' '+step+' HTTP '+response.status+(Number.isSafeInteger(code)?' code '+code:''));
        check(false);
      }
      return data.result;
    };
    const live=async()=>{
      const dep=(await get(name+'/deployments')).deployments[0];
      check(dep.versions.length===1&&dep.versions[0].percentage===100&&dep.versions[0].version_id===old);
    };
    await live();
    const bindings=[
      ...secretNames.map(name=>({name,type:'inherit'})),
      ...Object.entries(config.vars).map(([name,text])=>({type:'plain_text',name,text})),
      ...(config.services??[]).map(({binding,service})=>({type:'service',name:binding,service})),
      ...(config.durable_objects?.bindings??[]).map(b=>({type:'durable_object_namespace',...b})),
    ];
    const metadata={main_module:'entry.mjs',bindings,compatibility_date:config.compatibility_date,
      compatibility_flags:config.compatibility_flags};
    const script='scripts/'+name;
    if(role==='shell'){
      const jwt=await shellAssets({files,hasher,
        session:manifest=>post('asset session',script+'/assets-upload-session',JSON.stringify({manifest})),
        bucket:(key,form)=>post('asset bucket','assets/upload?base64=true',form,key)});
      bindings.push({type:'assets',name:'SHELL_BYTES'});
      metadata.assets={jwt,config:{html_handling:'none',run_worker_first:true}};
    }
    const form=new FormData();
    form.append('metadata',JSON.stringify(metadata));
    const modules=role==='account'?JSON.parse(worker.bytes):[{path:'entry.mjs',contents:worker.bytes}];
    for(const m of modules){
      check(!form.has(m.path)&&/^(entry\.mjs|private-fallback\.mjs|app\/[a-zA-Z0-9_./~@()\[\]-]+\.m?js)$/.test(m.path)&&
        !m.path.split('/').some(x=>!x||x==='.'||x==='..'));
      form.append(m.path,new Blob([m.contents],{type:'application/javascript+module'}),m.path);
    }
    check(form.has('entry.mjs'));
    const {id}=await post('upload',script+'/versions?bindings_inherit=strict',form);
    check(uuid.test(id)&&id!==old);
    progress('private '+role+' version verification');
    const version=await get(name+'/versions/'+id);
    verifyPrivateVersion({config,role,version,expected:id,after:true});
    const runtime=version.resources.script_runtime;
    check(runtime.compatibility_date===metadata.compatibility_date);
    if(role==='shell')check(runtime.assets.raw_run_worker_first===true&&runtime.assets.serve_directly===false&&runtime.assets.html_handling==='none');
    await live();
    await post('deployment',script+'/deployments',JSON.stringify({strategy:'percentage',versions:[{version_id:id,percentage:100}]}));
    progress('private '+role+' deployment readback');
    return id;
  };
}
