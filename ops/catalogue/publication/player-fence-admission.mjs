import assert from 'node:assert/strict';
import { assertReadResourceBudget } from './source-read-admission.mjs';

// During the accepted 24-observation slot, Supabase recorded 142.56 major
// faults/s, 87.67 swap-ins/s, 15.35 swap-outs/s and 2.92% I/O wait. The
// narrow extension applies to the NOWAIT player fence transaction only.
const narrow = Object.freeze({ faults: 150, swapIn: 90, swapOut: 20, ioWait: 3, readMiB: 3, writeMiB: 0.5 });

export function assertPlayerFenceAdmission(samples) {
  assert.ok(Array.isArray(samples) && samples.length >= 2 && samples.length <= 3,
    'Two advancing host intervals are required for player writer admission');
  for (const { interval, memoryCommitPct, hostAt } of samples) {
    assert.ok(typeof hostAt === 'string' && Number.isFinite(Date.parse(hostAt)) &&
      Number.isFinite(interval.hostSeconds) && interval.hostSeconds >= 25 && interval.hostSeconds <= 85 &&
      Number.isFinite(memoryCommitPct) && memoryCommitPct > 0 && memoryCommitPct < 90,
    'Complete advancing player writer telemetry is required');
    if (interval.faults <= 140) {
      assertReadResourceBudget(interval);
      continue;
    }
    // Keep the separate, sustained-work limits unchanged. Above its usual
    // page-fault ceiling, qualify only inside the successful slot's narrower
    // swap, disk, latency and memory envelope.
    assert.ok(memoryCommitPct < 85 && Object.entries(narrow).every(([key, maximum]) =>
      Number.isFinite(interval[key]) && interval[key] >= 0 && interval[key] <= maximum),
    'Player fence exceeds the measured short-transaction envelope');
  }
  assert.ok(samples.every(({ hostAt }, index) => index === 0 || Date.parse(hostAt) > Date.parse(samples[index - 1].hostAt)),
    'Player writer host intervals overlap or repeat');
}
