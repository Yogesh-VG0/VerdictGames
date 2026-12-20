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

function observe(now) {
  const gh = (...args) => execFileSync('gh', args, {encoding:'utf8', stdio:['ignore','pipe','pipe'], timeout:15000});
  const api = path => JSON.parse(gh('api', 'repos/Yogesh-VG0/VerdictGames/actions/' + path));
  const runs = api('workflows/public-page-health.yml/runs?branch=main&event=schedule&per_page=100').workflow_runs;
  const midnight = Math.floor(now/day)*day;
  const artifacts = api('artifacts?name=paired-public-readback&per_page=3').artifacts;
  const cycles = [];
  for (const item of artifacts) {
    const run = api('runs/' + item.workflow_run.id);
    if (item.expired || item.size_in_bytes > 100000 || run.conclusion !== 'success' || run.head_branch !== 'main' ||
        run.run_attempt !== 1 || !['.github/workflows/prepare-protected-pair.yml','.github/workflows/scheduled-maintenance.yml'].includes(run.path)) break;
    const root = mkdtempSync(join(tmpdir(),'renewal-'));
    gh('run','download',String(run.id),'-n','paired-public-readback','-D',root);
    const row = JSON.parse(readFileSync(join(root,'paired-public.jsonl'),'utf8').trim().split('\n').at(-1));
    if (row.head !== run.head_sha || row.run !== String(run.id) || row.operation !== 'scheduled') break;
    cycles.unshift(row);
  }
  const finished = runs.filter(r => r.conclusion && r.run_attempt === 1)
    .map(r => ({...r,at:Date.parse(r.run_started_at)})).sort((a,b) => a.at-b.at);
  const selected = new Set([finished.filter(r=>r.at<midnight).at(-1),finished.find(r=>r.at>=midnight),
    ...cycles.map(c=>finished.find(r=>r.at>c.at && r.at<c.pages))]);
  const samples = [];
  for (const r of selected) {
    if (r?.conclusion !== 'success') continue;
    const match = gh('run','view',String(r.id),'--log').match(/Verified public observation (\{[^\r\n]+\})/);
    if (match) samples.push({...JSON.parse(match[1]),run:r.id});
  }
  return {threeScheduled:renewalEvidence(cycles,samples),sampledUtcRollover:observedRollover(samples,midnight),
    acceptedRuns:cycles.map(c=>c.run),publicRuns:samples.map(s=>s.run)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const now = Date.now();
  // Share the existing health schedule. No extra requests to the website.
  if (now % day >= hour && now % day < 1.5*hour) {
    try {
      const result = observe(now);
      console.log(JSON.stringify(result));
      if (!result.threeScheduled || !result.sampledUtcRollover) console.log('::warning::Renewal or rollover evidence incomplete');
    } catch {
      console.log('::warning::Unable to verify historical receipts');
    }
  }
}
