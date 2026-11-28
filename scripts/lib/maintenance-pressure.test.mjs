import assert from 'node:assert/strict';
import test from 'node:test';
import { assessMaintenance, reviewedHostIsReady } from '../check-maintenance-pressure.mjs';

const now = Date.parse('2026-11-29T12:00:00Z');
const sample = {
  observedAt: '2026-11-29T11:00:00Z',
  diskIoMinPercent: 24,
  memoryPressure: 'moderate',
  swapInPerSecond: 3,
  swapOutPerSecond: 2,
  majorFaultsPerSecond: 1,
  statementTimeouts: 0,
  lockTimeouts: 0,
};
const receipt = {
  version: 1, project: 'vjzsvnaswronkctazarn', approved: true,
  reviewedAt: '2026-11-29T11:30:00Z', expiresAt: '2026-11-29T17:30:00Z',
  ordinary: sample, essential: { ...sample, observedAt: '2026-11-29T10:00:00Z' },
};
const assess = (job, options = {}) => assessMaintenance(job, {
  adaptiveRequested: true, receipt: JSON.stringify(receipt), now, probe: async () => true, ...options,
});

test('rejects missing, expired, zero balance, severe pressure and timeouts', () => {
  for (const rejected of [
    null,
    '{',
    JSON.stringify({ ...receipt, expiresAt: '2026-11-29T11:45:00Z' }),
    JSON.stringify({ ...receipt, ordinary: { ...sample, diskIoMinPercent: 0 } }),
    JSON.stringify({ ...receipt, essential: { ...sample, memoryPressure: 'severe' } }),
    JSON.stringify({ ...receipt, essential: { ...sample, statementTimeouts: 1 } }),
  ]) assert.equal(reviewedHostIsReady(rejected, now), false);
  assert.equal(reviewedHostIsReady(JSON.stringify(receipt), now), true);
});

test('skips database access on missing evidence and keeps essential jobs running', async () => {
  const noProbe = async () => assert.fail('a missing receipt must not touch PostgreSQL');
  assert.deepEqual(await assess('refresh-sitemap', { receipt: null, probe: noProbe }), { runJob: false, adaptive: false });
  assert.deepEqual(await assess('seed-curated-lists', { receipt: null, probe: noProbe }), { runJob: false, adaptive: false });
  assert.deepEqual(await assess('refresh-player-counts', { receipt: null, probe: noProbe }), { runJob: true, adaptive: false });
  assert.deepEqual(await assess('refresh-upcoming-snapshot', { probe: noProbe }), { runJob: true, adaptive: false });
});

test('resumes eligible work at its next evaluation and falls back on probe failure', async () => {
  assert.deepEqual(await assess('refresh-sitemap'), { runJob: true, adaptive: false });
  assert.deepEqual(await assess('refresh-trending'), { runJob: true, adaptive: true });
  assert.deepEqual(await assess('refresh-sitemap', { probe: async () => false }), { runJob: false, adaptive: false });
  const timedOut = async () => { throw Object.assign(new Error('timed out'), { code: '57014' }); };
  assert.deepEqual(await assess('refresh-player-counts', { probe: timedOut }), { runJob: true, adaptive: false });
});
