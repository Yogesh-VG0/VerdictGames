import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const hour = 3600000;
const day = 24 * hour;
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Use completed protected jobs and independent public samples. A missed
// observation leaves the acceptance gate open. Never infer traffic continuity.
export function renewalEvidence(cycles, samples) {
  if (cycles.length !== 3 || new Set(cycles.map(c => c.run)).size !== 3 ||
      new Set(cycles.map(c => c.head)).size !== 1 ||
      new Set(cycles.flatMap(c => [c.generation, c.recovery])).size !== 6) return false;
  const matches = (c, s) => s.at >= c.at && s.at < c.pages && s.games >= 3 &&
    s.generation === c.generation && s.build === c.build && s.catalogue === c.catalogue && s.pages === c.pages;
  return cycles.every((c, i) => {
    const previous = cycles[i - 1];
    return c.phase === 'accepted' && c.operation === 'scheduled' && /^[a-f0-9]{40}$/.test(c.head) &&
      [c.generation,c.recovery,c.build,c.predecessor,c.routePin,c.candidate].every(sha) &&
      [c.at,c.previousPages,c.pages,c.catalogue].every(Number.isSafeInteger) &&
      c.at < c.previousPages && c.pages > c.previousPages + hour && c.catalogue >= c.pages &&
      (!previous || (previous.generation === c.predecessor && previous.pages === c.previousPages &&
        previous.build === c.build && previous.at < c.at)) &&
      samples.some(s => matches(c, s) && (!cycles[i+1] || s.at < cycles[i+1].at));
  });
}

export function observedRollover(samples, midnight) {
  const valid = s => sha(s.build) && sha(s.generation) && s.games >= 3 && s.at < s.pages && s.pages <= s.catalogue;
  return midnight % day === 0 &&
    samples.some(s => valid(s) && s.at >= midnight - hour && s.at < midnight) &&
    samples.some(s => valid(s) && s.at >= midnight && s.at < midnight + hour);
}

export function selectedObservations(runs,cycles,midnight) {
  const finished = runs.filter(r => r.conclusion === 'success' && r.run_attempt === 1 && r.head_branch === 'main')
    .map(r => ({...r,at:Date.parse(r.run_started_at)})).sort((a,b) => a.at-b.at);
  return [...new Set([finished.filter(r=>r.at<midnight && r.at>=midnight-hour).at(-1),
    finished.find(r=>r.at>=midnight && r.at<midnight+hour),
    ...cycles.map((c,i)=>finished.find(r=>r.at>c.at && r.at<Math.min(c.pages,cycles[i+1]?.at??Infinity)))].filter(Boolean))];
}

// Check the workflow event as well as the journal label. A manual dispatch
// cannot supply evidence of a routine cycle, even if its artifact says so.
export function routineRun(run, actor) {
  if (run.conclusion !== 'success' || run.head_branch !== 'main' || run.run_attempt !== 1) return false;
  const maintenance = run.path === '.github/workflows/scheduled-maintenance.yml';
  if (run.event === 'schedule') return maintenance || run.path === '.github/workflows/prepare-protected-pair.yml';
  return maintenance && run.event === 'workflow_dispatch' && /^[1-9]\d+$/.test(actor ?? '') &&
    String(run.actor?.id) === actor && String(run.triggering_actor?.id) === actor;
}

export function observe(now) {
  const gh = (...args) => execFileSync('gh', args, {encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:15000});
  const api = path => JSON.parse(gh('api', 'repos/Yogesh-VG0/VerdictGames/actions/' + path));
  // A full page of workflow objects exceeds execFileSync's 1 MiB limit.
  // Keep the whole sample window, projecting before stdout reaches Node.
  const history = (workflow,event) => JSON.parse(gh('api',
    'repos/Yogesh-VG0/VerdictGames/actions/workflows/'+workflow+'.yml/runs?branch=main&event='+event+'&per_page=100',
    '--jq','[.workflow_runs[] | {id,conclusion,run_attempt,head_branch,run_started_at,updated_at,created_at,actor_id:.actor.id}]'));
  const runs = history('public-page-health','schedule');
  const actor = process.env.EXTERNAL_CRON_ACTOR_ID;
  if (/^[1-9]\d+$/.test(actor??'')) {
    const slots = history('scheduled-maintenance','workflow_dispatch');
    // A completed maintenance job alone is never proof of public delivery.
    for(const r of slots) if(String(r.actor_id)===actor && /:(13|17):/.test(r.created_at)) runs.push({...r,hourly:true});
  }
  const midnight = Math.floor(now/day)*day;
  const artifacts = api('artifacts?name=paired-public-readback&per_page=3').artifacts;
  const cycles = [];
  for (const item of artifacts) {
    const run = api('runs/' + item.workflow_run.id);
    if (item.expired || item.size_in_bytes > 100000 || !routineRun(run,actor)) break;
    const root = mkdtempSync(join(tmpdir(),'renewal-'));
    gh('run','download',String(run.id),'-n','paired-public-readback','-D',root);
    const row = JSON.parse(readFileSync(join(root,'paired-public.jsonl'),'utf8').trim().split('\n').at(-1));
    if (row.head !== run.head_sha || row.run !== String(run.id) || row.operation !== 'scheduled') break;
    cycles.unshift(row);
  }
  const samples = [];
  for (const r of selectedObservations(runs,cycles,midnight)) {
    const args = ['run','view',String(r.id),'--log'];
    if(r.hourly){
      const job=api('runs/'+r.id+'/jobs?per_page=100').jobs.find(j=>j.name==='public-expiry' && j.conclusion==='success');
      if(!job) continue;
      args.push('--job',String(job.id));
    }
    const match = gh(...args).match(/Verified public observation (\{[^\r\n]+\})/);
    if (match) {
      const sample=JSON.parse(match[1]);
      if(sample.at>=r.at && sample.at<=Date.parse(r.updated_at)+1000) samples.push({...sample,run:r.id});
    }
  }
  return {threeScheduled:renewalEvidence(cycles,samples),sampledUtcRollover:observedRollover(samples,midnight),
    acceptedRuns:cycles.map(c=>c.run),publicRuns:samples.map(s=>s.run)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const now = Date.now();
  // Share the existing health schedule. No extra requests to the website.
  if (now % day >= hour) {
    try {
      const result = observe(now);
      console.log(JSON.stringify(result));
      if (!result.threeScheduled || !result.sampledUtcRollover) console.log('::warning::Renewal or rollover evidence incomplete');
    } catch {
      console.log('::warning::Unable to verify historical receipts');
    }
  }
}
