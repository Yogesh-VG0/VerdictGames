import { monitorReceipts } from './monitor-receipts.mjs';

// Store the result atomically before attempting delivery. Delivery requires a
// separate authorized adapter. Only a provider delivery receipt advances the
// queue. A transport timeout must not be interpreted as a failed send.
const monitors = ['public', 'catalogue'];
const actions = {
  'no-receipts': 'Check the scheduled workflow, repository visibility and receipt reader.',
  'cadence-gap': 'Check dispatch and ownership before considering missed-slot recovery.',
  'failure': 'Inspect the failed step and reconcile primary receipts before any retry.',
  'incomplete': 'Inspect the run conclusion and ownership before considering a retry.',
  'unfinished': 'Inspect live job status and the scheduler watchdog.',
  'pending-verification': 'Await the current scheduled result.',
};

export function observeHealth(input, prior = null) {
  const {monitor, observedAt} = input;
  if (!monitors.includes(monitor) || (prior && prior.monitor !== monitor)) throw Error('Invalid health stream');
  const result = monitorReceipts({...input, previous: prior?.receipt ?? null});
  const state = {monitor, receipt:result.state, queue:prior?.queue ?? [],
    notified:prior?.notified ?? null, lastDelivery:prior?.lastDelivery ?? null};
  // Pending and single transient public failures remain visible in receipts.
  // Alert on two public failures, any failed daily check, or a missing check.
  const reason = result.reasons.find(r => r !== 'pending-verification' &&
    (r !== 'failure' || monitor === 'catalogue' || result.consecutiveFailures >= 2));
  const resolved = result.transition === 'resolved' && state.notified === result.incidentKey;
  if (!resolved && (!reason || state.notified === result.incidentKey)) return state;
  if (state.queue.length >= 8) throw Error('Reconcile undelivered health events before advancing');
  const key = result.incidentKey + (resolved ? '-resolved' : '-opened');
  const message = {
    key, monitor, observedAt:new Date(observedAt).toISOString(), run:result.latest,
    severity:resolved ? 'resolved' : 'critical',
    reason:resolved ? 'fresh-success' : reason,
    action:resolved ? 'Fresh scheduled success recorded. Verify independent worker outcomes separately.' : actions[reason],
  };
  return {...state, notified:resolved ? null : result.incidentKey, queue:[...state.queue,message]};
}

export function acknowledgeHealth(state, delivery) {
  const event = state.queue[0];
  if (!event || delivery?.key !== event.key || delivery.status !== 'delivered' ||
      !Number.isSafeInteger(delivery.at) || delivery.at < Date.parse(event.observedAt) ||
      delivery.at < (state.lastDelivery?.at ?? 0)) throw Error('Unverified health delivery');
  return {...state, queue:state.queue.slice(1), lastDelivery:{key:event.key, at:delivery.at}};
}
