import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { readEgress } from './lib/project-egress.mjs';
import { reviewPaging, checkLivePaging, pagingWithinBudget } from './lib/supabase-host-metrics.mjs';

const lowerPriority = new Set([
  'seed-curated-lists', 'refresh-steam-reviews', 'backfill-mobile-android', 'backfill-mobile-ios',
  'discover-steam-popular', 'discover-deep', 'backfill-games', 'refresh-sitemap',
]);
const adaptiveJobs = new Set(['refresh-player-counts', 'refresh-trending']);
const hour = 60 * 60 * 1000;

function windowDiskIoIsReady(evidence, start, end) {
  if (evidence?.source !== 'studio-disk-io-balance' || Date.parse(evidence.firstAt) !== start) return false;
  const { stepSeconds, points } = evidence;
  if (!Number.isSafeInteger(stepSeconds) || stepSeconds < 1 || !Array.isArray(points) || points.length < 3) return false;
  return start + (points.length - 1) * stepSeconds * 1000 === end
    && points.every((point, index) => Array.isArray(point) && point.length === 2
      && point[0] === index * stepSeconds && Number.isFinite(point[1]) && point[1] >= 25 && point[1] <= 100);
}

export function reviewedHostIsReady(value, now = Date.now()) {
  if (!value || value.length > 4096) return false;
  let receipt;
  try { receipt = JSON.parse(value); } catch { return false; }
  if (receipt?.version !== 3 || receipt.project !== 'vjzsvnaswronkctazarn' || receipt.approved !== true) return false;
  const reviewed = Date.parse(receipt.reviewedAt);
  const expiry = Date.parse(receipt.expiresAt);
  if (!(reviewed <= now && now < expiry && expiry - reviewed <= 24 * hour)) return false;
  const windows = [receipt.ordinary, receipt.essential];
  for (const sample of windows) {
    const start = Date.parse(sample?.startedAt);
    const end = Date.parse(sample?.observedAt);
    if (!(end <= reviewed && reviewed - start <= 24 * hour && end - start >= hour / 2)) return false;
    if (!windowDiskIoIsReady(sample.diskIo, start, end)
        || !['normal', 'moderate'].includes(sample.memoryPressure)
        || sample.statementTimeouts !== 0 || sample.lockTimeouts !== 0
        || !pagingWithinBudget(sample)) return false;
  }
  if (Date.parse(windows[0].startedAt) < Date.parse(windows[1].observedAt)
      && Date.parse(windows[1].startedAt) < Date.parse(windows[0].observedAt)) return false;
  return true;
}

export async function assessMaintenance(job, { adaptiveRequested, receipt, livePaging, probe, now }) {
  const deferable = lowerPriority.has(job);
  const adaptive = adaptiveRequested && adaptiveJobs.has(job);
  if (!deferable && !adaptive) return { runJob: true, adaptive: false };
  if (!reviewedHostIsReady(receipt, now)) return { runJob: !deferable, adaptive: false };
  try {
    const healthy = await livePaging() && await probe();
    return { runJob: !deferable || healthy, adaptive: adaptive && healthy };
  } catch {
    return { runJob: !deferable, adaptive: false };
  }
}

// Exclusive to the bounded review companion. Never issue a host receipt to another job.
function transferReady(meter,now) {
  const age=now-Date.parse(meter.at);
  return age>=0 && age<=3*3600000 && meter.trailingDay>=0 && meter.trailingDay<0.044 &&
    meter.used>=0 && meter.used<4.999;
}
export async function reviewReadiness({paging,probe,usage,now=Date.now()}) {
  try {
    return transferReady(await usage(),now) && (await paging())===true && (await probe())===true;
  } catch { return false; }
}

// Measure the host before opening any review SQL connection. The metrics
// endpoint is independent of the pool. A failed interval must incur no
// optional database work. The collector rechecks allowance under its lock.
export async function automaticReviewReady(observe, {
  paging=reviewPaging, probe=probeDatabase, env=process.env, usage=readEgress,
}={}) {
  let stage='paging';
  try {
    if(await paging(env.SUPABASE_METRICS_API_KEY,{observe})!==true)return false;
    if(env.SUPABASE_USAGE_READ_TOKEN){
      stage='project transfer';
      const measured=transferReady(await usage({org:env.USAGE_ORG,
        project:env.USAGE_PROJECT,token:env.SUPABASE_USAGE_READ_TOKEN}),Date.now());
      if(!measured){console.warn('Steam review project transfer unavailable or over budget');return false;}
    }
    stage='database probe and allowance';
    const {fits}=await import('./lib/review-allowance.mjs');
    if(await probe(async tx=>{
      if(await fits(tx))return true;
      console.warn('Steam review daily allowance exhausted');
      return false;
    })!==true) {console.warn('Steam review probe rejected host pressure, recent timeouts or allowance');return false;}
    return true;
  } catch(error) {
    const reason=['57014','25P04','55P03','CONNECT_TIMEOUT'].includes(error?.code)?error.code:'unavailable';
    console.warn('Steam review '+stage+' failed: '+reason);
    return false;
  }
}

