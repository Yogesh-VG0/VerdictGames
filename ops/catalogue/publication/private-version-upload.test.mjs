import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {privateVersionDeploy,shellAssets} from './private-version-upload.mjs';

test('only the reviewed private version can replace the still-current predecessor',async()=>{
  const name='verdictgames-r111111111111-search';
  const old='11111111-1111-1111-1111-111111111111',id=old.replaceAll('1','2');
  const config={name,main:'entry.mjs',no_bundle:true,workers_dev:false,preview_urls:false,
    observability:{enabled:false},compatibility_date:'2026-11-30',vars:{BUILD:'test'}};
  const job={name,role:'search',worker:{bytes:Buffer.from('export default {}')},old,
    config,secretNames:[],fresh(){}};
  for(const fault of ['none','wrong binding','switched','failed upload']){
    let uploads=0,deployments=0;
    const get=async path=>path.endsWith('/deployments')?
      {deployments:[{versions:[{version_id:fault==='switched'&&uploads?id:old,percentage:100}]}]}:
      {id,resources:{script:{etag:'a'.repeat(64)},script_runtime:{compatibility_date:config.compatibility_date},
        bindings:[{type:'plain_text',name:'BUILD',text:fault==='wrong binding'?'other':'test'}]}};
    const send=async(url,options)=>{
      assert.equal(options.redirect,'error');
      if(url.endsWith('/deployments')){
        deployments++;
        assert.deepEqual(JSON.parse(options.body).versions,[{version_id:id,percentage:100}]);
      }else{
        assert.ok(url.endsWith(name+'/versions?bindings_inherit=strict'));
        uploads++;
        if(fault==='failed upload')return Response.json({success:false,errors:[{code:10001}]},{status:403});
      }
      return Response.json({success:true,result:{id}});
    };
    const deploy=privateVersionDeploy({accountId:'a'.repeat(32),token:'sample',get,allowed:new Set([name]),send,progress(){}});
    await assert.rejects(deploy({...job,name:name.replace('111','333')}));
    if(fault==='none')assert.equal(await deploy(job),id);
    else await assert.rejects(deploy(job));
    assert.equal(uploads,1);
    assert.equal(deployments,Number(fault==='none'));
  }
});

test('asset buckets must refer to known files exactly once and return a completion token',async()=>{
  const data=Buffer.from('test'),hash='a'.repeat(32);
  const hasher={init:()=>({update:()=>({digest:()=>hash})})};
  const files=new Map([[createHash('sha256').update(data).digest('hex'),data]]);
  let writes=0;
  const attempt=buckets=>shellAssets({files,hasher,session:async()=>({jwt:'a.b.c',buckets}),
    bucket:async()=>{writes++;return {jwt:'x.y.z'};}});
  await assert.rejects(attempt([[hash],[hash]]));
  await assert.rejects(attempt([['unknown']]));
  assert.equal(writes,0);
  assert.equal(await attempt([[hash]]),'x.y.z');
  assert.equal(await attempt([]),'a.b.c');
  assert.equal(writes,1);
});

test('only the exact previous private version may briefly remain visible after a confirmed write',async()=>{
  const {readPrivateDeployment}=await import('./restage-hosted-pair.mjs');
  const state=(version_id,percentage=100)=>({versions:[{version_id,percentage}]});
  const transition={old:'old',expected:'next',fresh(){}};
  let reads=0;
  const pauses=[];
  const result=await readPrivateDeployment(async()=>state(++reads===3?'next':'old'),transition,async ms=>pauses.push(ms));
  assert.deepEqual(result,state('next'));
  assert.deepEqual(pauses,[500,1000]);
  for(const bad of [state('other'),state('old',98),{versions:[]},{versions:[...state('old').versions,...state('next').versions]}]){
    await assert.rejects(readPrivateDeployment(async()=>bad,transition,async()=>assert.fail('no retry')));
  }
  reads=0;
  await assert.rejects(readPrivateDeployment(async()=>{reads++;return state('old')},transition,async()=>{}),/deadline/);
  assert.equal(reads,6);
  await assert.rejects(readPrivateDeployment(async()=>{throw Error('403')},transition,async()=>assert.fail('no retry')),/403/);
  await assert.rejects(readPrivateDeployment(async()=>assert.fail('expired'),{...transition,fresh(){throw Error('expired isolation')}}),/expired isolation/);
});
