import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { parseHostCounters } from '../../../scripts/lib/supabase-host-metrics.mjs';

export const pilotPageLimit = 25;
// A single read pilot may run below the observed low-workload incident rates.
// These are conservative project-specific ceilings, separate from write admission.
const ceilings = { swapIn: 200, swapOut: 180, faults: 140, ioWait: 5, readMiB: 8, writeMiB: 2 };
const tolerances = { swapIn: 20, swapOut: 20, faults: 15, ioWait: 1, readMiB: 1, writeMiB: 0.5 };
const counterNames = { swapIn: 'node_vmstat_pswpin', swapOut: 'node_vmstat_pswpout', faults: 'node_vmstat_pgmajfault' };

export function assertReadPilotApproval(approval, expected, now = Date.now()) {
  const start = Date.parse(approval?.start);
  const expires = Date.parse(approval?.expires);
  const observed = Date.parse(approval?.observedAt);
  assert.ok(approval?.operation === 'initial-public-projection-pilot-v1' &&
    Object.entries(expected).every(([key, value]) => approval[key] === value) &&
    approval.gateway5xx === 0 && approval.statementTimeouts === 0 && approval.lockTimeouts === 0 &&
    observed <= now && observed >= now - 5 * 60_000 && start <= now && expires >= now + 40_000 &&
    expires - start <= 15 * 60_000, 'A current owner-approved read pilot and clean gateway/database observation are required');
}

export function readHostSample(body, at) {
  const paging = parseHostCounters(body);
  assert.ok(paging && Number.isFinite(at), 'Missing host paging metrics');
  const counters = {};
  for (const line of body.split('\n')) {
    const metric = /^(node_boot_time_seconds|node_cpu_seconds_total|node_disk_(?:read_bytes|written_bytes)_total)(?:\{([^}]*)\})?\s+([^\s]+)(?:\s+\d+)?\s*$/.exec(line);
    if (!metric) continue;
    const [, name, labels = '', raw] = metric;
    const cpu = /(?:^|,)cpu="([^"]+)"/.exec(labels)?.[1];
    const mode = /(?:^|,)mode="([^"]+)"/.exec(labels)?.[1];
    const device = /(?:^|,)device="([^"]+)"/.exec(labels)?.[1];
    if (name === 'node_cpu_seconds_total' && (!cpu || !mode || /^guest(?:_nice)?$/.test(mode))) continue;
    if (name.startsWith('node_disk_') && (!device || /^(loop|ram|zram)/.test(device))) continue;
    const key = cpu ? `${name}/${cpu}/${mode}` : device ? `${name}/${device}` : name;
    const value = Number(raw);
    assert.ok(Number.isFinite(value) && value >= 0 && !Object.hasOwn(counters, key), 'Invalid or duplicate host counter');
    counters[key] = value;
  }
  return { at, counters: { ...paging, ...counters } };
}

export function measureReadInterval(first, last) {
  const seconds = (last.at - first.at) / 1000;
  const before = first.counters;
  const after = last.counters;
  assert.ok(seconds >= 25 && seconds <= 45 && before.node_boot_time_seconds > 0 &&
    before.node_boot_time_seconds === after.node_boot_time_seconds, 'Stale sample or host reboot during read pilot');
  const keys = Object.keys(before);
  assert.equal(keys.length, Object.keys(after).length, 'Host counter set changed');
  const change = Object.fromEntries(keys.map(key => {
    const delta = after[key] - before[key];
    assert.ok(Number.isFinite(delta) && delta >= 0, 'Missing or reset host counter');
    return [key, delta];
  }));
  const sum = match => keys.filter(key => match.test(key)).reduce((total, key) => total + change[key], 0);
  const cpu = /^node_cpu_seconds_total\//;
  const wait = /^node_cpu_seconds_total\/[^/]+\/iowait$/;
  const reads = /^node_disk_read_bytes_total\//;
  const writes = /^node_disk_written_bytes_total\//;
  assert.ok([wait, reads, writes].every(pattern => keys.some(key => pattern.test(key))) && sum(cpu) > 0,
    'Missing CPU wait or disk throughput counters');
  return {
    ...Object.fromEntries(Object.entries(counterNames).map(([metric, key]) => [metric, change[key] / seconds])),
    ioWait: 100 * sum(wait) / sum(cpu), readMiB: sum(reads) / seconds / 2 ** 20, writeMiB: sum(writes) / seconds / 2 ** 20,
  };
}

function withinCeilings(interval) {
  return Object.entries(ceilings).every(([metric, ceiling]) => Number.isFinite(interval[metric]) && interval[metric] <= ceiling);
}

/** Hold the page in memory until the post-read interval passes. */
export async function runReadPilot({ sample, read, admit, pause = () => delay(30_000) }) {
  const first = await sample();
  await pause();
  const second = await sample();
  const ordinary = measureReadInterval(first, second);
  assert.ok(withinCeilings(ordinary), 'Read-pilot baseline exceeds the resource budget');
  await pause();
  const third = await sample();
  const immediate = measureReadInterval(second, third);
  assert.ok(withinCeilings(immediate), 'Read-pilot preflight exceeds the resource budget');
  await admit();
  const page = await read();
  await pause();
  const observed = measureReadInterval(third, await sample());
  assert.ok(withinCeilings(observed) && Object.entries(tolerances).every(([metric, tolerance]) =>
    observed[metric] <= Math.max(ordinary[metric], immediate[metric]) + tolerance),
  'Read-pilot observation deteriorated; page discarded');
  return { page, telemetry: { ordinary, immediate, observed } };
}
