import test from 'node:test';
import assert from 'node:assert/strict';
import {family,member,companyLogo,verifiedBundle,saveGroups} from './discovery-groups.mjs';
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
