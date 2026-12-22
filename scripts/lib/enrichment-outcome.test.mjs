import test from 'node:test';
import assert from 'node:assert/strict';
import {enrichmentOutcome} from './enrichment-outcome.mjs';

function receipt(changes={}, coverage={}) {
  return {total:3, refreshed:3, failed:0, budgetDeferred:0, ...changes,
    coverage:{priority:1, rotating:2, fullSuccess:1, compactSuccess:2, locked:0,
      exceptions:0, deferred:0, ...coverage}};
}

test('mixed complete and compact successes reconcile separately',()=>{
  assert.equal(enrichmentOutcome(receipt()),'success');
  assert.throws(()=>enrichmentOutcome(receipt({}, {fullSuccess:3})),/Inconsistent/);
  assert.throws(()=>enrichmentOutcome(receipt({budgetDeferred:1})),/Inconsistent/);
  assert.throws(()=>enrichmentOutcome(receipt({}, {exceptions:1})),/Inconsistent/);
});
test('record partial writes without reporting a successful sweep',()=>{
  const partial={failed:1,refreshed:2};
  assert.equal(enrichmentOutcome(receipt(partial,{deferred:1,fullSuccess:0})),'deferred');
  assert.equal(enrichmentOutcome(receipt(partial,{exceptions:1,fullSuccess:0})),'error');
  assert.equal(enrichmentOutcome(receipt({refreshed:0,failed:3},{deferred:3,fullSuccess:0,compactSuccess:0})),'error');
});
test('leases, omissions, upstream failures and budget exhaustion remain distinct',()=>{
  assert.equal(enrichmentOutcome(receipt({refreshed:2},{locked:1,fullSuccess:0})),'deferred');
  assert.equal(enrichmentOutcome(receipt({total:2,refreshed:2,budgetDeferred:1},{compactSuccess:1})),'deferred');
  assert.equal(enrichmentOutcome(receipt(),{unavailable:1}),'error');
  assert.equal(enrichmentOutcome(receipt(),{deferred:2}),'deferred');
  assert.equal(enrichmentOutcome(receipt(),null,{budget_exhausted:['rawg']}),'deferred');
});

test('full rotation excludes priority repeats and cannot count compact writes',()=>{
  const full={fullSuccess:3,compactSuccess:0,fullRotationSuccess:2};
  assert.equal(enrichmentOutcome(receipt({},full)),'success');
  for (const fullRotationSuccess of [-1,0,1,3,NaN]) {
    assert.throws(()=>enrichmentOutcome(receipt({},{...full,fullRotationSuccess})),/Inconsistent/);
  }
  assert.throws(()=>enrichmentOutcome(receipt({},{fullRotationSuccess:1})),/Inconsistent/);
});