export async function probeDatabase(checkAllowance) {
  const sql = connectDb('maintenance-pressure');
  try {
    return await sql.begin('read only', async tx => {
      await tx`SET LOCAL statement_timeout = '1200ms'`;
      await tx`SET LOCAL lock_timeout = '250ms'`;
      await tx`SET LOCAL transaction_timeout = '4500ms'`;
      const [health] = await tx`
        SELECT EXISTS (
          SELECT 1 FROM public.scheduler_runs WHERE started_at > now() - interval '2 hours'
          AND status = 'error' AND error_message ~* 'statement timeout|lock timeout|out of memory|too many clients|maxclients|connection.*timeout'
        ) AS recent_pressure,
        (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
          AND pid <> pg_backend_pid() AND state = 'active') AS active,
        current_setting('max_connections')::int AS capacity
      `;
      if(!health || health.recent_pressure!==false ||
         !(Number(health.active)<Number(health.capacity)/2)) return false;
      return checkAllowance ? await checkAllowance(tx)===true : true;
    });
  } finally {
    await closeDb(sql, 'maintenance-pressure');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const job = process.argv[2];
  const adaptiveRequested = process.env.CATALOGUE_ADAPTIVE_STEAM_ENABLED === 'true';
  const reviewRequested = job === 'refresh-player-counts' && process.env.REVIEW_PRESSURE_REQUESTED === 'true';
  const batchWritesRequested = process.env.CATALOGUE_STEAM_BATCH_WRITES_ENABLED === 'true';
  const boundedCuration = job === 'seed-curated-lists' && /^[a-z0-9-]{1,80}$/.test(process.env.CURATED_LIST ?? '');
  const boundedReviews = job === 'refresh-steam-reviews' && process.env.BOUNDED_REVIEW_PROBE === 'true';
  const verdict = boundedCuration || boundedReviews
    ? { runJob: await probeDatabase().catch(() => false), adaptive: false }
    : await assessMaintenance(job, {
    adaptiveRequested: adaptiveRequested || batchWritesRequested || reviewRequested,
    receipt: process.env.CATALOGUE_HOST_PRESSURE_RECEIPT,
    livePaging: () => checkLivePaging(process.env.SUPABASE_METRICS_API_KEY),
    probe: probeDatabase,
    now: Date.now(),
  });
  const rates=[];
  const reviewReady=reviewRequested && await automaticReviewReady(r=>rates.push(
    [r.swapInPerSecond,r.swapOutPerSecond,r.majorFaultsPerSecond]));
  if(reviewRequested && process.env.GITHUB_OUTPUT){
    const evidence=JSON.stringify({ready:reviewReady,rates:reviewReady?rates.slice(-2):rates,checkedAt:Date.now(),run:process.env.GITHUB_RUN_ID});
    appendFileSync(process.env.GITHUB_OUTPUT,'review_evidence='+evidence+'\n');
    // Both steps run in the same trusted job. This keeps the workflow compatible
    // with the current writer pin throughout the deployment and rollback.
    if(process.env.GITHUB_ACTIONS==='true' && process.env.GITHUB_ENV)
      appendFileSync(process.env.GITHUB_ENV,'STEAM_REVIEW_BATCH_EVIDENCE='+evidence+'\n');
  }
  if (reviewRequested && !reviewReady)
    console.warn('::warning::Hourly Steam review rotation deferred. Check project egress, live paging, recent timeouts and database probe.');
  if (!verdict.runJob) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\nDeferred ${job}: host readiness or database probe unavailable. Next ordinary slot only.\n`);
  } else if (adaptiveRequested && adaptiveJobs.has(job) && !verdict.adaptive) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\nAdaptive refresh deferred. The existing Steam refresh remains selected.\n');
  }
  if (batchWritesRequested && adaptiveJobs.has(job) && !verdict.adaptive) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\nBatched Steam writes deferred by the existing host gate.\n');
  }
  appendFileSync(process.env.GITHUB_OUTPUT,
    `review_ready=${reviewReady}\nrun_job=${verdict.runJob}\nadaptive=${adaptiveRequested && verdict.adaptive}\nbatch_writes=${batchWritesRequested && verdict.adaptive}\n`);
}
