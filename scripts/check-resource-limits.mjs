import { readTeamUsage, vercelMeters } from './lib/vercel-usage.mjs';
import { appendFileSync, writeFileSync } from 'node:fs';
import { isGap, lastMarker, marker, notify } from './lib/resource-alerts.mjs';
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
    if (r == null || (Number.isFinite(at) && now - at > day)) {
      alerts.push(metric + (r == null ? ' missing receipt' : ' stale receipt'));
      continue;
    }
    if (!Number.isFinite(at) || at > now ||
        !valid(r.used) || !valid(r.limit) || !r.limit || cap !== r.limit) {
      alerts.push(metric + ' invalid receipt');
      continue;
    }
    let peak = r.used, tenDayPeak = r.used;
    if (metric !== 'workers') {
      const cycle = metric === 'supabase_egress_gb' || metric === 'worker_requests_daily';
      const days = cycle ? (Date.parse(r.until) - at) / day : 30;
      if (!valid(r.perDay) || !(days > 0 && days <= (metric === 'worker_requests_daily' ? 1 : 31)) ||
          (cycle && Date.parse(r.until) <= now)) {
        alerts.push(metric + ' forecast unavailable');
        continue;
      }
      // The December owner cap protects the remainder of the current cycle.
      // The trailing 24 hours and the cycle average have different meanings.
      if (metric === 'supabase_egress_gb' && now < Date.parse('2027-01-11T00:00:00Z') &&
          now >= Date.parse('2026-12-29T00:00:00Z') && valid(r.trailingDay) && r.trailingDay > 0.045) {
        alerts.push(metric + ' trailing 24 hours exceed the temporary 45 MB budget');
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
        if (i < 10) tenDayPeak = Math.max(tenDayPeak, balance);
        balance -= expiry[i] ?? 0;
      }
    }
    if (metric === 'isr_writes' && peak > r.limit - 10000) {
      alerts.push(metric + ' projected to consume the 10000 write reserve');
    }
    if (peak >= 0.8 * r.limit) alerts.push(metric + ' projected peak ' + Math.ceil(100 * peak / r.limit) + '%');
    if (metric === 'fluid_cpu_duration' && tenDayPeak >= r.limit)
      alerts.push(metric + ' projected to reach cap within 10 days');
  }
  return alerts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let receipts;
  try { receipts = JSON.parse(process.env.USAGE_RECEIPTS ?? '{}'); } catch { receipts = {}; }
  if (!receipts || Array.isArray(receipts) || typeof receipts !== 'object') receipts = {};
  if (process.env.VERCEL_USAGE_TOKEN) {
    for (const metric of vercelMeters) delete receipts[metric];
    try {
      Object.assign(receipts,await readTeamUsage(process.env.VERCEL_USAGE_TOKEN));
    } catch {
      console.error('::warning::Team billing unavailable. Check token scope and allowance schema.');
    }
  }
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
  const messages = assess(receipts);
  const alerts = messages.filter(a=>!isGap(a));
  const missing=messages.filter(isGap).map(a=>a.split(' ')[0]+' not measured');
  if(process.env.GITHUB_STEP_SUMMARY) {
    if(missing.length) appendFileSync(process.env.GITHUB_STEP_SUMMARY,missing.join('\n\n')+'\n');
    const cpu=receipts.fluid_cpu_duration;
    if(cpu && !messages.some(a=>a.startsWith('fluid_cpu_duration ') && /missing|stale|invalid/.test(a)))
      writeFileSync('daily-usage.json',JSON.stringify({at:cpu.at,used:cpu.used,perHour:cpu.perDay*150,
        high:cpu.perDay*150>8.4 || alerts.some(a=>a.startsWith('fluid_cpu_duration '))}));
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = vercelMeters.filter(k => receipts[k]).map(k => {
      const r = receipts[k];
      if (![r.used,r.perDay,r.limit].every(valid)) return '';
      return '| '+k+' | '+r.used.toFixed(4)+' | '+r.limit+' | '+r.perDay.toFixed(5)+' |';
    });
    if (rows.length) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      ['## Team usage','Forecast without unconfirmed expiry credits.','','| Meter | Used | Limit | Daily rate |','|---|---:|---:|---:|',...rows,'',''].join('\n'));
  }
  const scheduled = process.env.GITHUB_EVENT_NAME === 'schedule';
  const gapsOnly = alerts.length && alerts.every(isGap);
  const previous = scheduled && gapsOnly
    ? await lastMarker({ token: process.env.USAGE_HISTORY_TOKEN, run: process.env.GITHUB_RUN_ID })
    : null;
  const alertNow = notify(alerts, previous);
  if (scheduled && gapsOnly) console.warn('::warning::' + marker(alerts));
  if (alerts.length) console.error((alertNow ? '::error::' : '::warning::') + alerts.join(' | '));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const title = !alerts.length ? 'Within forecast limits' :
      alertNow ? 'Resource limits need attention' : 'Monitoring incomplete. The same meters are still unavailable.';
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['## ' + title, ...alerts.map(a => '- ' + a), ''].join('\n'));
  }
  if (alertNow) process.exitCode = 1;
}
