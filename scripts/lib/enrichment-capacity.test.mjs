import assert from 'node:assert/strict';
import test from 'node:test';
import { admitsFullRefresh, enrichmentReport, interleaveRefresh, measureEnrichment } from './enrichment-capacity.mjs';

test('a small successful batch does not qualify a full refresh cycle', () => {
  const sample = { total:8360, week:77, fresh:77, unknown:6, ancient:8050, oldest_hours:6900 };
  assert.deepEqual(enrichmentReport(sample), { ...sample, backlog:8283, required_per_day:186,
    distinct_week_floor:1301, below_pace:true });
  assert.equal(enrichmentReport({ ...sample, week:1301, fresh:1301, ancient:0 }).below_pace,false);
  assert.equal(enrichmentReport({ ...sample, week:0, fresh:8360, unknown:0, ancient:0 }).below_pace,false);
  assert.throws(()=>enrichmentReport({ ...sample, fresh:75 }));
  assert.throws(()=>enrichmentReport({ ...sample, oldest_hours:null }));
  assert.throws(()=>enrichmentReport({ ...sample, total:0 }));
});

test('one aggregate query covers missing observations even during holds', async()=>{
  let calls=0;
  const report=await measureEnrichment(async ([query])=>{
    calls++;
    assert.match(query,/FROM public.games/);
    assert.match(query,/last_enriched_at>now/);
    return [{total:100,week:0,fresh:0,unknown:100,ancient:0,oldest_hours:null}];
  });
  assert.equal(calls,1);
  assert.equal(report.backlog,100);
  assert.equal(report.below_pace,true);
});

test('fair interrupted prefixes preserve queue order, identity and retry cadence',()=>{
  const priority=[{id:1},{id:2}], rotating=[{id:3},{id:4},{id:5}];
  const result=interleaveRefresh(priority,rotating);
  assert.deepEqual(result.map(r=>[r.id,r.dueDays]),[[1,1],[3,45],[2,1],[4,45],[5,45]]);
  assert.deepEqual(interleaveRefresh([],rotating).map(r=>r.id),[3,4,5]);
  assert.deepEqual(interleaveRefresh(priority,[]).map(r=>r.id),[1,2]);
  assert.equal(priority[0].dueDays,undefined);
});

test('allow provider retries without exhausting the remaining budget',()=>{
  assert.equal(admitsFullRefresh(3,(host,n)=>host==='https://api.rawg.io' && n<=12),true);
  assert.equal(admitsFullRefresh(3,(_,n)=>n<=11),false);
  assert.equal(admitsFullRefresh(-1),false);
});
