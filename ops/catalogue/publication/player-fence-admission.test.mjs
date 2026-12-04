import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertPlayerFenceAdmission } from './player-fence-admission.mjs';

const clean = { hostAt: '2026-12-04T09:13:52Z', memoryCommitPct: 77.83,
  interval: { hostSeconds: 65.03, faults: 32.92, swapIn: 10.32, swapOut: 0.33, ioWait: 0.25, readMiB: 1, writeMiB: 0.3 } };
const trial = { hostAt: '2026-12-04T09:14:57Z', memoryCommitPct: 79.39,
  interval: { hostSeconds: 65.44, faults: 142.56, swapIn: 87.67, swapOut: 15.35, ioWait: 2.92, readMiB: 2.67, writeMiB: 0.32 } };

test('admits the observed successful Steam slot while rejecting high pressure, stale or incomplete evidence', () => {
  assert.doesNotThrow(() => assertPlayerFenceAdmission([clean, trial]));
  assert.throws(() => assertPlayerFenceAdmission([clean, { ...trial, interval: { ...trial.interval, faults: 203.07 } }]), /measured/);
  assert.throws(() => assertPlayerFenceAdmission([clean, { ...trial, interval: { ...trial.interval, swapIn: 140 } }]), /measured/);
  assert.throws(() => assertPlayerFenceAdmission([clean, { ...trial, memoryCommitPct: 87 }]), /measured/);
  assert.throws(() => assertPlayerFenceAdmission([clean, { ...trial, memoryCommitPct: NaN }]), /telemetry/);
  assert.throws(() => assertPlayerFenceAdmission([clean, { ...trial, hostAt: clean.hostAt }]), /overlap/);
});
