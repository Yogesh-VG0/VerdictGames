import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repo = 'Yogesh-VG0/VerdictGames';
const workflow = 472136651;
const minute = 60000;

// Observe independently from the dispatcher. Never download a checkpoint,
// refresh a timestamp, authorize a route, or dispatch a replacement here.
export function sourceHealth(api, now = Date.now) {
  const runs = api('workflows/'+workflow+'/runs?branch=main&per_page=10').workflow_runs;
  assert.ok(Array.isArray(runs) && runs.length <= 10);
  const stamp = now();
  for (const r of runs) {
    assert.ok(r.head_repository?.full_name === repo && r.head_branch === 'main' &&
      r.workflow_id === workflow && r.path === '.github/workflows/catalogue-source.yml' &&
      Number.isSafeInteger(r.id) && r.id > 0 && Date.parse(r.created_at) <= stamp);
  }
  runs.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
  const issues = [];
  if (runs.some(r=>r.status!=='completed' && stamp-Date.parse(r.created_at)>45*minute))
    issues.push('stalled job');
  const newest = runs.find(r=>r.status==='completed');
  if (newest && newest.conclusion !== 'success') issues.push('latest job unsuccessful');
  const run = runs.find(r=>r.status==='completed' && r.conclusion==='success' && r.run_attempt===1);
  if (!run) return {issues:[...issues,'no successful first attempt']};
  const page = api('runs/'+run.id+'/artifacts?per_page=10');
  assert.ok(Array.isArray(page.artifacts) && page.total_count === page.artifacts.length);
  const valid = a=>a.workflow_run?.id===run.id && a.expired===false && a.size_in_bytes>0 &&
    Date.parse(a.expires_at)>stamp;
  const sealed = page.artifacts.filter(a=>a.name==='sealed-source-v1');
  const sourceMinutes = Math.floor((stamp-Date.parse(run.created_at))/minute);
  if (sealed.length!==1 || !valid(sealed[0]) || sealed[0].size_in_bytes>13000000)
    issues.push('missing or invalid source checkpoint');
  else if (Date.parse(sealed[0].expires_at)-stamp<6*60*minute) issues.push('checkpoint near expiry');
  if (sourceMinutes>=195) issues.push('source check overdue');
  const clocks = page.artifacts.filter(a=>a.name.startsWith('service-clock-v1-'));
  let serviceMinutes = null;
  if (clocks.length) {
    const captured = Number(/^service-clock-v1-(\d{13})$/.exec(clocks[0].name)?.[1]);
    if (clocks.length!==1 || !valid(clocks[0]) || !(captured<=stamp && captured>0))
      issues.push('invalid service clock');
    else {
      serviceMinutes = Math.floor((stamp-captured)/minute);
      if (serviceMinutes>=360) issues.push('retained service expired');
      else if (serviceMinutes>=240) issues.push('retained service renewal overdue');
    }
  }
  return {run:run.id,sourceMinutes,serviceMinutes,issues};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result=sourceHealth(path=>JSON.parse(execFileSync('gh',['api','repos/'+repo+'/actions/'+path],
      {encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']})));
    const label='Catalogue source observation '+JSON.stringify(result);
    console.log((result.issues.length?'::warning::':'')+label);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,label+'\n');
  } catch {
    console.error('::warning::Unable to verify catalogue source and service clocks');
    process.exitCode=1;
  }
}
