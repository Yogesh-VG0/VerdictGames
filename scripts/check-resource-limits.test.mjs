import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, limits } from './check-resource-limits.mjs';

const now = Date.parse('2026-12-29T12:00:00Z');
const sample = Object.fromEntries(Object.entries(limits).map(([name, limit]) => [
  name, { at: new Date(now).toISOString(), used: 0, perDay: 0, limit, until: '2026-12-30T00:00:00Z' },
]));
const check = changes => assess({ ...sample, ...changes }, now);
test('fresh complete receipts and stale gaps', () => {
  assert.deepEqual(check({}), []);
  assert.equal(assess({}, now).length, Object.keys(limits).length);
  assert.match(check({ workers: { ...sample.workers, at: '2026-12-26' } })[0], /stale/);
  assert.match(check({ workers: { ...sample.workers, used: 100 } })[0], /100%/);
});
test('peak before expiry, bounded rolloff and forged credits', () => {
  const cpu = { ...sample.fluid_cpu_duration, used: 3, perDay: 0.2, expiry: [3] };
  const alerts = overrides => check({ fluid_cpu_duration: { ...cpu, ...overrides } });
  assert.match(alerts({ perDay: 0.2, expiry: Array(30).fill(0.1) })[0], /peak/);
  assert.deepEqual(alerts({ perDay: 0.1, expiry: Array(30).fill(0.1) }), []);
  assert.match(alerts({ expiry: [4] })[0], /invalid/);
  assert.match(alerts({ perDay: 0.1, expiry: [] })[0], /peak/);
});
test('cycle uses only time remaining and suppresses credits', () => {
  const supa = { ...sample.supabase_egress_gb, used: 3.9, perDay: 0.2 };
  assert.match(check({ supabase_egress_gb: supa })[0], /80%/);
  assert.deepEqual(check({ supabase_egress_gb: { ...supa, perDay: 0.1 } }), []);
  assert.match(check({ supabase_egress_gb: { ...supa, until: 'invalid' } })[0], /unavailable/);
});

test('project egress uses provider units, one project and a bounded cycle across New Year', async () => {
  const { readEgress } = await import('./lib/project-egress.mjs');
  const opts = { org: 'a'.repeat(20), project: 'b'.repeat(20), token: 'fixture',
    now: Date.parse('2027-01-02T07:23Z') };
  const calls = [];
  const send = async (input, init) => {
    const u = new URL(input);
    assert.equal(u.origin, 'https://api.supabase.com');
    assert.equal(init.redirect, 'error');
    calls.push(u);
    if (calls.length === 1) {
      assert.deepEqual(init.headers, {});
      return Response.json({ data: [{ id: 'egress', type: 'usage_meter', attributes: {
        display_unit: 'GB', display_divisor: 1e9, cycle_aggregation: 'sum',
      } }] });
    }
    assert.equal(init.headers.authorization, 'Bearer fixture');
    assert.equal(u.searchParams.get('project_refs'), opts.project);
    assert.equal(u.pathname, '/v2/organizations/' + opts.org + '/usage/meters/egress');
    return Response.json({ data: { id: 'egress', type: 'organization_usage_meter', attributes: {
      start_at: u.searchParams.get('start_at'), end_at: u.searchParams.get('end_at'),
      aggregation: 'sum', summary: { quantity: calls.length === 2 ? 4.2e9 : 250e6 },
    } } });
  };
  const sample = await readEgress({ ...opts, send });
  assert.equal(calls[1].searchParams.get('start_at'), '2026-12-11T00:00:00.000Z');
  assert.equal(calls[2].searchParams.get('start_at'), '2027-01-01T05:00:00.000Z');
  assert.deepEqual(sample, { used: 4.2, limit: 5, trailingDay: 0.25, perDay: 0.25,
    at: '2027-01-02T05:00:00.000Z', until: '2027-01-11T00:00:00.000Z' });
  await assert.rejects(readEgress({ ...opts, send, project: '../other' }));
  await assert.rejects(readEgress({ ...opts, send: async () => new Response('', { status: 403 }) }));
  await assert.rejects(readEgress({ ...opts, send: async () => Response.json({ data: [] }) }));
});

test('account request estimate covers UTC rollovers, traffic spikes and partial GraphQL errors', async () => {
  const { readWorkerRequests } = await import('./lib/worker-request-usage.mjs');
  const opts = { account: 'a'.repeat(32), token: 'test', now: Date.parse('2027-01-01T06:05Z') };
  const result = (today, previous, errors = null) => async (url, init) => {
    assert.equal(url, 'https://api.cloudflare.com/client/v4/graphql');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer test');
    const { query } = JSON.parse(init.body);
    assert.match(query, /2026-12-31T00:00:00/);
    assert.match(query, /2027-01-01T06:00:00/);
    assert.doesNotMatch(query, /scriptName/);
    const rows = requests => [{ sum: { requests } }];
    return Response.json({ errors, data: { viewer: { accounts: [{
      today: rows(today), previous: rows(previous),
    }] } } });
  };
  const get = send => readWorkerRequests({ ...opts, send });
  const meter = await get(result(20000, 1000));
  assert.equal(meter.perDay, 80000);
  assert.equal(meter.until, '2027-01-02T00:00:00.000Z');
  assert.ok(assess({ worker_requests_daily: meter }, opts.now)
    .includes('worker_requests_daily projected peak 80%'));
  assert.equal((await get(result(1, 99000))).perDay, 99000);
  await assert.rejects(get(result(0, 0, [{ message: 'partial' }])));
  await assert.rejects(get(result(null, 0)));
  await assert.rejects(readWorkerRequests({ ...opts, account: 'invalid', send: result(0, 0) }));
});

