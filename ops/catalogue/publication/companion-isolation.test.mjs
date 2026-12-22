import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const workflow = readFileSync(new URL('../../../.github/workflows/scheduled-maintenance.yml', import.meta.url), 'utf8');
const job = workflow.split('  prepare-refreshed-pair:')[1].split('    uses:')[0];

test('only the independently failed companion may coexist with a verified upcoming feed', () => {
  assert.match(workflow, /companion_result: .*steps\.companion\.outcome/);
  assert.match(workflow, /Run due bounded companion maintenance\s+id: companion/);
  assert.doesNotMatch(workflow.split('id: companion')[1].split('run: node scripts/run-hosted-companion-maintenance')[0], /continue-on-error/);
  assert.ok(job.replace(/\s+/g, ' ').includes("!cancelled() && needs.resolve.result == 'success' && (needs.run.result == 'success' || (needs.run.result == 'failure' && needs.run.outputs.companion_result == 'failure' && needs.resolve.outputs.job == 'refresh-upcoming-snapshot')) &&"));
  assert.match(job, /github.actor_id == vars.CATALOGUE_EXTERNAL_CRON_ACTOR_ID && github.run_attempt == '1'/);
  assert.match(job, /needs.run.outputs.claimed_slot == 'true' && needs.run.outputs.persisted_job_step == 'success'\s*$/);
  assert.match(workflow, /steps.maintenance_job.outputs.verified_upcoming_slot != needs.resolve.outputs.slot\) &&\s+'unverified'/);
});
