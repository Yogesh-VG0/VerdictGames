import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { parseHostCounters } from '../../../scripts/lib/supabase-host-metrics.mjs';

export const pilotPageLimit = 25;
// A single read pilot may run below the observed low-workload incident rates.
// These are conservative project-specific ceilings, separate from write admission.
const ceilings = { swapIn: 200, swapOut: 180, faults: 140, ioWait: 5, readMiB: 8, writeMiB: 2 };
const tolerances = { swapIn: 20, swapOut: 20, faults: 15, ioWait: 1, readMiB: 1, writeMiB: 0.5 };
const counterNames = { swapIn: 'node_vmstat_pswpin', swapOut: 'node_vmstat_pswpout', faults: 'node_vmstat_pgmajfault' };

function resourceError(counter, measured, limit, reason = 'Read admission rejected') {
  return Object.assign(new Error(`${reason} ${counter}: ${measured} (ceiling ${limit})`), { counter, measured, limit });
}

export function assertReadResourceBudget(interval, baseline) {
  for (const [counter, ceiling] of Object.entries(ceilings)) {
    const limit = baseline ? Math.min(ceiling, baseline[counter] + tolerances[counter]) : ceiling;
    const measured = interval[counter];
    if (!Number.isFinite(measured) || measured < 0 || measured > limit) {
      throw resourceError(counter, measured, limit);
    }
  }
}

export function assertPilotMemory(body) {
  const read = (name) => {
    const pattern = new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+(\\S+)`, 'gm');
    const matches = [...body.matchAll(pattern)];
    return matches.length === 1 ? Number(matches[0][1]) : NaN;
  };
  const total = read('node_memory_MemTotal_bytes');
  const committed = read('node_memory_Committed_AS_bytes');
  assert.ok(total > 0 && Number.isFinite(total) && committed > 0 &&
    committed / (total + 2 ** 30) < 0.90, 'Pilot requires complete, non-severe host memory evidence');
}

export async function runPacedRead({ sample, admit, read, pause }) {
  let baseline;
  const observer = createPacedHostObserver({ initial: await sample(), sample, pause,
    validate: interval => assertReadResourceBudget(interval, baseline) });
  await observer.awaitRefresh();
  const first = await observer.awaitRefresh();
  const second = await observer.awaitRefresh();
  baseline = Object.fromEntries(Object.keys(ceilings).map(counter => [counter, Math.max(first[counter], second[counter])]));
  await admit();
  const page = await read();
  return { page, telemetry: { first, second, after: await observer.awaitRefresh() } };
}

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

function hostCounterChanges(first, last) {
  const before = first.counters;
  const after = last.counters;
  assert.ok(before.node_boot_time_seconds > 0 && before.node_boot_time_seconds === after.node_boot_time_seconds,
    'Host reboot during source observation');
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
  assert.ok([wait, reads, writes].every(pattern => keys.some(key => pattern.test(key))),
    'Missing CPU wait or disk throughput counters');
  const cores = [...new Set(keys.filter(key => cpu.test(key)).map(key => key.split('/')[1]))];
  assert.ok(cores.every(core => Object.hasOwn(change, `node_cpu_seconds_total/${core}/idle`) &&
    Object.hasOwn(change, `node_cpu_seconds_total/${core}/iowait`)), 'Incomplete host CPU modes');
  const elapsedByCore = cores.map(core => keys.filter(key => key.startsWith(`node_cpu_seconds_total/${core}/`))
    .reduce((total, key) => total + change[key], 0));
  return { elapsedByCore, unchanged: keys.every(key => change[key] === 0), rates: seconds => ({
    ...Object.fromEntries(Object.entries(counterNames).map(([metric, key]) => [metric, change[key] / seconds])),
    ioWait: 100 * sum(wait) / sum(cpu), readMiB: sum(reads) / seconds / 2 ** 20, writeMiB: sum(writes) / seconds / 2 ** 20,
  }) };
}

export function measureReadInterval(first, last) {
  const seconds = (last.at - first.at) / 1000;
  assert.ok(seconds >= 25 && seconds <= 45, 'Stale sampling interval during read pilot');
  const changes = hostCounterChanges(first, last);
  assert.ok(!changes.unchanged, 'Metrics API returned a repeated host snapshot');
  assert.ok(changes.elapsedByCore.every(value => value > 0 && Math.abs(value - seconds) <= 10),
    'Host counter interval does not match the polling interval');
  return changes.rates(seconds);
}

export const hostPollMs = 10_000;
const maxRefreshGapMs = 75_000;

/** Sample the provider's observed host-counter cadence without treating an unchanged response as new evidence. */
export function createPacedHostObserver({ initial, sample, validate, pause = () => delay(hostPollMs) }) {
  let previous = initial;
  let anchored = false;
  async function observe() {
    const next = await sample();
    const clientSeconds = (next.at - previous.at) / 1000;
    if (!Number.isFinite(clientSeconds) || clientSeconds < 0 || clientSeconds > maxRefreshGapMs / 1000) {
      throw resourceError('hostRefreshGapSeconds', clientSeconds, 75, 'No fresh host snapshot within 75 seconds');
    }
    const changes = hostCounterChanges(previous, next);
    if (changes.unchanged) return null;
    const hostSeconds = changes.elapsedByCore.reduce((total, value) => total + value, 0) / changes.elapsedByCore.length;
    if (!(hostSeconds >= 25 && hostSeconds <= 75)) throw resourceError('hostIntervalSeconds', hostSeconds, 75);
    const divergence = Math.max(...changes.elapsedByCore.map(value => Math.abs(value - hostSeconds)));
    if (divergence > 3) throw resourceError('hostCpuCoreDivergenceSeconds', divergence, 3);
    if (anchored && Math.abs(hostSeconds - clientSeconds) > 20) {
      throw resourceError('hostClientClockDivergenceSeconds', Math.abs(hostSeconds - clientSeconds), 20);
    }
    const result = { hostSeconds, ...changes.rates(hostSeconds) };
    validate(result);
    previous = next;
    anchored = true;
    return result;
  }
  async function awaitRefresh() {
    for (let step = 0; step < Math.ceil(maxRefreshGapMs / hostPollMs); step++) {
      await pause();
      const measured = await observe();
      if (measured) return measured;
    }
    throw new Error('No fresh host snapshot within 75 seconds');
  }
  return { observe, awaitRefresh };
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