test('runtime cache billed units are independent of ISR and cannot use a larger allowance', () => {
  const receipts = {
    runtime_cache_reads: { ...sample.runtime_cache_reads, used: 800000 },
    runtime_cache_writes: { ...sample.runtime_cache_writes, used: 160000 },
  };
  assert.deepEqual(check(receipts), [
    'runtime_cache_reads projected peak 80%', 'runtime_cache_writes projected peak 80%',
  ]);
  assert.match(check({ runtime_cache_writes: { ...receipts.runtime_cache_writes, limit: 1e6 } })[0], /invalid/);
  assert.match(check({ runtime_cache_reads: undefined })[0], /missing/);
});

test('scheduled notifications suppress only repeated gaps and repeat weekly, never a projected breach', async () => {
  const { notify, marker } = await import('./lib/resource-alerts.mjs');
  const gap = ['fluid_cpu_duration missing receipt'];
  const same = marker(gap);
  assert.equal(notify(gap, null, now), true);
  assert.equal(notify(gap, same, now), false);
  assert.equal(notify(gap, same, Date.parse('2027-01-04T00:01Z')), true);
  assert.equal(notify([...gap, 'workers missing receipt'], same, now), true);
  const breach = [...gap, 'isr_writes projected peak 80%'];
  assert.equal(notify(breach, marker(breach), now), true);
  assert.equal(notify([], same, now), false);
});

test('meter history only trusts the preceding scheduled main run and never follows provider URLs', async () => {
  const { lastMarker, marker } = await import('./lib/resource-alerts.mjs');
  const previous = marker(['worker_requests_daily missing receipt']);
  const opts = { token: 'fixture', run: '99', now };
  const run = { id: 98, created_at: new Date(now - 86400000).toISOString(), conclusion: 'failure' };
  const send = async (url, init) => {
    assert.ok(url.startsWith('https://api.github.com/repos/Yogesh-VG0/VerdictGames/'));
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer fixture');
    if (url.includes('/resource-limits.yml/runs?')) {
      assert.match(url, /event=schedule&branch=main/);
      return Response.json({ workflow_runs: [run] });
    }
    if (url.endsWith('/runs/98/jobs')) return Response.json({ jobs: [{ name: 'forecast',
      check_run_url: 'https://invalid.test/check-runs/61' }] });
    assert.ok(url.endsWith('/check-runs/61/annotations'));
    return Response.json([{ message: previous }]);
  };
  assert.equal(await lastMarker({ ...opts, send }), previous);
  run.created_at = new Date(now - 2 * 86400000).toISOString();
  assert.equal(await lastMarker({ ...opts, send }), null);
  assert.equal(await lastMarker({ ...opts, send: async () => new Response('', { status: 403 }) }), null);
  assert.equal(await lastMarker({ ...opts, send: async () => { throw Error('offline'); } }), null);
});

test('protects the ISR reserve and December egress budget independently of the cycle average', () => {
  const egress = { ...sample.supabase_egress_gb, perDay: 0.25, trailingDay: 0.045 };
  assert.deepEqual(check({ supabase_egress_gb: egress }), []);
  assert.match(check({ supabase_egress_gb: { ...egress, trailingDay: 0.046 } })[0], /45 MB/);
  assert.match(check({ isr_writes: { ...sample.isr_writes, used: 190001 } })[0], /reserve/);
  assert.doesNotMatch(check({ isr_writes: { ...sample.isr_writes, used: 190000 } })[0], /reserve/);
  const later = { ...egress, at: '2027-01-11T00:00Z', until: '2027-01-12T00:00Z', trailingDay: 0.06 };
  assert.equal(assess({ supabase_egress_gb: later }, Date.parse(later.at)).some(a => a.includes('45 MB')), false);
});

import { billingReceipts } from './lib/vercel-usage.mjs';
test('team billing triggers a ten-day CPU warning on closed hours and fails closed on wrong periods', () => {
  const units={fluid_cpu_duration:'hours',fast_origin_transfer:'GB',edge_requests:'requests',
    fluid_duration:'GB Hrs',function_invocations:'invocations',fast_data_transfer:'GB'};
  const billing=days=>({period:{from:new Date(now-days*86400000).toISOString(),to:new Date(now-1000).toISOString()},
    allowances:Object.entries(units).map(([metric,unit])=>({metric,unit,period:'rolling_30_days',limit:limits[metric],
      used:metric==='fluid_cpu_duration' ? (days===30 ? 3 : 0.11) : 0}))});
  const receipts=billingReceipts(billing(30),billing(1),now);
  assert.ok(check(receipts).includes('fluid_cpu_duration projected to reach cap within 10 days'));
  assert.throws(()=>billingReceipts(billing(29),billing(1),now));
  assert.throws(()=>billingReceipts(billing(30),{...billing(1),allowances:[]},now));
});
