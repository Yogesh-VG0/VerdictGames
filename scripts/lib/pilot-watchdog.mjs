// Local qualification. The observer and rollback controls must be independent
// of the serving Worker and launcher. No deployment credentials or live adapter.
import { setTimeout as sleep } from 'node:timers/promises';
import { pilotInterval } from './pilot-window.mjs';
import { offlinePublicationGate } from './offline-catalogue-gate.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function bounded(action, ms, stop) {
  const controller = new AbortController();
  let timer;
  let cancel;
  try {
    return await Promise.race([
      new Promise((_, reject) => {
        cancel = () => {
          controller.abort();
          reject(Error('Watch interrupted'));
        };
        timer = setTimeout(cancel, ms);
        stop?.addEventListener('abort', cancel, { once: true });
        if (stop?.aborted) cancel();
      }),
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return action(controller.signal);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener('abort', cancel);
  }
}

// A lost write response is ambiguous. Always read back and never replay it.
// A controller must hold the exclusive change window and check the pinned
// deployment again immediately before either operation.
async function reverse(plan, io) {
  const { pilot, ledger, previous } = plan;
  const snapshot = () => bounded(signal => io.snapshot(signal), 3000);
  const closed = s => s.pilot === pilot && s.enabled === false &&
    s.previews === false && s.noOtherIngress === true;
  let stage = 'inspect';
  try {
    let state = await snapshot();
    if (state.pilot !== pilot) return 'pilot-drift';
    if (!closed(state)) {
      if (state.exclusive !== true) return 'window-lost';
      stage = 'disable';
      await bounded(signal => io.disable(pilot, signal), 3000).catch(() => {});
      state = await snapshot();
    }
    if (!closed(state)) return 'closure-unverified';
    stage = 'probe';
    if (await bounded(signal => io.unreachable(signal), 3000) !== true)
      return 'pilot-reachable';
    state = await snapshot();
    if (!closed(state)) return 'closure-drift';
    if (state.ledger === ledger && state.previous === previous && state.exclusive === true) {
      stage = 'restore';
      await bounded(signal => io.restore(ledger, previous, signal), 3000).catch(() => {});
      state = await snapshot();
    }
    if (!closed(state) || state.ledger !== previous) return 'ledger-unverified';
    stage = 'verify';
    const proof = await bounded(signal => io.verify(previous, signal), 5000);
    if (proof?.challenge !== true || proof.denials !== true || proof.bindings !== true)
      return 'checks-failed';
    state = await snapshot();
    return closed(state) && state.ledger === previous ? 'verified' : 'final-drift';
  } catch {
    return stage + '-unavailable';
  }
}

function health(plan, sample, now) {
  if (!Number.isSafeInteger(sample.at) || sample.at < plan.receipt.startsAt ||
      sample.at > now || now - sample.at > 30000) return 'stale';
  if (sample.generation !== plan.receipt.generation || sample.pilot !== plan.pilot ||
      sample.ledger !== plan.ledger || sample.previous !== plan.previous ||
      sample.exclusive !== true || sample.previews !== false ||
      sample.noOtherIngress !== true || sample.bindings !== true) return 'drift';
  if (sample.accessDenied !== true || sample.withdrawalsDenied !== true) return 'denial';
  if (sample.errors !== 0 || sample.pending !== false) return 'unhealthy';
  if (![sample.ledgerP99Us, sample.pilotP99Us].every(
    n => Number.isFinite(n) && n > 0 && n <= 6000)) return 'cpu';
  if (![sample.requests, sample.rowsRead].every(Number.isSafeInteger) ||
      sample.requests < 0 || sample.requests >= 70000 ||
      sample.rowsRead < 0 || sample.rowsRead >= 3500000) return 'budget';
  return null;
}

export async function watchPilot(input, io, stop) {
  const plan = structuredClone(input);
  const { receipt, pilot, ledger, previous } = plan;
  const versions = [pilot, ledger, previous];
  if (!versions.every(v => typeof v === 'string' && uuid.test(v)) ||
      new Set(versions).size !== 3) throw Error('Invalid rollback versions');
  offlinePublicationGate(receipt);
  const { startsAt, endsAt } = pilotInterval(receipt.capturedAt, receipt);
  const start = Date.now();
  const monotonic = performance.now();
  const remaining = () => Math.min(endsAt - Date.now(),
    endsAt - start - (performance.now() - monotonic));
  let reason = 'expired';
  try {
    while (remaining() > 0) {
      if (Date.now() < startsAt || Date.now() < start) {
        reason = 'clock';
        break;
      }
      const sample = await bounded(signal => io.observe(signal),
        Math.min(5000, remaining()), stop);
      if (remaining() <= 0) break;
      const fault = health(plan, sample, Date.now());
      if (fault) {
        reason = fault;
        break;
      }
      await sleep(Math.min(10000, remaining()), undefined, { signal: stop });
    }
  } catch {
    reason = stop?.aborted ? 'supervisor-lost' : remaining() <= 0 ? 'expired' : 'unavailable';
  }
  // Supervisor loss must never cancel the recovery operations themselves.
  return { reason, recovery: await reverse(plan, io) };
}

// Run in a separate fork. The launcher can end the window but cannot
// supply observations, extend the deadline, or choose the rollback target.
export async function supervisePilot(plan, io) {
  if (!process.connected) throw Error('Missing launcher');
  const stop = new AbortController();
  const lost = () => stop.abort();
  process.once('disconnect', lost);
  try {
    return await watchPilot(plan, io, stop.signal);
  } finally {
    process.off('disconnect', lost);
  }
}
