import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const hour = 3600000;
const name = 'verdict-hourly-timing-v1';
const repo = 'Yogesh-VG0/VerdictGames';

// First verified observation per UTC hour. A repeated check cannot fill
// a missing hour. No cookies, bodies, project credentials or trace IDs.
export function history(sample, previous) {
  const {at,chunk,edge,age,headersMs:{home,detail,anonymous}} = sample;
  const rows = new Map();
  const end = Math.floor(at/hour);
  for (const row of [[at,chunk,edge,age,home,detail,anonymous],...previous]) {
    assert.ok(Array.isArray(row) && row.length === 7);
    const [stamp,build,cache,seconds,...durations] = row;
    assert.ok(Number.isSafeInteger(stamp) && stamp > 0);
    assert.ok(typeof build === 'string' && /^[a-zA-Z0-9_-]{8,80}\.js$/.test(build));
    assert.ok(['HIT','MISS','PRERENDER','STALE'].includes(cache));
    assert.ok(Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 3600);
    assert.ok(durations.every(ms=>Number.isSafeInteger(ms) && ms>=0 && ms<=60000));
    const slot = Math.floor(stamp/hour);
    if (slot > end || slot < end-720) continue;
    if (!rows.has(slot) || rows.get(slot)[0] > stamp) rows.set(slot,row);
  }
  const windows = [168,720].map(hours=>{
    const values = [...rows].filter(([slot])=>slot>=end-hours && slot<end).map(([,row])=>row);
    const p75 = i => values.map(r=>r[i]).sort((a,b)=>a-b)[Math.ceil(values.length*.75)-1] ?? null;
    return {hours,observed:values.length,missing:hours-values.length,
      homeChunks:new Set(values.map(r=>r[1])).size,homeHits:values.filter(r=>r[2]==='HIT').length,
      p75HeadersMs:{home:p75(4),detail:p75(5),anonymous:p75(6)}};
  });
  return {rows:[...rows.values()],windows};
}

function previousRows() {
  const gh = (...args)=>execFileSync('gh',args,{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']});
  const api = path=>JSON.parse(gh('api','repos/'+repo+'/actions/'+path));
  const {artifacts} = api('artifacts?name='+name+'&per_page=10');
  for (const artifact of artifacts) {
    const id = artifact.workflow_run?.id;
    if (artifact.expired || artifact.name!==name || artifact.workflow_run?.head_branch!=='main' ||
        !Number.isSafeInteger(id) || !(artifact.size_in_bytes>0 && artifact.size_in_bytes<=100000)) continue;
    const run = api('runs/'+id);
    if (run.path!=='.github/workflows/public-page-health.yml' || run.head_repository?.full_name!==repo ||
        run.head_branch!=='main' || run.run_attempt!==1 || run.conclusion!=='success') continue;
    gh('run','download',String(id),'--repo',repo,'-n',name,'-D','timing-prior');
    const data = readFileSync('timing-prior/timing.json','utf8');
    assert.ok(data.length<100000);
    const rows = JSON.parse(data);
    assert.ok(Array.isArray(rows) && rows.length>0 && rows.length<=721);
    return rows;
  }
  console.log('::warning::No retained verified timing history. Starting with observed hours only.');
  return [];
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const sample = JSON.parse(readFileSync('timing-current.json','utf8'));
    assert.ok(Math.abs(Date.now()-sample.at)<300000 && sample.detail && sample.denied);
    const result = history(sample,previousRows());
    writeFileSync('timing.json',JSON.stringify(result.rows),{flag:'wx'});
    console.log('Completed UTC hours with successful synthetic probes '+JSON.stringify(result.windows));
  } catch {
    console.error('::error::Unable to verify public timing history');
    process.exitCode=1;
  }
}
