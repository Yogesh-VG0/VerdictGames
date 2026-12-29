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
