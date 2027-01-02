import {execFileSync} from 'node:child_process';
import {appendFileSync,readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readCheckpoint,recoverPrior,writeCheckpoint} from './lib/monitor-checkpoint.mjs';
import {actions,transitions,forecast} from './lib/autonomy.mjs';
import {reconcileReport,renderWeek,weekSamples} from './lib/observation-week.mjs';
import {readMonitor,firstWeek} from './lib/monitor-data.mjs';
import {connectDb,closeDb} from './lib/db-connect.mjs';

const repo='Yogesh-VG0/VerdictGames';
const owner='Yogesh-VG0';
const title='Verdict Games maintenance alert';
const env=process.env;
const at=new Date(), day=at.toISOString().slice(0,10);
const summary=s=>appendFileSync(env.GITHUB_STEP_SUMMARY,s+'\n');
async function api(path,body,method='POST'){
  const res=await fetch('https://api.github.com/repos/'+repo+'/'+path,{
    headers:{Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json'},
    ...(body && {method,body:JSON.stringify(body)}),signal:AbortSignal.timeout(12000),redirect:'error'});
  if(!res.ok) throw Error('GitHub status '+res.status);
  return res.json();
}

// Read only artifacts from trusted main workflow runs. No checkout of a PR or execution of artifact code.
async function previous(workflow,name){
  const suffix=workflow==='resource-limits'?'&event=schedule':'';
  const {workflow_runs:runs}=await api('actions/workflows/'+workflow+'.yml/runs?branch=main&status=completed&per_page=8'+suffix);
  for(const run of runs.slice(0,4)){
    if(run.head_repository?.full_name!==repo || run.path!=='.github/workflows/'+workflow+'.yml') continue;
    const artifacts=await api('actions/runs/'+run.id+'/artifacts?name='+name);
    if(!artifacts.artifacts.some(a=>a.name===name&&!a.expired&&a.size_in_bytes<200000))continue;
    const dir=mkdtempSync(join(tmpdir(),'verdict-'));
    try {
      execFileSync('gh',['run','download',String(run.id),'--repo',repo,'-n',name,'-D',dir],
        {stdio:'ignore',timeout:20000,env:{PATH:env.PATH,HOME:env.HOME,GH_TOKEN:env.GH_TOKEN}});
      return JSON.parse(readFileSync(join(dir,name+'.json'),'utf8'));
    } catch {
      summary('Unreadable '+name+' artifact. Trying the previous trusted run.');
    }
  }
  return null;
}

async function readReport(id){
  const run=await api('actions/runs/'+id);
  if(String(run.id)!==id || run.head_repository?.full_name!==repo || run.head_branch!=='main' ||
    run.path!=='.github/workflows/public-page-health.yml' || run.run_attempt!==1 ||
    !['schedule','workflow_dispatch'].includes(run.event) || run.status!=='completed') return null;
  const {artifacts}=await api('actions/runs/'+id+'/artifacts?name=january-9');
  if(artifacts.length!==1 || artifacts[0].name!=='january-9' || artifacts[0].expired ||
    !(artifacts[0].size_in_bytes>0 && artifacts[0].size_in_bytes<100000)) return null;
  const dir=mkdtempSync(join(tmpdir(),'observation-'));
  execFileSync('gh',['run','download',id,'--repo',repo,'-n','january-9','-D',dir],
    {stdio:'ignore',timeout:20000,env:{PATH:env.PATH,HOME:env.HOME,GH_TOKEN:env.GH_TOKEN}});
  return readFileSync(join(dir,'january-9.md'));
}

async function issue(state){
  const list=await api('issues?state=all&creator=github-actions%5Bbot%5D&sort=updated&per_page=100');
  const found=list.find(i=>i.title===title&&i.user?.login==='github-actions[bot]'&&!i.pull_request);
  const test=!found && !state.active.length && day==='2026-12-31';
  if(!found&&!test&&!state.active.length) return;
  let body=test?'This is the requested delivery test. Nothing needs fixing. The next healthy check closes this issue.':
    state.active.map(k=>'- '+(k==='report' ?
      'The January 3-9 report has not been delivered. Check monitor database reads and artifact uploads in Public page health. Automatic retries continue.' :
      actions[k])).join('\n');
  if(!body) body='The repeated conditions have cleared. No action is needed.';
  const desired=test||state.active.length?'open':'closed';
  if(found?.state===desired && (desired==='closed'||found.body===body) && found.assignees.some(a=>a.login===owner)) return;
  const result=await api(found?'issues/'+found.number:'issues',{title,body,assignees:[owner],...(found&&{state:desired})},found?'PATCH':'POST');
  if(!result.assignees.some(a=>a.login===owner)) throw Error('Owner assignment missing');
  summary('Owner assignment verified on [issue #'+result.number+']('+result.html_url+').');
}

async function main(){
  if(env.GITHUB_REPOSITORY!==repo || env.GITHUB_REF!=='refs/heads/main' || env.GITHUB_RUN_ATTEMPT!=='1') throw Error('Untrusted run');
  const enabled=env.MONITOR_CHECKPOINT_V1==='true';
  let checkpoint,artifact,checkpointFailure=false;
  try { artifact=await previous('public-page-health','freshness'); }
  catch { summary('Prior monitor artifact unavailable.'); }
  const sample={site:env.PUBLIC_RESULT==='success',at:at.toISOString()};
  try {
    const usage=await previous('resource-limits','daily-usage');
    if(usage&&at-Date.parse(usage.at)<36*3600000&&at>=Date.parse(usage.at)) sample.billing=usage;
  } catch { summary('Team usage not measured.'); }
  const first=day.slice(0,7)+'-01';
  if(at-Date.parse(first)>3*3600000){
    const runs=await api('actions/workflows/keep-scheduled-workflows-active.yml/runs?event=schedule&branch=main&created='+first+'..'+day);
    sample.keepalive=runs.workflow_runs.some(r=>r.conclusion==='success');
  }
  let sql;
  try {
    if(!env.SUPABASE_DB_URL && !env.DATABASE_URL) throw Error('Missing monitor database');
    sql=connectDb('freshness');
    if(enabled){
      try { checkpoint=await readCheckpoint(sql,artifact); }
      catch { checkpointFailure=true; }
    }
    Object.assign(sample,await readMonitor(sql));
  } catch { sample.telemetry=false; }
  finally { if(sql) await closeDb(sql); }
  const prior=recoverPrior(checkpoint?.prior,artifact);
  if(!enabled && artifact===undefined)throw Error('Prior monitor API unavailable');
  const missingState=enabled&&!checkpoint&&!artifact;
  const state={...sample,...transitions(prior,sample)};
  // A database failure must not retain a report alert after verified delivery.
  state.active=state.active.filter(k=>k!=='report');
  const daily=Object.entries(prior.daily??{}).filter(([key])=>at-Date.parse(key)<11*86400000);
  state.daily=Object.fromEntries(daily);
  if(sample.sizes) {
    const sizes={...sample.sizes,total:sample.database};
    state.daily[day]={at:sample.at,sizes,feeds:sample.feeds,cpu:sample.billing?.perHour??null,discovery:sample.discovery};
    const start=state.daily[Object.keys(state.daily)[0]];
    if(at-Date.parse(start.at)>=86400000){
      state.growth=forecast(start.sizes,sizes,(at-Date.parse(start.at))/86400000);
      summary('Linear 12-month size projection '+Math.round(state.growth.total.year/1e6)+' MB. Per-table changes are in the freshness artifact.');
      if(state.growth.total.year>400000000)summary('Review the fastest-growing tables and request approval for any additional retention before deleting data.');
    }
  }
  const samples=weekSamples(prior.observation,state.daily);
  const report=missingState?{}:await reconcileReport({
    at,prior,run:env.GITHUB_RUN_ID,readback:readReport,
    build:async()=>{
      if(sample.telemetry===false) throw Error('Telemetry unavailable');
      const db=connectDb('freshness');
      try { return renderWeek(await firstWeek(db),samples); }
      finally { await closeDb(db); }
    },
    stage:text=>{
      writeFileSync('january-9.md',text);
      summary(text);
    },
  });
  Object.assign(state,report);
  if(!report.delivery && !report.pendingReport) state.observation=samples;
  if(report.reportFailures){
    state.bad.push('report');
    if(report.reportFailures>=2) state.active.push('report');
    summary('Weekly report delivery is unconfirmed. Automatic retries continue.');
  }
  if(report.delivery && !prior.delivery) summary('Verified report from run '+report.delivery.run+' by artifact readback.');
  summary('## Unattended checks');
  summary('CPU per hour '+(sample.billing?.perHour?.toFixed(2)??'not measured')+'. ISR writes not measured.');
  summary('Checks needing attention now: '+(state.bad.join(', ')||'none')+'.');
  // A failed checkpoint read cannot authorize a reset or close a prior alert.
  if(missingState)throw Error('No trusted monitor state');
  writeFileSync('freshness.json',JSON.stringify(state));
  if(enabled&&checkpoint){
    const db=connectDb('freshness');
    try { await writeCheckpoint(db,checkpoint,state); }
    catch { checkpointFailure=true; }
    finally { await closeDb(db); }
  }
  if(!enabled||(checkpoint&&!checkpointFailure)||state.active.length)await issue(state);
  if(enabled&&(!checkpoint||checkpointFailure))throw Error('Monitor checkpoint unavailable');
  if(report.reportError) throw Error("Report unavailable");
}
main().catch(()=>{console.error('::error::Automatic monitor could not verify its evidence or issue delivery.');process.exitCode=1;});