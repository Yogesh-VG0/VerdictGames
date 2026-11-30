import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertBackupInterval } from './capture-recovery-database.mjs';
import { assertReadPilotApproval, createPacedHostObserver, measureReadInterval, readHostSample, runReadPilot } from './source-read-admission.mjs';

const expected = { sourceProject: 'source-project', anchorSha256: 'a'.repeat(64), after: null, pageNumber: 1 };
const now = Date.parse('2026-11-30T05:00:00Z');
const approval = { ...expected, operation: 'initial-public-projection-pilot-v1', start: '2026-11-30T04:58:00Z',
  expires: '2026-11-30T05:12:00Z', observedAt: '2026-11-30T04:57:00Z', gateway5xx: 0, statementTimeouts: 0, lockTimeouts: 0 };

function sample(index, { swapIn = 188, swapOut = 164, faults = 120, wait = 3, readMiB = 6, boot = 17 } = {}) {
  const seconds = index * 30;
  return readHostSample(`node_boot_time_seconds ${boot}
node_vmstat_pswpin ${1_000_000 + seconds * swapIn}
node_vmstat_pswpout ${1_000_000 + seconds * swapOut}
node_vmstat_pgmajfault ${1_000_000 + seconds * faults}
node_cpu_seconds_total{cpu="0",mode="idle"} ${100 + seconds * (1 - wait / 100)}
node_cpu_seconds_total{cpu="0",mode="iowait"} ${10 + seconds * wait / 100}
node_disk_read_bytes_total{device="nvme0n1"} ${1024 + seconds * readMiB * 2 ** 20}
node_disk_written_bytes_total{device="nvme0n1"} ${1024 + seconds * 2 ** 19}`, seconds * 1000);
}

test('read approval binds the exact source anchor, page and fresh service observation', () => {
  assert.doesNotThrow(() => assertReadPilotApproval(approval, expected, now));
  for (const change of [{ pageNumber: 2 }, { after: 'moved' }, { anchorSha256: 'b'.repeat(64) }, { gateway5xx: 1 },
    { lockTimeouts: 1 }, { statementTimeouts: 1 }, { observedAt: '2026-11-30T04:54:00Z' },
    { expires: '2026-11-30T05:00:25Z' }, { expires: '2026-11-30T05:20:00Z' }]) {
    assert.throws(() => assertReadPilotApproval({ ...approval, ...change }, expected, now), /owner-approved/);
  }
});

test('rates distinguish paging, CPU I/O wait and physical throughput and reject bad evidence', () => {
  const ordinary = sample(0);
  const next = sample(1);
  const measured = measureReadInterval(ordinary, next);
  assert.deepEqual({ ...measured, ioWait: Math.round(measured.ioWait) },
    { swapIn: 188, swapOut: 164, faults: 120, ioWait: 3, readMiB: 6, writeMiB: 0.5 });
  assert.throws(() => measureReadInterval(ordinary, sample(1, { boot: 18 })), /reboot/);
  assert.throws(() => measureReadInterval(ordinary, { ...next, at: 10_000 }), /Stale/);
  assert.throws(() => measureReadInterval(next, { ...ordinary, at: 60_000 }), /reset/);
  assert.throws(() => measureReadInterval(ordinary, { ...next, counters: { ...next.counters,
    'node_disk_read_bytes_total/nvme0n1': undefined } }), /Missing/);
});

test('the pilot admits one page at post-restart rates, while incident rates prevent any source read', async () => {
  for (const incident of [false, true]) {
    const sequence = [sample(0), sample(1, incident ? { swapIn: 365, swapOut: 354, faults: 260, wait: 11 } : {}),
      sample(2), sample(3)];
    let reads = 0;
    let admissions = 0;
    const work = runReadPilot({ sample: () => sequence.shift(), pause: () => {}, admit: () => { admissions++; },
      read: () => { reads++; return { complete: false }; } });
    if (incident) await assert.rejects(work, /baseline exceeds/);
    else assert.deepEqual((await work).page, { complete: false });
    assert.equal(reads, incident ? 0 : 1);
    assert.equal(admissions, reads);
  }
});

test('a degraded post-read interval discards a page even when still under absolute ceilings', async () => {
  const sequence = [sample(0, { faults: 20 }), sample(1, { faults: 20 }), sample(2, { faults: 20 }), sample(3, { faults: 31 })];
  await assert.rejects(runReadPilot({ sample: () => sequence.shift(), pause: () => {}, admit: () => {},
    read: () => ({ complete: true }) }), /page discarded/);
});

test('a timed out or unapproved read never retries', async () => {
  const sequence = [sample(0), sample(1), sample(2)];
  await assert.rejects(runReadPilot({ sample: () => sequence.shift(), pause: () => {}, admit: () => {},
    read: () => { throw new Error('read timeout'); } }), /read timeout/);
  assert.equal(sequence.length, 0);
});

test('a database archive has a stricter budget than a single catalogue page', () => {
  assert.doesNotThrow(() => assertBackupInterval({ swapIn: 75, swapOut: 50, faults: 89, ioWait: 2, readMiB: 2, writeMiB: 0.5 }));
  const pilotInterval = measureReadInterval(sample(0), sample(1));
  assert.throws(() => assertBackupInterval(pilotInterval), /Recovery export host budget/);
  assert.throws(() => assertBackupInterval({ ...pilotInterval, readMiB: NaN }), /Recovery export host budget/);
});

test('fixed polling identifies cached counters and refuses to price a 60-second update as a 30-second interval', () => {
  const first = sample(0);
  assert.throws(() => measureReadInterval(first, { ...first, at: 32_000 }), /repeated host snapshot/);
  assert.throws(() => measureReadInterval(first, { ...sample(2), at: 32_000 }), /does not match/);
});

test('paced observation waits for new host counters and measures the actual producer interval', async () => {
  const initial = sample(0);
  const fresh = sample(2);
  const samples = [{ ...initial, at: 10_000 }, { ...fresh, at: 20_000 }, { ...fresh, at: 30_000 },
    { ...sample(4), at: 80_000 }];
  const receipts = [];
  const observer = createPacedHostObserver({ initial, sample: () => samples.shift(), pause: () => {},
    validate: result => receipts.push(result) });
  const first = await observer.awaitRefresh();
  assert.equal(Math.round(first.hostSeconds), 60);
  assert.equal(Math.round(first.swapIn), 188);
  assert.equal(await observer.observe(), null);
  const second = await observer.awaitRefresh();
  assert.equal(Math.round(second.hostSeconds), 60);
  assert.equal(receipts.length, 2);
});

test('paced observation fails on a stuck producer or an over-budget new interval', async () => {
  const initial = sample(0);
  let at = 0;
  const observer = createPacedHostObserver({ initial, sample: () => ({ ...initial, at: at += 10_000 }),
    pause: () => {}, validate: assertBackupInterval });
  await assert.rejects(observer.awaitRefresh(), /No fresh host snapshot/);
  const incident = createPacedHostObserver({ initial, sample: () => ({ ...sample(2), at: 40_000 }),
    pause: () => {}, validate: assertBackupInterval });
  await assert.rejects(incident.awaitRefresh(), /Recovery export host budget/);
});
