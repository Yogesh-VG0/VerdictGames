import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, limits } from './check-resource-limits.mjs';

const now = Date.parse('2026-12-29T12:00:00Z');
const sample = Object.fromEntries(Object.entries(limits).map(([name, limit]) => [
  name, { at: new Date(now).toISOString(), used: 0, perDay: 0, limit: limit ?? 100, until: '2026-12-30T00:00:00Z' },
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
  assert.deepEqual(sample, { used: 4.2, limit: 5, perDay: 0.25,
    at: '2027-01-02T05:00:00.000Z', until: '2027-01-11T00:00:00.000Z' });
  await assert.rejects(readEgress({ ...opts, send, project: '../other' }));
  await assert.rejects(readEgress({ ...opts, send: async () => new Response('', { status: 403 }) }));
  await assert.rejects(readEgress({ ...opts, send: async () => Response.json({ data: [] }) }));
});
