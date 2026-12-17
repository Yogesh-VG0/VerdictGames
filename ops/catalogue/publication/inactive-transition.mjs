import assert from 'node:assert/strict';
import { migrationDigest as hash } from './reconcile-current-data.mjs';
import { readServingCataloguePlan } from './prepare-serving-catalogue.mjs';

// Compile only the private next_catalogue tables. All row values are bound
// parameters. The table set, mutation types and key shapes are closed.
const table=(plan,t)=>new Map(plan.batches.flat().filter(([name])=>name===t).map(([,v])=>[JSON.stringify(v.slice(0,t==='facet'?3:1)),v]))
const changes=(from,to,t)=>{
 const a=table(from,t),b=table(to,t)
 return {del:[...a].filter(([k])=>!b.has(k)).map(([,v])=>v),put:[...b].filter(([k])=>!a.has(k)).map(([,v])=>v),
 update:[...a].filter(([k,v])=>b.has(k)&&hash(v)!==hash(b.get(k))).map(([k,v])=>[v,b.get(k)])}
}
export function planInactiveTransition(from,to) {
 for(const plan of [from,to]){
   const descriptor=readServingCataloguePlan(plan);
   assert.deepEqual(plan.batches.map(hash),descriptor.batchesSha256);
 }
 assert.ok(to.replaces===from.servingPlanSha256 && to.chartBlocks && to.logicalPlan &&
   to.counts.game===from.counts.game-1 && !from.chartBlocks, 'Requires a pinned one-game restriction');

 assert.ok(from.batches.length && to.batches.every(batch=>batch.length));
 const summary={}
 const ops=[]
 const append=(sql,args)=>{
   const last=ops.at(-1)
   if(sql.startsWith('insert into next_catalogue_facet ') && last?.prefix===sql && last.args.length+args.length<=100 && Buffer.byteLength(JSON.stringify([...last.args,...args]))<200000){
     last.args.push(...args);last.sql+=',(?,?,?,?)';last.n++;return
   }
   ops.push({sql,prefix:sql,args:[...args],n:1})
 }
 const data=Object.fromEntries(Object.keys(from.counts).map(t=>[t,changes(from,to,t)]))
 assert.equal(data.game.del.length,1);
 assert.ok(!data.game.put.length && !data.game_search.update.length);
 assert.equal(data.game_search.del.length,1);
 assert.equal(data.game_search.put.length,0);
 assert.equal(data.facet.update.length,0);
 for(const t of ['facet','search_text','search_source','game_search','game']){
 const {del,put,update}=data[t];summary[t]=[del.length,put.length,update.length]
 if(t==='search_text'||t==='search_source'){for(const [a,b] of update){assert.equal(a[0],b[0]);del.push(a);put.push(b)} update.length=0}
for(const v of del){
 if(t==='facet')append('delete from next_catalogue_facet where kind=? and key=? and rank=? and game_id=?',v)
 if(t==='game')append('delete from next_catalogue_game where id=?',[v[0]])
 if(t==='game_search')append('delete from next_catalogue_game_search where rowid=?',[v[0]])
 if(t==='search_source')append('delete from next_catalogue_search_source where ordinal=? and evidence=?',v)
 if(t==='search_text')append("insert into next_catalogue_search_text(next_catalogue_search_text,rowid,title,developer,publisher,facets,shorts) values('delete',?,?,?,?,?,?)",v)
 }

 for(const [a,b] of update){assert.equal(t,'game');assert.deepEqual(a.slice(0,7),b.slice(0,7));append('update next_catalogue_game set card=?,detail=?,facets=? where id=? and card=? and detail=? and facets=?',[...b.slice(7),a[0],...a.slice(7)])}
 }
 for(const t of ['game','game_search','search_source','search_text','facet']){
 const cols={game_search:'(rowid,title_key,developer_key,publisher_key)',search_text:'(rowid,title,developer,publisher,facets,shorts)'}[t]??''
 const s='insert into next_catalogue_'+t+cols+' values '
 for(const v of data[t].put)append(s+'('+v.map(()=>'?').join(',')+')',v)
 }
 for(let i=0;i<Math.max(from.batches.length,to.batches.length);i++){
 const a=from.batchesSha256[i],b=to.batchesSha256[i]
 if(a===b)continue
 if(!b)append('delete from next_catalogue_batch where ordinal=? and digest=?',[i,a])
 else if(!a)append('insert into next_catalogue_batch values(?,?)',[i,b])
 else append('update next_catalogue_batch set digest=? where ordinal=? and digest=?',[b,i,a])
 }

 const groups=[];let group=[],size=0
 for (const op of ops){
   const len=Buffer.byteLength(JSON.stringify({sql:op.sql,params:op.args}))
   assert(len<250000&&op.args.length<=100)
   if(group.length>=38||size+len>250000){groups.push(group);group=[];size=0}
   group.push(op);size+=len
 }
 if(group.length)groups.push(group)

 const parent=from.servingPlanSha256,target=to.servingPlanSha256;
 const chain=[parent];
 for(const [ordinal,group] of groups.entries()){
   const previous=chain.at(-1);
   chain.push(ordinal===groups.length-1?target:hash({previous,target,ordinal,group}));
 }
 assert.equal(new Set(chain).size,chain.length);
 const costs=groups.map(group=>1+group.reduce((sum,op)=>sum+op.n*
   (/next_catalogue_game where/.test(op.sql)?4:/next_catalogue_(game_search|search_text)/.test(op.sql)?4:1),0));
 const digest=hash({purpose:'inactive-serving-restriction-v1',parent,target,chain,costs,
   groups:groups.map(hash)});
 return {parent,target,summary,groups,chain,costs,digest};
}

