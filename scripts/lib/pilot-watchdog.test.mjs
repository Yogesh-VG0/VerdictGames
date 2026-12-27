import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { supervisePilot, watchPilot } from './pilot-watchdog.mjs';

function fixture() {
  const now = Date.now();
  const receipt = { capturedAt: now - 5000, startsAt: now - 1000, endsAt: now + 60000,
    generation: 'a'.repeat(64), paths: ['/game/fixture'] };
  const plan = { receipt, pilot: randomUUID(), ledger: randomUUID(), previous: randomUUID() };
  const state = { pilot: plan.pilot, ledger: plan.ledger, previous: plan.previous,
    enabled: true, exclusive: true, previews: false, noOtherIngress: true };
  const sample = { ...state, at: now, generation: receipt.generation, bindings: true,
    accessDenied: true, withdrawalsDenied: true, errors: 0, pending: false,
    ledgerP99Us: 5000, pilotP99Us: 4000, requests: 1234, rowsRead: 4567 };
  const events = [];
  const io = {
    observe: () => sample,
    snapshot: () => ({ ...state }),
    disable(id) {
      assert.equal(id, plan.pilot);
      events.push('disable');
      state.enabled = false;
    },
    unreachable() {
      events.push('probe');
      return !state.enabled;
    },
    restore(from, to) {
      assert.equal(state.enabled, false);
      assert.equal(from, state.ledger);
      assert.equal(to, plan.previous);
      events.push('restore');
      state.ledger = to;
    },
    verify(id) {
      assert.equal(id, state.ledger);
      events.push('verify');
      return { challenge: true, denials: true, bindings: true };
    },
  };
  return { plan, state, sample, io, events };
}

const expected = ['disable', 'probe', 'restore', 'verify'];

if (process.argv[2] === 'watchdog-child') {
  const { plan, io, events } = fixture();
  io.observe = () => {
    process.send('armed');
    return new Promise(() => {});
  };
  const result = await supervisePilot(plan, io);
  process.stdout.write(JSON.stringify({ result, events }));
} else {
  test('independent process survives launcher IPC loss during a hung read', { timeout: 10000 }, async t => {
    const child = fork(new URL(import.meta.url), ['watchdog-child'], {
      silent: true, execArgv: [], env: { SystemRoot: process.env.SystemRoot ?? '' },
    });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const done = once(child, 'exit');
    const drained = once(child.stdout, 'end');
    child.stderr.resume();
    let output = '';
    child.stdout.on('data', b => { output += b; });
    assert.equal((await Promise.race([once(child, 'message'), done]))[0], 'armed');
    child.disconnect();
    assert.equal((await done)[0], 0);
    await drained;
    assert.deepEqual(JSON.parse(output), {
      result: { reason: 'supervisor-lost', recovery: 'verified' }, events: expected,
    });
  });

  test('pressure, bypass, stale readings, pending commands and drift all reverse in order', async () => {
    for (const [field, value, reason] of [
      ['ledgerP99Us', 9305, 'cpu'], ['pilotP99Us', NaN, 'cpu'], ['requests', 70000, 'budget'],
      ['rowsRead', 3500000, 'budget'], ['at', 0, 'stale'], ['errors', 1, 'unhealthy'],
      ['accessDenied', false, 'denial'], ['withdrawalsDenied', undefined, 'denial'],
      ['pending', true, 'unhealthy'], ['generation', 'b'.repeat(64), 'drift'],
      ['bindings', false, 'drift'], ['previews', true, 'drift'],
      ['enabled', false, 'drift'], ['enabled', undefined, 'drift'],
    ]) {
      const { plan, sample, io, events } = fixture();
      sample[field] = value;
      assert.deepEqual(await watchPilot(plan, io), { reason, recovery: 'verified' });
      assert.deepEqual(events, expected);
    }
  });

  test('a healthy pilot still expires and does not outlive a stalled observation', async () => {
    for (const hung of [false, true]) {
      const { plan, io, events } = fixture();
      plan.receipt.endsAt = Date.now() + 50;
      if (hung) io.observe = () => new Promise(() => {});
      const result = await watchPilot(plan, io);
      assert.equal(result.recovery, 'verified');
      assert.ok(['expired', 'unavailable'].includes(result.reason));
      assert.deepEqual(events, expected);
    }
  });

  test('lost acknowledgements are reconciled without replay', async () => {
    const { plan, io, events, sample } = fixture();
    sample.errors = 1;
    for (const name of ['disable', 'restore']) {
      const original = io[name];
      io[name] = (...args) => { original(...args); throw Error('lost'); };
    }
    assert.equal((await watchPilot(plan, io)).recovery, 'verified');
    assert.deepEqual(events, expected);
    events.length = 0;
    assert.equal((await watchPilot(plan, io)).recovery, 'verified');
    assert.deepEqual(events, ['probe', 'verify']);
  });

  test('unknown versions or unproved isolation never authorize a ledger write', async () => {
    for (const change of [
      f => { f.state.pilot = randomUUID(); }, f => { f.state.ledger = randomUUID(); },
      f => { f.state.previous = randomUUID(); }, f => { f.state.exclusive = false; },
      f => { f.io.disable = () => {}; }, f => { f.io.unreachable = () => false; },
      f => { f.state.noOtherIngress = false; },
      f => { f.io.unreachable = () => { f.state.enabled = true; return true; }; },
      f => { f.io.snapshot = () => { throw Error('offline'); }; },
    ]) {
      const f = fixture();
      f.io.observe = () => { throw Error('missing telemetry'); };
      change(f);
      assert.notEqual((await watchPilot(f.plan, f.io)).recovery, 'verified');
      assert.ok(!f.events.includes('restore'));
    }
  });

  test('reject incomplete final evidence and invalid publication windows', async () => {
    const { plan, io, sample } = fixture();
    sample.errors = 1;
    io.verify = () => ({ challenge: true, bindings: true });
    assert.equal((await watchPilot(plan, io)).recovery, 'checks-failed');
    plan.receipt.endsAt += 900000;
    await assert.rejects(watchPilot(plan, io), /window/);
    plan.previous = plan.ledger;
    await assert.rejects(watchPilot(plan, io), /versions/);
  });
}
