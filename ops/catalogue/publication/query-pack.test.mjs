import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareQueryPack} from './prepare-query-pack.mjs';
import {preparedQueries,queryBytes} from '../edge/query-pack.mjs';

const generation='a'.repeat(64),pin='b'.repeat(64);
const issued=Date.parse('2026-12-16T01:00:00Z'), expires=issued+240000;
function fixture(){
  const search=Array.from({length:165},(_,i)=>{
    const row={id:String(i+1000),slug:'unique-'+i,title:'Nova '+i,score:100-i/2};
    return {row,publicEligible:true,card:i===7?null:{...row,description:'"<test>',tags:null,empty:undefined},
      facets:[i%2?'platform=PC':'platform=Linux',i%3?'genre=Shooter':'genre=Action']};
  });
  const rows=search.slice(20,70).map(({row})=>({catalogueId:row.id,slug:row.slug,name:row.title}));
  return {generation,issued,expires,search,groupKeys:r=>[r.title,r.id],
    explore:[{genre:'action',sort:'rating',definition:'rating',rows,count:rows.length,fetchedAt:new Date(issued).toISOString()}]};
}
const rank=xs=>xs;
const search={kind:'search',query:'nova',facets:[],page:1,pageSize:25};
const read=(pack,state)=>JSON.parse(queryBytes(pack,state,rank))?.data;

test('candidate limit precedes eligibility, retaining order, exact slug lookup and null fields',()=>{
  const pack=prepareQueryPack(fixture());
  const d=read(pack,search);
  assert.equal(d.total,149);
  assert.equal(d.totalIsExact,false);
  assert.equal(d.items[7].id,'1008');
  assert.deepEqual(d.items[0],JSON.parse(JSON.stringify(fixture().search[0].card)));
  assert.equal(read(pack,{...search,query:'unique 164'}).items[0].id,'1164');
  const state={...search,facets:['platform=PC','genre=Shooter']};
  const ids=fixture().search.filter((x,i)=>x.card&&i%2&&i%3).map(x=>x.row.id);
  const results=[1,2,3].flatMap(page=>read(pack,{...state,page}).items.map(x=>x.id));
  assert.deepEqual(results,ids);
  assert.equal(read(pack,{kind:'genre',genre:'action',platform:'',sort:'rating',page:2,pageSize:40}).items.length,10);
  assert.equal(read(pack,{...search,query:'none'}),undefined);
});

test('ambiguous groups always invoke the full representative selection',()=>{
  const pack=prepareQueryPack({...fixture(),groupKeys:r=>[r.title,'shared']});
  assert.equal(JSON.parse(queryBytes(pack,search,rows=>rows.slice(0,1),()=>assert.fail())).data.total,1);
});

test('incomplete or mismatched input cannot become a prepared index',()=>{
  for(const alter of [
    x=>x.search.reverse(),x=>x.search[4].publicEligible=false,x=>x.search[0].card.slug='wrong',
    x=>x.explore[0].count++,x=>x.explore[0].rows[0].catalogueId='missing',x=>x.expires+=300000]){
    const input=fixture();alter(input);
    assert.throws(()=>prepareQueryPack(input));
  }
});

test('owner traffic bypasses lookup and withdrawal, timeout or pin drift never use fallback',async()=>{
  const pack=prepareQueryPack(fixture());
  let time=issued,permit=true;
  const env={PUBLIC_CATALOGUE_GENERATION:generation,READ_ADMISSION_GENERATION:generation,
    QUERY_PACK_PIN:pin,SHELL_GROUP_VISIBILITY:'1',READ_ADMISSION:{getByName:name=>{
      assert.equal(name,'catalogue-r4-projection');
      return {confirmShell:async()=>permit};
    }}};
  const service=preparedQueries({pack,pin,rank,clock:()=>time,normalize:()=>({...search,sort:'relevance'}),
    fallback:{fetch:()=>new Response(null,{status:418})}});
  const send=(headers={},q='q=nova')=>service.fetch(new Request('https://www.verdict.games/api/search?'+q,
    {headers:{accept:'application/json',...headers}}),env);
  const ok=await send();
  assert.equal(ok.status,200);
  assert.match(ok.headers.get('cache-control'),/no-store/);
  const withoutAccept=await service.fetch(new Request('https://www.verdict.games/api/search?q=nova'),env);
  assert.equal(withoutAccept.status,200);
  assert.deepEqual(await withoutAccept.json(),await ok.json());
  assert.equal((await send({accept:'text/html'})).status,418);
  assert.equal((await send({cookie:'session=private'})).status,418);
  assert.equal((await send({},'q=nova&q=private')).status,418);
  assert.equal((await send({},'q=nova&minReviews=100')).status,418);
  for(permit of [false,'true',null])assert.equal((await send()).status,503);
  permit=true;
  env.QUERY_PACK_PIN=generation;
  assert.equal((await send()).status,503);
  env.QUERY_PACK_PIN=pin;
  time=expires;
  assert.equal((await send()).status,503);
});

test('compact order resolves only possible collisions before ranking all representatives',()=>{
  const data=fixture();
  const rankingTerms=(row,now)=>{
    assert.equal(now,issued);
    return [row.score,0,0,0];
  };
  const pack=prepareQueryPack({...data,rankingTerms,groupKeys:r=>[r.title,Number(r.id)<1002?'shared':r.id]});
  assert.equal(pack.records[2][0],null);
  const body=queryBytes(pack,search,rows=>{
    assert.deepEqual(rows.map(row=>row.id),['1000','1001']);
    return rows.slice(1);
  },rows=>rows.sort((a,b)=>b.terms[0]-a.terms[0]||a.ordinal-b.ordinal));
  const {items,total}=JSON.parse(body).data;
  assert.equal(total,148);
  assert.deepEqual(items.slice(0,2).map(x=>x.id),['1001','1002']);
  assert.throws(()=>queryBytes(pack,search,rank),/Missing prepared ranker/);
  assert.throws(()=>prepareQueryPack({...data,rankingTerms:()=>[0,Infinity,1,2]}),/Invalid ranking/);
});

test('short queries and sparse filters preserve exact slugs, hidden slots and stable paging',()=>{
  const input=fixture();
  for(const [i,x] of input.search.entries()){
    if(i<150)x.facets.push('year=2020');
    if(i===149)x.facets.push('genre=Last');
  }
  const pack=prepareQueryPack(input);
  const state={...search,facets:['year=2020'],query:'no'};
  const {total,totalIsExact}=read(pack,state);
  assert.equal(total,149);
  assert.equal(totalIsExact,false);
  const ids=[1,2,3,4,5,6].flatMap(page=>read(pack,{...state,page}).items.map(x=>x.id));
  assert.deepEqual(ids,input.search.slice(0,150).filter(x=>x.card).map(x=>x.row.id));
  const last={...state,facets:['year=2020','genre=Last']};
  assert.equal(read(pack,{...last,query:'unique 149'}).items[0].id,'1149');
  assert.equal(read(pack,{...last,query:'unique 148'}).total,0);
  assert.equal(read(pack,{...last,query:'no'}).total,1);
  assert.equal(read(pack,{...search,query:'no'}).totalIsExact,false);
  assert.equal(read(pack,{...search,query:'zz'}),undefined);
});
