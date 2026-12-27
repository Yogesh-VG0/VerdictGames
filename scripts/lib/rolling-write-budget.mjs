// Passive accounting only. Input is a single team's rolling totals in billed
// write units. Never substitute request counts or combine provider products.
export function rollingWriteBudget({ meter, allowance, reserve, target, samples, expiry = [], coldFill }) {
  const units = n => Number.isSafeInteger(n) && n >= 0;
  if (!['isr', 'runtime'].includes(meter) || ![allowance, reserve, target].every(units) ||
      !target || reserve >= allowance || !Array.isArray(samples) || !Array.isArray(expiry)) {
    throw Error('Invalid budget');
  }
  if (!samples.length) return { meter, status: 'unmeasured' };
  const day = 86_400_000;
  let last = -Infinity;
  let previousUnits;
  let observedGrowth = 0;
  const points = samples.map(point => {
    const time = Date.parse(point.at);
    if (!Number.isFinite(time) || !/(Z|[+-]\d\d:\d\d)$/.test(point.at) || time <= last ||
        point.meter !== meter || !units(point.writeUnits)) throw Error('Invalid meter sample');
    last = time;
    // Disjoint positive increments cannot cancel each other when old
    // units expire between observations. Simultaneous expiry and new writes
    // can still hide consumption. Do not treat this as exact gross usage.
    if (previousUnits !== undefined) observedGrowth += Math.max(0, point.writeUnits - previousUnits);
    if (!Number.isSafeInteger(observedGrowth)) throw Error('Invalid cumulative growth');
    previousUnits = point.writeUnits;
    return { ...point, time, observedGrowth };
  });
  const current = points.at(-1);
  // Each bucket is a verified lower bound expiring by the end of a future
  // 24h period. Credit it only in the following period, never in advance.
  if (expiry.length > 30 || !expiry.every(units) || expiry.reduce((a,b) => a+b, 0) > current.writeUnits)
    throw Error('Invalid expiry schedule');
  const remaining = allowance - current.writeUnits;
  let released = 0;
  let ceiling = Infinity;
  const forecast = Array.from({length: 30}, (_, i) => {
    const available = remaining - reserve + released;
    ceiling = Math.min(ceiling, Math.floor(available / (i+1)));
    released += expiry[i] ?? 0;
    return { day: i+1, aboveReserve: available - target*(i+1) };
  });
  // Net growth is a lower bound on new writes when earlier units roll off.
  // Never infer gross consumption or extrapolate from a shorter interval.
  const windows = [6,24,72].map(hours => {
    const start = points.findLast(p => current.time-p.time >= hours*day/24);
    if (!start || current.time-start.time > (hours+0.5)*day/24) return { hours, status: 'unmeasured' };
    const elapsedHours = (current.time-start.time)*24/day;
    const net = current.writeUnits-start.writeUnits;
    const minimumWrites = current.observedGrowth - start.observedGrowth;
    return { hours, elapsedHours, net, minimumWrites, minimumDailyWrites: minimumWrites*24/elapsedHours };
  });
  const dailyBudget = Math.max(0, Math.min(target, ceiling));
  // A burst is evidence of spending, not a daily consumption estimate. A
  // short sample can trip the alarm without qualifying a sustained window.
  // Only include intervals wholly inside each lookback. Never prorate
  // a sparse meter interval that straddles its boundary.
  const observedSince = hours => {
    const first = points.find(p => current.time - p.time <= hours * day / 24);
    return first === current ? null : current.observedGrowth - first.observedGrowth;
  };
  const burst = observedSince(1);
  const spentWithinSixHours = observedSince(6);
  const spentWithinDay = observedSince(24);
  const risk = [];
  if (remaining <= reserve) risk.push('reserve-reached');
  if (!dailyBudget) risk.push('no-daily-capacity');
  if (burst !== null && burst > 0 && burst >= dailyBudget) risk.push('day-spent-within-hour');
  else if (spentWithinSixHours > 0 && spentWithinSixHours >= dailyBudget) risk.push('day-spent-within-six-hours');
  if (windows.some(w => w.minimumDailyWrites * 3 >= remaining - reserve && w.minimumDailyWrites > 0))
    risk.push('three-day-reserve-risk');
  const critical = risk.length > 0;
  if (dailyBudget < target) risk.push('target-unfunded');
  if (burst !== null && burst > 0 && burst * 4 >= dailyBudget) risk.push('quarter-day-burst');
  if (spentWithinDay > dailyBudget) risk.push('observed-day-overrun');
  if (windows.some(w => w.minimumDailyWrites > dailyBudget)) risk.push('window-over-budget');
  const status = critical ? 'critical' : risk.length ? 'warning' :
    windows[1].net === undefined ? 'insufficient-history' : 'within-net-budget';
  const action = {
    critical: 'hold-discretionary-deploys',
    warning: 'consolidate-and-reprice',
    'insufficient-history': 'collect-passive-evidence',
    'within-net-budget': 'monitor-expiry-and-gross-writes',
  }[status];
  // Cap one-time spending against every prefix, including the interval
  // before the next expiry. This is capacity, never evidence of benefit.
  const capacityAtTarget = Math.max(0, Math.min(...forecast.map(f => f.aboveReserve)));
  const stress = coldFill === undefined ? {} : {
    coldFill: assessColdFill(meter, coldFill, capacityAtTarget, dailyBudget),
  };
  return { ...stress, meter, remaining, dailyBudget, sustainableCeiling: Math.max(0,ceiling), capacityAtTarget,
    status, action, risk, burst, spentWithinSixHours, spentWithinDay, windows, forecast };
}

