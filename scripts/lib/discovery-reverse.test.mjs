import test from 'node:test';
import assert from 'node:assert/strict';
import {groupDue,boundedFamily,groupBudget,member,reverseItems,saveGroups} from './discovery-groups.mjs';
import {compact,languageMatrix} from './discovery.mjs';
test('reverse relationships paginate by ID and omit other parents',async()=>{
  let calls=0;
  const children=await reverseItems(async(_,q)=>{
    assert.match(q,/limit 500/);
    if(!calls++)return Array.from({length:500},(_,i)=>({id:i+20,parent_game:7}));
    assert.match(q,/id > 519/);
    return [{id:520,version_parent:7},{id:521,parent_game:9}];
  },[7]);
  assert.equal(children.get(7).length,501);
  assert.equal(children.size,1);
});
test('season and language fields are compact and public',()=>{
  const game={name:'Game',id:2,game_type:{type:'Season'},summary:'s'.repeat(400),first_release_date:1704067200};
  assert.equal(member(game).summary.length,240);
  assert.equal(member(game).date,'2024-01-01');
  assert.equal(member({...game,game_type:{type:'Mod'}}),undefined);
  assert.equal(member({...game,game_type:{type:'Main Game'}}).summary,undefined);
  assert.deepEqual(languageMatrix({language_supports:['Audio','Interface','Audio'].map(name=>({language:{name:'German'},language_support_type:{name}}))}),[['German',5]]);
});

test('shared parent and edition links are complete and unique',async()=>{
  const m=await reverseItems(async()=>[{id:7,parent_game:1,version_parent:2},{id:8,parent_game:2,version_parent:2}],[1,2]);
  assert.deepEqual(m.get(1).map(g=>g.id),[7]);
  assert.deepEqual(m.get(2).map(g=>g.id),[7,8]);
});
test('optional relationship queries have run-wide time and request limits',async()=>{
  let ms=0;
  const budget=groupBudget(()=>ms);
  await budget.run(async()=>[],async read=>{await read();ms=420001;});
  await assert.rejects(budget.run(async()=>[],async read=>read()),/budget/);
  const other=groupBudget(()=>0);
  await assert.rejects(other.run(async()=>[],async read=>{for(let i=0;i<221;i++)await read()}),/budget/);
  assert.equal(other.usage().requests,220);
});

test('real IGDB Offline status is displayed as servers closed',()=>{
  assert.equal(compact({igdb_id:42,title:'Sample'},{id:42,name:'Sample',game_status:{id:5,status:'Offline'}}).closed,'Servers closed');
});
test('only the oversize family is trimmed to the newest 150',()=>{
 const cards=new Map(),direct=[];
 for(let id=1;id<=2200;id++){
   cards.set('member:'+id,{date:new Date(1600000000000+86400000*id).toISOString().slice(0,10)});
   direct.push([id,'Expansion']);
 }
 const family=boundedFamily({direct,series:[]},cards);
 assert.deepEqual(family.direct,direct.slice(-150).reverse());
 assert.equal(boundedFamily({direct:[],series:[]},cards).direct.length,0);
});
test('only complete or verified empty families get a completion marker',async()=>{
 const sql=async s=>s[0].includes('pg_database_size')?[{bytes:10000}]:[];
 sql.json=x=>x;
 const saved=await saveGroups(sql,async()=>[],[{id:'empty',source:1},{id:'missing',source:2}],
   [{id:1},{id:2,dlcs:[3]}],new Set());
 assert.deepEqual(saved,['empty']);
});

test('skip only recently completed unchanged families and periodically refresh reverse-only children',()=>{
 const record={recentGroup:true,completedSource:'4:123'};
 assert.equal(groupDue(record,{id:4,updated_at:123}),false);
 for(const input of [{id:4},{id:5,updated_at:123},{id:4,updated_at:124}])assert.equal(groupDue(record,input),true);
 for(const row of [{}, {...record,recentGroup:false}])assert.equal(groupDue(row,{id:4,updated_at:123}),true);
});
