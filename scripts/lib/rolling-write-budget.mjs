// Passive accounting only. Input is a single team's rolling totals in billed
// write units. Never substitute request counts or combine provider products.
export function rollingWriteBudget({ meter, allowance, reserve, target, samples, expiry = [] }) {
  const units = n => Number.isSafeInteger(n) && n >= 0;
  if (!['isr', 'runtime'].includes(meter) || ![allowance, reserve, target].every(units) ||
      !target || reserve >= allowance || !Array.isArray(samples) || !Array.isArray(expiry)) {
    throw Error('Invalid budget');
  }
  if (!samples.length) return { meter, status: 'unmeasured' };
  const day = 86_400_000;
  let last = -Infinity;
  const points = samples.map(point => {
    const time = Date.parse(point.at);
    if (!Number.isFinite(time) || !/(Z|[+-]\d\d:\d\d)$/.test(point.at) || time <= last ||
        point.meter !== meter || !units(point.writeUnits)) throw Error('Invalid meter sample');
    last = time;
    return { ...point, time };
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
    return { hours, elapsedHours, net, minimumDailyWrites: Math.max(0,net)*24/elapsedHours };
  });
  const dailyBudget = Math.max(0, Math.min(target, ceiling));
  // A burst is evidence of spending, not a daily consumption estimate. A
  // short sample can trip the alarm without qualifying a sustained window.
  const recent = points.filter(p => current.time - p.time <= day / 24);
  const burst = recent.length < 2 ? null :
    current.writeUnits - Math.min(...recent.map(p => p.writeUnits));
  const risk = [];
  if (remaining <= reserve) risk.push('reserve-reached');
  if (!dailyBudget) risk.push('no-daily-capacity');
  if (burst !== null && burst > 0 && burst >= dailyBudget) risk.push('day-spent-within-hour');
  if (windows.some(w => w.minimumDailyWrites * 3 >= remaining - reserve && w.minimumDailyWrites > 0))
    risk.push('three-day-reserve-risk');
  const critical = risk.length > 0;
  if (dailyBudget < target) risk.push('target-unfunded');
  if (burst !== null && burst > 0 && burst * 4 >= dailyBudget) risk.push('quarter-day-burst');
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
  return { meter, remaining, dailyBudget, sustainableCeiling: Math.max(0,ceiling), capacityAtTarget,
    status, action, risk, burst, windows, forecast };
}
