import { setTimeout as delay } from 'node:timers/promises';

const endpoint = 'https://vjzsvnaswronkctazarn.supabase.co/customer/v1/privileged/metrics';
const series = {
  swapInPerSecond: ['node_vmstat_pswpin', 61.37],
  swapOutPerSecond: ['node_vmstat_pswpout', 56.61],
  majorFaultsPerSecond: ['node_vmstat_pgmajfault', 39.71],
};

export function pagingWithinBudget(rates) {
  return Object.entries(series).every(([key, [, ceiling]]) =>
    Number.isFinite(rates?.[key]) && rates[key] >= 0 && rates[key] <= ceiling);
}

export function parseHostCounters(body) {
  const names = Object.values(series).map(([name]) => name);
  const counters = new Map();
  for (const line of body.split('\n')) {
    const match = /^([a-zA-Z0-9_]+)(?:\{[^}]*\})?\s+([0-9.eE+-]+)(?:\s+\d+)?\s*$/.exec(line);
    if (!match || !names.includes(match[1])) continue;
    const value = Number(match[2]);
    if (counters.has(match[1]) || !Number.isSafeInteger(value) || value < 0) return null;
    counters.set(match[1], value);
  }
  return counters.size === names.length ? Object.fromEntries(counters) : null;
}

export function pagingBetweenSamples(first, last) {
  const elapsedSeconds = (last.at - first.at) / 1000;
  if (!first.counters || !last.counters || elapsedSeconds < 25 || elapsedSeconds > 45) return false;
  return pagingWithinBudget(Object.fromEntries(Object.entries(series).map(([key, [name]]) =>
    [key, (last.counters[name] - first.counters[name]) / elapsedSeconds])));
}

export async function readSupabaseHostMetrics(key) {
  if (!key) throw new Error('Supabase Metrics API credentials are unavailable');
  const headers = { Authorization: 'Basic ' + Buffer.from('service_role:' + key).toString('base64') };
  const response = await fetch(endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Supabase Metrics API unavailable');
  return response.text();
}

export async function checkLivePaging(key) {
  if (!key) return false;
  const sample = async () => {
    const counters = parseHostCounters(await readSupabaseHostMetrics(key));
    return { at: performance.now(), counters };
  };
  let previous = await sample();
  if (!previous.counters) return false;
  for (let interval = 0; interval < 2; interval++) {
    await delay(30_000);
    const next = await sample();
    if (!pagingBetweenSamples(previous, next)) return false;
    previous = next;
  }
  return true;
}
