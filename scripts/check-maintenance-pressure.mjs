import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { connectDb, closeDb } from './lib/db-connect.mjs';

const lowerPriority = new Set([
  'seed-curated-lists', 'refresh-steam-reviews', 'backfill-mobile-android', 'backfill-mobile-ios',
  'discover-steam-popular', 'discover-deep', 'backfill-games', 'refresh-sitemap',
]);
const adaptiveJobs = new Set(['refresh-player-counts', 'refresh-trending']);
const hour = 60 * 60 * 1000;

export function reviewedHostIsReady(value, now = Date.now()) {
  if (!value || value.length > 4096) return false;
  let receipt;
  try { receipt = JSON.parse(value); } catch { return false; }
  if (receipt?.version !== 1 || receipt.project !== 'vjzsvnaswronkctazarn' || receipt.approved !== true) return false;
  const reviewed = Date.parse(receipt.reviewedAt);
  const expiry = Date.parse(receipt.expiresAt);
  if (!(reviewed <= now && now < expiry && expiry - reviewed <= 6 * hour)) return false;
  if (Date.parse(receipt.ordinary?.observedAt) === Date.parse(receipt.essential?.observedAt)) return false;
  for (const sample of [receipt.ordinary, receipt.essential]) {
    const observed = Date.parse(sample?.observedAt);
    if (!(observed <= reviewed && reviewed - observed <= 24 * hour)) return false;
    if (!Number.isFinite(sample.diskIoMinPercent) || sample.diskIoMinPercent <= 0 || sample.diskIoMinPercent > 100
        || !['normal', 'moderate'].includes(sample.memoryPressure)
        || sample.statementTimeouts !== 0 || sample.lockTimeouts !== 0
        || ![sample.swapInPerSecond, sample.swapOutPerSecond, sample.majorFaultsPerSecond]
          .every(rate => Number.isFinite(rate) && rate >= 0)) return false;
  }
  return true;
}

export async function assessMaintenance(job, { adaptiveRequested, receipt, probe, now }) {
  const deferable = lowerPriority.has(job);
  const adaptive = adaptiveRequested && adaptiveJobs.has(job);
  if (!deferable && !adaptive) return { runJob: true, adaptive: false };
  if (!reviewedHostIsReady(receipt, now)) return { runJob: !deferable, adaptive: false };
  try {
    const healthy = await probe();
    return { runJob: !deferable || healthy, adaptive: adaptive && healthy };
  } catch {
    return { runJob: !deferable, adaptive: false };
  }
}

async function probeDatabase() {
  const sql = connectDb('maintenance-pressure');
  try {
    return await sql.begin('read only', async tx => {
      await tx`SET LOCAL statement_timeout = '1200ms'`;
      await tx`SET LOCAL lock_timeout = '250ms'`;
      const [health] = await tx`
        SELECT EXISTS (
          SELECT 1 FROM public.scheduler_runs WHERE started_at > now() - interval '2 hours'
          AND status = 'error' AND error_message ~* 'statement timeout|lock timeout|out of memory|too many clients|maxclients|connection.*timeout'
        ) AS recent_pressure,
        (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
          AND pid <> pg_backend_pid() AND state = 'active') AS active,
        current_setting('max_connections')::int AS capacity
      `;
      return Boolean(health) && !health.recent_pressure && Number(health.active) < Number(health.capacity) / 2;
    });
  } finally {
    await closeDb(sql, 'maintenance-pressure');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const job = process.argv[2];
  const adaptiveRequested = process.env.CATALOGUE_ADAPTIVE_STEAM_ENABLED === 'true';
  const verdict = await assessMaintenance(job, {
    adaptiveRequested,
    receipt: process.env.CATALOGUE_HOST_PRESSURE_RECEIPT,
    probe: probeDatabase,
    now: Date.now(),
  });
  if (!verdict.runJob) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\nDeferred ${job}: host readiness or database probe unavailable. Next ordinary slot only.\n`);
  } else if (adaptiveRequested && adaptiveJobs.has(job) && !verdict.adaptive) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\nAdaptive refresh deferred. The existing Steam refresh remains selected.\n');
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `run_job=${verdict.runJob}\nadaptive=${verdict.adaptive}\n`);
}
