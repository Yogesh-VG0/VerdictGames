import assert from 'node:assert/strict';
import test from 'node:test';
import { assessMaintenance, reviewedHostIsReady } from '../check-maintenance-pressure.mjs';
import { pagingBetweenSamples, parseHostCounters } from './supabase-host-metrics.mjs';

const now = Date.parse('2026-11-29T12:00:00Z');
const sample = {
  startedAt: '2026-11-29T10:30:00Z',
  observedAt: '2026-11-29T11:00:00Z',
  diskIoMinPercent: 25,
  memoryPressure: 'moderate',
  swapInPerSecond: 3,
  swapOutPerSecond: 2,
  majorFaultsPerSecond: 1,
  statementTimeouts: 0,
  lockTimeouts: 0,
};
const receipt = {
  version: 2, project: 'vjzsvnaswronkctazarn', approved: true,
  reviewedAt: '2026-11-29T11:30:00Z', expiresAt: '2026-11-30T11:30:00Z',
  ordinary: sample, essential: { ...sample, startedAt: '2026-11-29T09:30:00Z', observedAt: '2026-11-29T10:00:00Z' },
};
const assess = (job, options = {}) => assessMaintenance(job, {
  adaptiveRequested: true, receipt: JSON.stringify(receipt), now, livePaging: async () => true, probe: async () => true, ...options,
});

test('rejects missing, expired, zero balance, severe pressure and timeouts', () => {
  for (const rejected of [
    null,
    '{',
    JSON.stringify({ ...receipt, expiresAt: '2026-11-29T11:45:00Z' }),
    JSON.stringify({ ...receipt, ordinary: { ...sample, diskIoMinPercent: 24 } }),
    JSON.stringify({ ...receipt, ordinary: { ...sample, memoryPressure: 'severe' } }),
    JSON.stringify({ ...receipt, ordinary: { ...sample, statementTimeouts: 1 } }),
    JSON.stringify({ ...receipt, ordinary: { ...sample, swapInPerSecond: 122.74 } }),
    JSON.stringify({ ...receipt, essential: { ...sample, startedAt: '2026-11-29T10:31:00Z' } }),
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

test('a live paging regression closes optional work before opening the database', async () => {
  const noProbe = async () => assert.fail('unhealthy paging must not touch PostgreSQL');
  const regressed = { livePaging: async () => false, probe: noProbe };
  assert.deepEqual(await assess('refresh-sitemap', regressed), { runJob: false, adaptive: false });
  assert.deepEqual(await assess('refresh-player-counts', regressed), { runJob: true, adaptive: false });
});

test('counts real elapsed time and rejects counter resets, duplicated series and missing metrics', () => {
  const raw = 'node_vmstat_pswpin 100\nnode_vmstat_pswpout 200\nnode_vmstat_pgmajfault 300\n';
  const counters = parseHostCounters(raw);
  assert.equal(parseHostCounters(raw + 'node_vmstat_pswpin{other="host"} 99'), null);
  assert.equal(parseHostCounters('node_vmstat_pswpin 100'), null);
  const previous = { at: 0, counters };
  assert.ok(pagingBetweenSamples(previous, { at: 30_000, counters: parseHostCounters(raw) }));
  assert.equal(pagingBetweenSamples(previous, { at: 30_000, counters: { ...counters, node_vmstat_pswpin: 99 } }), false);
  assert.equal(pagingBetweenSamples(previous, { at: 30_000, counters: { ...counters, node_vmstat_pswpin: 2_000 } }), false);
  assert.equal(pagingBetweenSamples(previous, { at: 1_000, counters }), false);
});
