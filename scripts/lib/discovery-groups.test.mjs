import test from 'node:test';
import assert from 'node:assert/strict';
import {family,member,companyLogo,studioLogosForCredit,verifiedBundle,saveGroups} from './discovery-groups.mjs';
test('relations use stable IDs, shared membership, parents, and exclude self',()=>{
  const a=family({id:1,dlcs:[1,2],expansions:[2,3],version_parent:4,ports:[5],
    collections:[{id:7,games:[1,2,3,3]}],franchises:[{id:7,games:[4,5]}]});
  assert.deepEqual(a.direct,[[2,'DLC'],[3,'Expansion'],[5,'Port'],[4,'Original edition']]);
  assert.deepEqual([...a.series],[['collections:7',[1,2,3]]]);
  assert.equal(member({id:2,name:'Example',themes:[{name:'Erotic'}]}),undefined);
  assert.equal(member({id:3,name:'Game',first_release_date:1704067200}).year,2024);
});
test('company logos require one exact developer credit',()=>{
  const company={name:'Studio',logo:{image_id:'abc123'}};
  const g={involved_companies:[{developer:false,company}]};
  assert.equal(companyLogo(g,'Studio'),null);
  g.involved_companies[0].developer=true;
  assert.equal(companyLogo(g,'Studio'),'abc123');
  assert.equal(companyLogo(g,'Studios'),null);
});

test('membership-only bundle fallback requires matching ID, title and developer',()=>{
  const row={igdb_id:1,title:'Example',developer:'Studio'};
  const g={id:1,name:'Example',game_type:{type:'Bundle'},involved_companies:[{developer:true,company:{name:'Studio'}}]};
  assert.equal(verifiedBundle(row,g),true);
  for(const patch of [{igdb_id:2},{developer:'Other'},{title:'Example II'}])assert.ok(!verifiedBundle({...row,...patch},g));
});
test('studio aliases, unsafe replacements and space reserve are independent',async()=>{
  const writes=[];
  let bytes=200000000;
  const sql=(strings,arg)=>strings[0].includes('pg_database_size')?[{bytes}]:writes.push(arg);
  sql.json=x=>x;
  const run=()=>saveGroups(sql,async()=>[{id:2,name:'Unsafe',themes:[{name:'Erotic'}]}],
    [{id:'local',source:1,developer:'Hazelight'}],[{id:1,dlcs:[2],involved_companies:[
      {developer:true,company:{name:'Hazelight',logo:{image_id:'abc123'}}}]}],new Set());
  await run();
  assert.ok(writes[0].find(e=>e.key==='member:2').payload.blocked);
  assert.equal(writes[0].find(e=>e.key==='studio:hazelight studios').payload.logo,'abc123');
  bytes=295000000;
  await run();
  assert.deepEqual(writes[1],['member:2']);
  assert.equal(writes.length,2);
});

import {editionSignal} from './discovery-groups.mjs';
import {rankCatalogue} from './catalogue-similarity.mjs';
import {validateLists} from './publish-similar.mjs';
test('edition mismatches only produce isolated similarity evidence',()=>{
  const game={title:'Example',igdb_id:9,steam_app_id:11};
  const source={id:9,name:'Example',themes:[{name:'History'}],similar_games:[7],
    external_games:[{uid:'88'}],websites:[{url:'https://store.steampowered.com/app/88/'}],rating:80};
  assert.deepEqual(editionSignal(game,source),{source:9,title:'Example',series:[],themes:['History'],similar:[7]});
  assert.equal(editionSignal({...game,title:'Example II'},source),undefined);
  assert.equal(editionSignal(game,{...source,id:11}),undefined);
});
test('both directions count, public eligibility is mandatory and partial results cannot publish',()=>{
  const make=(id,extra={})=>({id:String(id),title:'Example '+String.fromCharCode(65+id),igdb_id:id,
    release_date:'2022-01-01',has_cover:true,tags:['Specific'],...extra});
  const rows=[make(1,{signal:{similar:[2]}}),make(2),make(3,{withdrawn:true}),make(4,{is_adult:true}),
    make(5,{release_date:'2030-01-01'}),make(6,{is_provisional:true})];
  const result=rankCatalogue(rows,'2026-12-31');
  assert.deepEqual(result.lists.get('1'),['2']);
  assert.deepEqual(result.lists.get('2'),['1']);
  assert.equal(result.lists.size,3);
  validateLists([rows[0],rows[1],rows[4]],result);
  assert.throws(()=>validateLists(rows,result));
  assert.throws(()=>validateLists(rows,{...result,top:{total:2,empty:1}}));
});
test('rare common mechanics outweigh feature overlap and famous but unrelated games',()=>{
  const rows=Array.from({length:40},(_,i)=>({id:'id'+i,igdb_id:i+1,title:'Title '+i,has_cover:true,
    tags:i<2?['Factory automation','Co-op']:['Co-op','Controller Support','Gore'],
    release_date:'2020-01-01',review_count:i*10000}));
  const {lists}=rankCatalogue(rows,'2026-12-31');
  assert.deepEqual(lists.get('id0'),['id1']);
});

test('logos preserve commas in credited studio names, roles and reviewed aliases',()=>{
  const dev=(name,id)=>({developer:true,company:{name,logo:{image_id:id}}});
  const g={involved_companies:[dev('Studio, Inc.','abc123'),dev('Studio','xyz567'),dev('Hazelight','logo2')]};
  assert.deepEqual(studioLogosForCredit(g,'Studio, Inc.'),[{name:'Studio, Inc.',logo:'abc123'}]);
  assert.deepEqual(studioLogosForCredit(g,'Hazelight Studios'),[{name:'Hazelight Studios',logo:'logo2'}]);
  g.involved_companies.push(dev('Studio, Inc.','another'));
  assert.deepEqual(studioLogosForCredit(g,'Studio, Inc.'),[]);
  assert.deepEqual(studioLogosForCredit({involved_companies:[{...dev('Studio','logo1'),developer:false}]},'Studio'),[]);
});