export async function resumeInactiveTransition({db,transition,expected,deadline,hold,remaining,clock=Date.now,maxPrefixWrites=Infinity}){
 const {parent,target,chain,groups,costs,digest}=transition;
 assert.equal(digest,expected);
 assert.equal(digest,hash({purpose:'inactive-serving-restriction-v1',parent,target,chain,costs,groups:groups.map(hash)}));
 assert.ok(chain[0]===parent && chain.at(-1)===target && chain.length===groups.length+1);
 const scope=async()=> (await db.prepare('SELECT digest FROM next_catalogue_plan WHERE slot=1',4).bind().first())?.digest;
 let staged=chain.indexOf(await scope());
 assert.ok(staged>=0,'Unknown inactive plan checkpoint');
 const result=outcome=>({outcome,digest,staged,total:groups.length});
 while(staged<groups.length){
   if(clock()+15000>=deadline)return result('checkpointed');
   const group=groups[staged],writes=costs[staged];
   if(costs.slice(0,staged+1).reduce((sum,n)=>sum+n+1,0)>maxPrefixWrites)return result('checkpointed');
   const operations=group.map(({sql,args})=>{
     const limit=sql.startsWith('delete from next_catalogue_game where')?200000:256;
     return {sql,args,limit};
   });
   if(remaining()<operations.reduce((n,o)=>n+o.limit,20000))return result('checkpointed');
   const batchSha256=hash({digest,staged});
   const permit=await hold({batchSha256,writes});
   if(!permit)return result('quota-deferred');
   const until=Math.min(permit.deadline,deadline);
   assert.ok(permit.batchSha256===batchSha256 && permit.rows===writes && clock()<until);
   const guard=db.prepare(`SELECT json_extract(CASE WHEN
     EXISTS (SELECT 1 FROM next_catalogue_plan WHERE slot=1 AND digest=?)
     AND EXISTS (SELECT 1 FROM next_catalogue_verified WHERE digest=?)
     AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name='serving_catalogue_activation')
     AND (unixepoch()+1)*1000 <= ? THEN '[1]' ELSE 'stale inactive plan' END,'$[0]')`,4096)
     .bind(chain[staged],parent,until);
   const advance=db.prepare('UPDATE next_catalogue_plan SET digest=? WHERE slot=1 AND digest=?',4)
     .bind(chain[staged+1],chain[staged]);
   const rows=await db.batch([guard,...operations.map(o=>db.prepare(o.sql,o.limit).bind(...o.args)),advance]);
   assert.ok(rows.length===group.length+2 && rows.every(r=>r.success &&
     Number.isSafeInteger(r.meta?.rows_written) && r.meta.rows_written>=0));
   assert.ok(rows.reduce((n,r)=>n+r.meta.rows_written,0)<=writes,'Write reservation exceeded');
   assert.equal(await scope(),chain[staged+1],'Missing atomic checkpoint');
   staged++;
 }
 return result('awaits-independent-verification');
}

// Negative admission only. A matching private receipt suppresses redundant
// scans, but cannot certify a plan, approve a swap or emit an activation ID.
export async function skipCompletedPrivateScan(db, stage) {
  assert.match(stage,/^[a-f0-9]{64}$/);
  const row=await db.prepare(`SELECT v.digest,v.receipt FROM next_catalogue_plan p
    JOIN next_catalogue_verified v ON v.digest=p.digest
    WHERE p.slot=1 AND v.stage=?`,8).bind(stage).first();
  if (!row) return false;
  assert.match(row.digest,/^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(row.receipt).servingPlanSha256,row.digest);
  return true;
}
