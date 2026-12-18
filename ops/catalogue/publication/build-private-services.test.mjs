import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildPrivateServices} from './build-private-services.mjs';
import {partitionQueries} from './partition-queries.mjs';

function input(){
  const generation='a'.repeat(64),pin='b'.repeat(64);
  const pack={generation,issued:100,expires:300,compact:true,records:[['sample']],items:[],scopes:{}};
  return {build:async opts=>({outputFiles:[{contents:Buffer.from(opts.stdin.contents)}]}),
    parts:partitionQueries(pack),owner:{generation,issued:100,expires:300,cards:{},shapes:[]},generation,pin,now:101};
}

test('private services isolate each payload and preserve the generation and dispatch pins',async()=>{
  const args=input();
  const services=await buildPrivateServices(args);
  for(const [role,service] of Object.entries(services)){
    assert.equal(service.bindings.PUBLIC_CATALOGUE_GENERATION,args.generation);
    assert.equal(service.bindings.RELEASE_PIN,args.pin);
    assert.equal(service.bytes.toString().includes('sample'),role==='SEARCH');
    assert.equal(service.bytes.toString().includes('owner-prepared'),role==='OWNER');
    assert.equal(service.bindings.QUERY_PACK_PIN,role==='OWNER'?undefined:
      args.parts[role==='SEARCH'?'search':'genre'].pin);
  }
});

test('mixed, altered or expired cards and indexes fail before deployment',async()=>{
  for(const mutate of [
    a=>a.parts.search.value.records.push('x'),a=>a.parts.genre.pin=a.pin,
    a=>a.owner.generation=a.pin,a=>a.owner.issued++,a=>a.owner.expires++,
    a=>a.now=300,a=>a.now=99,a=>a.parts.search=a.parts.genre
  ]){
    const args=input();
    mutate(args);
    await assert.rejects(buildPrivateServices(args));
  }
});
