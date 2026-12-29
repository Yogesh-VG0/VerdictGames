import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repo = 'Yogesh-VG0/VerdictGames';
const workflow = 442120840;
const minute = 60000;

// A delayed start can conceal the next missed slot in an age-only check.
// This measures starts and outcomes, never substitutes for database receipts.
export function dailyHealth(runs, now) {
  assert.ok(Number.isSafeInteger(now) && Array.isArray(runs) && runs.length <= 10);
  const due = new Date(now);
  due.setUTCHours(15,37,0,0);
  if (now < due.getTime() + 90 * minute) due.setUTCDate(due.getUTCDate()-1);
  const verified = [];
  for (const r of runs) {
    const at = Date.parse(r.created_at);
    assert.ok(r.workflow_id === workflow && r.path === '.github/workflows/catalogue-health.yml' &&
      r.head_branch === 'main' && r.head_repository?.full_name === repo && r.event === 'schedule' &&
      Number.isSafeInteger(r.id) && r.id > 0 && Number.isSafeInteger(r.run_attempt) && r.run_attempt > 0 &&
      at <= Date.parse(r.updated_at) && Date.parse(r.updated_at) <= now &&
      (r.status === 'completed' ? !!r.conclusion : !r.conclusion));
    if (r.run_attempt === 1) verified.push({at,run:r});
  }
  verified.sort((a,b)=>b.at-a.at);
  const latest = verified[0];
  if (!latest || latest.at < due.getTime()) return {status:'overdue'};
  const {at,run} = latest;
  const status = run.status === 'completed' ? (run.conclusion === 'success' ? 'passed' : 'failed')
    : now-at > 10*minute ? 'stalled' : 'pending';
  return {status,id:run.id,ageMinutes:Math.floor((now-at)/minute)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const endpoint = 'repos/'+repo+'/actions/workflows/'+workflow+'/runs?branch=main&event=schedule&per_page=10';
    const data = execFileSync('gh',['api',endpoint],{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']});
    const result = dailyHealth(JSON.parse(data).workflow_runs,Date.now());
    const label = 'Daily catalogue health '+result.status+
      (result.id ? ' (run '+result.id+', started '+result.ageMinutes+' min ago)' : ' (15:37 UTC + 90 min)');
    console.log(['passed','pending'].includes(result.status) ? label : '::warning::'+label);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,label+'\n');
  } catch {
    console.error('::warning::Unable to verify daily catalogue health schedule');
    process.exitCode=1;
  }
}
