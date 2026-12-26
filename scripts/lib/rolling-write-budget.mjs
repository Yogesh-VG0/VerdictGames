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
  return { meter, remaining, dailyBudget: Math.max(0,Math.min(target,ceiling)), windows, forecast };
}
