import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { migrationDigest } from './reconcile-current-data.mjs';
import { compactServingPlan, verifyChartBlocks, chartStage, checkChartWindow, stageChartBlocks } from './isolated-chart-stage.mjs';

test('isolated chart resume rejects drift and recovers an atomic commit without consuming the old hold', async () => {
  using sql = new DatabaseSync(':memory:');
  const batches = [Array.from({length:900}, (_,i) => ['facet',['chart','score',i+1,'game-'+i]])];
  const desc = { stage:'a'.repeat(64), chartDay:'2026-12-17', counts:{facet:900}, batchesSha256:batches.map(migrationDigest) };
  const plan = { ...desc, servingPlanSha256:migrationDigest(desc), batches };
  const { digest } = chartStage(plan);
  const input = { stage:desc.stage, chartDay:desc.chartDay, chartBlocks:digest, plan:plan.servingPlanSha256, from:1, until:300000 };
  assert.ok(checkChartWindow(input,2));
  assert.equal(checkChartWindow(input,300000),false);
  assert.throws(()=>checkChartWindow({...input,extra:true},2));
  const claims = new Set();
  let lost = true;
  const db = {
    prepare(query) { return { bind(...params) {
      return { first:()=>sql.prepare(query).get(...params),
        all:()=>({results:sql.prepare(query).all(...params)}),run:()=>sql.prepare(query).run(...params) };
    } }; },
    batch([s]) {
      const r=s.run();
      if (lost && claims.size===2) { lost=false; throw Error('lost reply'); }
      return [{success:true,meta:{rows_written:r.changes}}];
    },
  };
  const opts = { db,input,plan,deadline:200000,clock:()=>100,remaining:()=>100000,
    hold({batchSha256,writes}) {
      assert.ok(!claims.has(batchSha256));
      claims.add(batchSha256);
      return { batchSha256,rows:writes,deadline:200000 };
    } };
  await assert.rejects(stageChartBlocks({...opts,input:{...input,chartBlocks:'b'.repeat(64)}}));
  assert.equal((await stageChartBlocks({...opts,hold:()=>null})).outcome,'quota-deferred');
  await assert.rejects(stageChartBlocks(opts),/lost reply/);
  assert.equal((await stageChartBlocks({...opts,hold:()=>null})).staged,24);
  assert.equal((await stageChartBlocks(opts)).staged,29);
  assert.equal((await stageChartBlocks(opts)).outcome,'verified-isolated-chart');
  assert.equal(claims.size,3);
  const physical = compactServingPlan(plan,digest);
  assert.equal(physical.logicalPlan,plan.servingPlanSha256);
  assert.equal(physical.counts.facet,0);
  assert.notEqual(physical.servingPlanSha256,plan.servingPlanSha256);
  assert.equal(await verifyChartBlocks(db,plan,digest),digest);
  await assert.rejects(verifyChartBlocks(db,plan,'d'.repeat(64)),/binding differs/);
  sql.exec("UPDATE isolated_chart_" + digest + " SET entries='[[1]]'");
  await assert.rejects(stageChartBlocks(opts),/readback differs/);
  await assert.rejects(verifyChartBlocks(db,plan,digest),/readback differs/);
});
