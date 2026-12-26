import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestGameDirect, reEnrichBatch, recordRefreshDeferral } from './ingest-pipeline.mjs';
import { enrichmentOutcome } from './enrichment-outcome.mjs';

test('one reason per deferral, bounded to fixed counters even with malformed or missing codes', () => {
  const coverage = {deferred:0};
  for (let n=0; n<26; n++) recordRefreshDeferral(coverage,'igdb-nonbase');
  recordRefreshDeferral(coverage,'igdb-absent');
  recordRefreshDeferral(coverage,undefined);
  assert.deepEqual(coverage, {deferred:28, deferredReasons:{'igdb-nonbase':26,'igdb-absent':1,other:1}});
  for (const value of ['__proto__','constructor','some query', {message:'untrusted'},...Array.from({length:100},(_,n)=>'value'+n)]) {
    recordRefreshDeferral(coverage,value);
  }
  assert.deepEqual(coverage.deferredReasons,{'igdb-nonbase':26,'igdb-absent':1,other:105});
  assert.equal(Object.values(coverage.deferredReasons).reduce((a,b)=>a+b,0),coverage.deferred);
});

test('a failed lease attempt is separate from budget, exception and lock totals, with no extra reads',async t=>{
  const item = {id:'sample-game-id', title:'Private example', igdb_id:57, last_enriched_at:null};
  const checkpoints=[];
  let providerCalls=0, lookups=0;
  t.mock.method(globalThis,'fetch',async()=>{ providerCalls++; throw Error('Unexpected request'); });
  const sql = (parts,...args)=>{
    const query=parts.join('?').trim();
    if (query.startsWith('WITH due AS')) return [item];
    if (query.startsWith('UPDATE games SET is_refreshing = true') || query.startsWith('UPDATE public.games SET is_refreshing=false')) return [{id:item.id}];
    if (query.startsWith('SELECT id, slug, release_status')) {lookups++;return [];}
    if (query.startsWith('INSERT INTO public.maintenance_item_due_state')) checkpoints.push(args);
    return [];
  };
  sql.begin = async fn=>fn(sql);
  const receipt=await reEnrichBatch(sql,{limit:1});
  assert.equal(providerCalls,0);
  assert.equal(lookups,1);
  assert.equal(checkpoints.length,1);
  assert.equal(checkpoints[0][4],false);
  assert.deepEqual(receipt.coverage.deferredReasons,{'missing-target':1});
  assert.equal(receipt.coverage.deferred,1);
  assert.equal(receipt.coverage.exceptions+receipt.coverage.locked+receipt.budgetDeferred,0);
  assert.equal(receipt.failed,1);
  assert.equal(receipt.fullWrites.length,0);
  assert.equal(enrichmentOutcome(receipt,null,null),'error');
  assert.doesNotMatch(JSON.stringify(receipt.coverage),/sample-game-id|Private example|Expected catalogue/);
});

test('direct refusal codes do not reuse provider text or alter request ordering',async t=>{
  const old = process.env.RAWG_API_KEY;
  process.env.RAWG_API_KEY='mock-only';
  t.after(()=>{if (old === undefined) delete process.env.RAWG_API_KEY; else process.env.RAWG_API_KEY=old;});
  const requests=[];
  const target={id:'fixture',slug:'example',rawg_id:37,igdb_id:12,steam_app_id:18};
  const sql=(parts)=>parts[0].startsWith('SELECT id, slug, release_status') ? [target] : [];
  t.mock.method(globalThis,'fetch',async input=>{
    const path=new URL(input).pathname;
    requests.push(path);
    return Response.json(path.endsWith('/37') ? {id:37,name:'Example',slug:'example'} :
      {results:path.endsWith('/stores') ? [{store_id:1,url:'https://store.steampowered.com/app/19/'}] : []});
  });
  const run=options=>ingestGameDirect(sql,'Private example',{expectedGameId:target.id,forceRefresh:true,...options});
  assert.equal((await run({queuedIgdbId:11,rotationEvidence:new Map()})).deferCode,'identity-changed');
  assert.deepEqual(requests,[]);
  assert.equal((await run({})).deferCode,'steam-mismatch');
  assert.deepEqual(requests,['/api/games/37','/api/games/37/screenshots','/api/games/37/stores']);
  const declined=await run({rejectResolvedTitle:()=> 'untrusted details'});
  assert.equal(declined.deferCode,'title-rejected');
  const coverage={deferred:0};
  recordRefreshDeferral(coverage,declined.deferCode);
  assert.deepEqual(coverage,{deferred:1,deferredReasons:{'title-rejected':1}});
});
