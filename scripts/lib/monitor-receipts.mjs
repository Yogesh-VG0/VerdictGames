// Offline evaluation of trusted gh run list receipts, newest first. No sender,
// credentials or persistence. Retain the returned state between evaluations.
// Cadence is an observation of scheduled starts, not proof of worker execution.
const monitors = {
  catalogue: { workflow: 442120840, interval: 1440 },
  public: { workflow: 460313783, interval: 30 },
};
const minute = 60_000;

export function monitorReceipts({ monitor, runs, observedAt, previous = null }) {
  const config = Object.hasOwn(monitors, monitor) && monitors[monitor];
  const now = Date.parse(observedAt);
  if (!config || !Number.isFinite(now) || !Array.isArray(runs) || runs.length > 100) {
    throw new Error('Invalid observation');
  }
  if (previous && (previous.monitor !== monitor || !Number.isSafeInteger(previous.at) ||
      previous.at > now || (previous.start !== null && !Number.isSafeInteger(previous.start)) ||
      (previous.incident !== null && (typeof previous.incident !== 'string' ||
        !previous.incident.startsWith(monitor + '-') || !/^(catalogue|public)-[0-9]{1,16}$/.test(previous.incident))))) {
    throw new Error('Incompatible prior observation');
  }
  let last = Infinity;
  const seen = new Set();
  for (const run of runs) {
    const start = Date.parse(run.createdAt);
    const end = Date.parse(run.updatedAt);
    if (run.workflowDatabaseId !== config.workflow || run.event !== 'schedule' ||
        run.headBranch !== 'main' || !Number.isSafeInteger(run.databaseId) ||
        run.databaseId < 1 || seen.has(run.databaseId) || run.attempt !== 1 ||
        !(start < last && start <= end && end <= now) ||
        !['completed', 'queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status) ||
        (run.status === 'completed' ? !run.conclusion : !!run.conclusion)) {
      throw new Error('Unverified scheduled receipt');
    }
    seen.add(run.databaseId);
    last = start;
  }
  const first = runs[0];
  const start = first ? Date.parse(first.createdAt) : null;
  if (previous?.start != null && start != null && start < previous.start) {
    throw new Error('Stale run list');
  }
  const ageMinutes = first ? Math.floor((now - start) / minute) : null;
  const failures = runs.findIndex(r => r.status !== 'completed' || r.conclusion !== 'failure');
  const consecutiveFailures = failures < 0 ? runs.length : failures;
  const reasons = [];
  if (!first) reasons.push('no-receipts');
  else {
    if (ageMinutes > config.interval) reasons.push('cadence-gap');
    if (first.status === 'completed') {
      if (first.conclusion !== 'success') reasons.push(first.conclusion === 'failure' ? 'failure' : 'incomplete');
    } else if (ageMinutes > 10) reasons.push('unfinished');
    else if (previous?.incident || runs[1]?.conclusion !== 'success' ||
        start - Date.parse(runs[1].createdAt) > config.interval * minute) reasons.push('pending-verification');
  }
  const open = previous?.incident ?? null;
  const incident = reasons.length ? open ?? (monitor + '-' + (first?.databaseId ?? now)) : null;
  const transition = incident === open ? null : incident ? 'opened' : 'resolved';
  return {
    state: { monitor, start: start ?? previous?.start ?? null, at: now, incident },
    latest: first?.databaseId ?? null, ageMinutes, consecutiveFailures,
    sampleLimited: consecutiveFailures > 0 && consecutiveFailures === runs.length,
    reasons, transition, incidentKey: incident ?? open,
  };
}
