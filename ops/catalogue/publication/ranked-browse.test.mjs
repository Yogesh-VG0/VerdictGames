import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareRankedBrowse} from './prepare-ranked-browse.mjs';
import {prepareQueryPack} from './prepare-query-pack.mjs';
import {preparedQueries} from '../edge/query-pack.mjs';

test('private Search ranks verified co-op games, binds cursors and checks visibility',async()=>{
  const generation='a'.repeat(64),pin='b'.repeat(64);
  const issued=Date.parse('2026-12-16T01:00:00Z'),expires=issued+240000;
  const games=Array.from({length:37},(_,i)=>({
    id:String(1000+i),slug:'nova-'+i,title:'Nova '+i,developer:'D',publisher:'P',
    score:100-i,verdict_score:90,confidence:i,igdb_id:i+100,cover_image:'/cover.webp',
    genres:['Action'],tags:['Co-op'],platforms:i===33?['Linux']:['PC'],
    review_count:i===31?99:100,release_date:'2022-01-01',monetization:'Paid',
  }));
  const evidence=new Map(games.map((g,i)=>[g.id,{source:'igdb',providerId:g.igdb_id,
    slug:i===35?'different-edition':g.slug,modes:['co-op']}]));
  const search=games.map((row,i)=>({row,card:i===32?null:{...row,reviewCount:row.review_count},
    publicEligible:true,facets:[]}));
  const pack=prepareQueryPack({generation,issued,expires,search,explore:[]});
  pack.ranked=prepareRankedBrowse(games,search,evidence);
  let permit=true,time=issued;
  const env={PUBLIC_CATALOGUE_GENERATION:generation,READ_ADMISSION_GENERATION:generation,
    QUERY_PACK_PIN:pin,SHELL_GROUP_VISIBILITY:'1',READ_ADMISSION:{getByName:()=>({confirmShell:async()=>permit})}};
  const service=preparedQueries({pack,pin,clock:()=>time,
    normalize:p=>({sort:p.get('sort'),page:Number(p.get('page')??1)}),
    fallback:{fetch:()=>new Response(null,{status:418})}});
  const scope='platform=PC&sort=catalogue-rank&minReviews=100&mode=co-op';
  const send=(q=scope,headers={})=>service.fetch(new Request('https://www.verdict.games/api/search?'+q,{headers}),env);
  const response=await send();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const {data}=await response.json();
  assert.equal(data.items.length,25);
  assert.ok(data.hasMore);
  const next=scope+'&page=2&after='+data.nextCursor;
  const end=(await (await send(next)).json()).data;
  assert.equal(end.hasMore,false);
  assert.deepEqual([...data.items,...end.items].map(x=>x.slug),
    games.filter((_,i)=>![35,33,32,31].includes(i)).reverse().map(x=>x.slug));
  for(const q of [next.replace('100','1000'),next.replace('page=2','page=3'),next.replace(/\.\d+$/,'.1')]){
    assert.equal((await send(q)).status,503);
  }
  assert.equal((await send(scope,{cookie:'session=private'})).status,418);
  assert.equal((await send(scope+'&mode=co-op')).status,418);
  permit=false;
  assert.equal((await send()).status,503);
  permit=true;
  time=expires;
  assert.equal((await send()).status,503);
});
