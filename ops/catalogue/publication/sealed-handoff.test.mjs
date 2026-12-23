import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { eligibleHandoff, replacementId, expiredId, approvedSlot, assertReplacement } from './sealed-handoff.mjs';

test('the first approved slot can hand off a sealed stage despite a skipped general publisher', () => {
  const yaml = readFileSync(new URL('../../../.github/workflows/scheduled-maintenance.yml', import.meta.url),'utf8');
  const stage = yaml.split('  catalogue-serving-stage:')[1].split('    uses:')[0];
  assert.match(stage, /vars\.VERDICT_VERCEL_HOME_CHUNK == '' &&\s+vars\.CATALOGUE_AUTOMATIC_SERVING_STAGE != ''/);
  const job = yaml.split('  catalogue-serving-activation:')[1].split('    uses:')[0];
  for (const check of ['always() && !cancelled()', 'github.run_attempt == 1',
    "needs.catalogue-serving-stage.result == 'success'", "needs.catalogue-serving-stage.outputs.serving_plan != ''",
    "github.ref == 'refs/heads/main'", "github.event.inputs.mode == 'external_cron'",
    'github.actor_id == vars.CATALOGUE_EXTERNAL_CRON_ACTOR_ID', "vars.CATALOGUE_REVIEWED_STEAM_CORRECTION_ENABLED != 'true'"]) {
    assert.ok(job.includes(check),check);
  }
});

test('activation is limited to one exact slot, attempt and exclusive deadline', () => {
  const from = Date.parse(approvedSlot), until = from + 29*60000;
  const input = { candidate:replacementId, from, until, slot:approvedSlot, attempt:'1', now:from };
  assert.ok(eligibleHandoff(input));
  assert.ok(eligibleHandoff({...input, now:until-1}));
  for (const override of [{candidate:expiredId},{from:from-1},{until:until+1},{attempt:'2'},{now:until},
    {now:from-1},{slot:'2026-12-16T00:17:00.000Z'},{slot:undefined}]) {
    assert.equal(eligibleHandoff({...input,...override}),false);
  }
  assert.throws(()=>assertReplacement({prior:{id:expiredId,candidate:{}},next:{id:replacementId},
    expiredCandidate:expiredId,claimed:0,now:from-1000}));
});
