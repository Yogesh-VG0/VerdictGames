import { readWorkerRequests } from './lib/worker-request-usage.mjs';
import { readEgress } from './lib/project-egress.mjs';
import { pathToFileURL } from 'node:url';

// Each record contains only aggregate usage. The rolling forecast charges new
// usage before crediting each fully expired daily bucket.
export const limits = {
  fluid_cpu_duration: 4, fast_origin_transfer: 10, edge_requests: 1_000_000,
  function_invocations: 1_000_000, fluid_duration: 360, fast_data_transfer: 100,
  // https://vercel.com/docs/runtime-cache#pricing ? team-wide 8 KB units, independent of ISR.
  isr_writes: 200_000, runtime_cache_reads: 1_000_000, runtime_cache_writes: 200_000,
  supabase_egress_gb: 5, worker_requests_daily: 100_000, workers: 100,
};
const day = 86400000;
const valid = value => Number.isFinite(value) && value >= 0;

export function assess(receipts, now = Date.now()) {
  const alerts = [];
  for (const [metric, cap] of Object.entries(limits)) {
    const r = receipts?.[metric];
    const at = Date.parse(r?.at);
    if (!Number.isFinite(at) || at > now || now - at > day ||
        !valid(r.used) || !valid(r.limit) || !r.limit || cap !== r.limit) {
      alerts.push(metric + ' missing, stale or invalid receipt');
      continue;
    }
    let peak = r.used;
    if (metric !== 'workers') {
      const cycle = metric === 'supabase_egress_gb' || metric === 'worker_requests_daily';
      const days = cycle ? (Date.parse(r.until) - at) / day : 30;
      if (!valid(r.perDay) || !(days > 0 && days <= (metric === 'worker_requests_daily' ? 1 : 31)) ||
          (cycle && Date.parse(r.until) <= now)) {
        alerts.push(metric + ' forecast unavailable');
        continue;
      }
      const expiry = cycle ? [] : r.expiry ?? [];
      if (!Array.isArray(expiry) || expiry.length > 30 || !expiry.every(valid) ||
          expiry.reduce((sum, x) => sum + x, 0) > r.used + 1e-8) {
        alerts.push(metric + ' invalid expiry credits');
        continue;
      }
      let balance = r.used;
      for (let i = 0; i < days; i++) {
        balance += r.perDay * Math.min(1, days - i);
        peak = Math.max(peak, balance);
        balance -= expiry[i] ?? 0;
      }
    }
    if (peak >= 0.8 * r.limit) alerts.push(metric + ' projected peak ' + Math.ceil(100 * peak / r.limit) + '%');
  }
  return alerts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let receipts;
  try { receipts = JSON.parse(process.env.USAGE_RECEIPTS ?? '{}'); } catch { receipts = {}; }
  if (!receipts || Array.isArray(receipts) || typeof receipts !== 'object') receipts = {};
  const token = process.env.SUPABASE_USAGE_READ_TOKEN;
  if (token) {
    delete receipts.supabase_egress_gb;
    try {
      receipts.supabase_egress_gb = await readEgress({
        org: process.env.USAGE_ORG, project: process.env.USAGE_PROJECT, token,
      });
    } catch {
      // Never log provider response bodies, complete URLs or credentials.
      console.error('::warning::Supabase usage read failed. Check scope and meter schema.');
    }
  }
  if (process.env.WORKER_ANALYTICS_READ_TOKEN) {
    delete receipts.worker_requests_daily;
    try {
      receipts.worker_requests_daily = await readWorkerRequests({
        account: process.env.USAGE_WORKER_ACCOUNT, token: process.env.WORKER_ANALYTICS_READ_TOKEN,
      });
    } catch {
      console.error('::warning::Worker request meter unavailable. Check Analytics Read and account scope.');
    }
  }
  const alerts = assess(receipts);
  for (const alert of alerts) console.error('::error::' + alert);
  if (alerts.length) process.exitCode = 1;
}