// Stress-test a new deployment against all 30 daily reserve checkpoints.
// Each row is one canonical catalogue route in one project write-unit view.
// Multiple operations on the same path are already included in its units.
// Treat an observed mix as a scenario, never as a bill or a release approval.
function assessColdFill(meter, input, capacity, dailyBudget) {
  if (meter !== 'isr' || input?.metric !== 'isr-write-units' || !Array.isArray(input.paths)) {
    throw Error('Expected ISR path write units');
  }
  const seen = new Set();
  const routes = { game: { observed: 0, written: 0, units: 0 }, developers: { observed: 0, written: 0, units: 0 } };
  for (const row of input.paths) {
    const path = row?.path;
    const route = typeof path === 'string' && /^\/(game|developers)\/[a-z0-9-]{1,160}$/.exec(path)?.[1];
    if (!route || seen.has(path) || !Number.isSafeInteger(row.writeUnits) || row.writeUnits < 0) {
      throw Error('Invalid or duplicate catalogue path');
    }
    seen.add(path);
    routes[route].observed++;
    if (row.writeUnits) {
      routes[route].written++;
      routes[route].units += row.writeUnits;
    }
  }
  let modelledUnits = 0;
  for (const [route, stats] of Object.entries(routes)) {
    const inventory = input.inventory?.[route];
    if (!Number.isSafeInteger(inventory) || inventory < stats.observed || !stats.written ||
        !Number.isSafeInteger(inventory * stats.units)) throw Error('Insufficient or invalid cold-fill evidence');
    stats.inventory = inventory;
    stats.modelledUnits = Math.ceil(inventory * stats.units / stats.written);
    modelledUnits += stats.modelledUnits;
  }
  const written = routes.game.written + routes.developers.written;
  const units = routes.game.units + routes.developers.units;
  if (![capacity * written, dailyBudget * written, modelledUnits, units].every(Number.isSafeInteger)) {
    throw Error('Unsafe cold-fill arithmetic');
  }
  return {
    routes, modelledUnits, capacityAtTarget: capacity,
    shortfall: Math.max(0, modelledUnits - capacity),
    exceedsCapacity: modelledUnits > capacity,
    additionalPathsAtSampleMix: Math.floor(capacity * written / units),
    dailyPathsIfOnlyCatalogue: Math.floor(dailyBudget * written / units),
  };
}
