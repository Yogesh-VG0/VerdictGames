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
  if (!response.ok) throw Object.assign(new Error('Supabase Metrics API unavailable'),{status:response.status});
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


export function reviewSample(text,now) {
  const times=[...text.matchAll(/^node_time_seconds(?:\{[^}]*\})?\s+([0-9.eE+-]+)(?:\s+\d+)?\s*$/gm)];
  const at=Number(times[0]?.[1])*1000;
  const counters=parseHostCounters(text);
  if(times.length!==1 || !Number.isFinite(at) || !counters)throw Error('invalid-sample');
  if(now-at>90000 || at>now+2000) throw Error('stale-clock');
  // Numeric host gauges only. Never log the raw response, labels, addresses,
  // query strings or credentials. Missing optional metrics grant no credit.
  const gauges=new Map();
  for(const m of text.matchAll(/^(node_memory_(?:MemAvailable|MemTotal|SwapFree|SwapTotal)_bytes|node_pressure_memory_stalled_seconds_total)(?:\{[^}]*\})?\s+([0-9.eE+-]+)(?:\s+\d+)?\s*$/gm)){
    const value=Number(m[2]);
    gauges.set(m[1],gauges.has(m[1])||!Number.isFinite(value)||value<0?null:value);
  }
  // Only the catalogue database. Duplicate series or resets mean unknown.
  for(const m of text.matchAll(/^pg_stat_database_(blks_read|blks_hit|temp_bytes|tup_returned|tup_fetched|tup_inserted|tup_updated|tup_deleted|numbackends)\{([^}]*)\}\s+([0-9.eE+-]+)(?:\s+\d+)?\s*$/gm)){
    if(!/(?:^|,)\s*datname="postgres"(?:,|$)/.test(m[2]))continue;
    const value=Number(m[3]);
    gauges.set(m[1],gauges.has(m[1])||!Number.isSafeInteger(value)||value<0?null:value);
  }
  return {at,counters,gauges};
}

// Supabase can serve the same collector snapshot to successive HTTP calls.
// Two consecutive source intervals must each fit every existing rate ceiling.
// One transient spike gets a bounded opportunity to cool off, with no SQL work
// while the host is busy. Repeated pressure and counter resets still defer.
export async function reviewPaging(key,{read=readSupabaseHostMetrics,now=Date.now,sleep=delay,log=console.log,observe=()=>{}}={}) {
  if(!key){log('Steam paging unavailable: missing metrics credential');return false;}
  let prior,intervals=0,spikes=0;
  for(let attempt=0;attempt<6;attempt++){
    if(attempt)await sleep(31000);
    let current;
    try { current=reviewSample(await read(key),now()); }
    catch(error){
      const reason=['stale-clock','invalid-sample'].includes(error?.message)?error.message:
        ['TimeoutError','AbortError'].includes(error?.name)?'timeout':
        Number.isInteger(error?.status)?'HTTP '+error.status:'metrics-request-failed';
      log('Steam paging unavailable: '+reason);
      return false;
    }
    if(prior){
      const seconds=(current.at-prior.at)/1000;
      if(!seconds){log('Steam paging: repeated collector timestamp, no credit');continue;}
      if(seconds<25 || seconds>90){log('Steam paging unavailable: invalid collector interval');return false;}
      const rates=Object.fromEntries(Object.entries(series).map(([key,[name]])=>
        [key,(current.counters[name]-prior.counters[name])/seconds]));
      const ok=pagingWithinBudget(rates);
      observe(rates);
      const percent=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&a>=0&&b>0&&a<=b?Number((100*a/b).toFixed(2)):null;
      const memory=key=>current.gauges.get('node_memory_'+key+'_bytes');
      const stalls='node_pressure_memory_stalled_seconds_total';
      const before=prior.gauges.get(stalls),after=current.gauges.get(stalls);
      const rate=name=>{
        const start=prior.gauges.get(name),end=current.gauges.get(name);
        return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&end>=start
          ? Number(((end-start)/seconds).toFixed(2)):null;
      };
      const database=Object.fromEntries(['blks_read','blks_hit','temp_bytes','tup_returned','tup_fetched',
        'tup_inserted','tup_updated','tup_deleted'].map(key=>[key,rate(key)]));
      const context={dbPerSecond:database,backends:current.gauges.get('numbackends')??null,endUTC:new Date(current.at).toISOString(),availablePct:percent(memory('MemAvailable'),memory('MemTotal')),
        swapFreePct:percent(memory('SwapFree'),memory('SwapTotal')),
        stalledPct:Number.isFinite(before)&&Number.isFinite(after)?percent(after-before,seconds):null};
      log(JSON.stringify({check:'Steam paging',seconds,rates,context,limits:Object.fromEntries(
        Object.entries(series).map(([key,[,limit]])=>[key,limit])),ok}));
      if(!ok){
        if(Object.values(rates).some(rate=>rate<0) || ++spikes>1 || attempt>3)return false;
        intervals=0;
      } else if(++intervals===2)return true;
    }
    prior=current;
  }
  log('Steam paging unavailable: insufficient distinct samples');
  return false;
}
