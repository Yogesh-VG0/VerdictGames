// Account-wide quota and exact-script CPU from one read-only Analytics query.
// Historical buckets are only a preflight. Never pass them off as live samples.
const bucket = 300000;
const ledger = 'verdictgames-withdrawal-ledger-rehearsal';
const pilot = 'verdictgames-catalogue-pilot';
const iso = ms => new Date(ms).toISOString().replace('.000Z','Z');
const count = n => Number.isSafeInteger(n) && n >= 0;

export function pilotPressure({ledgerP99Us, pilotP99Us, requests, rowsRead}, live = true) {
  const readings = live ? [ledgerP99Us,pilotP99Us] : [ledgerP99Us];
  if (!readings.every(n => Number.isFinite(n) && n > 0 && n <= 6000)) return 'cpu';
  if (!count(requests) || !count(rowsRead) || requests >= 70000 || rowsRead >= 3500000) return 'budget';
  return null;
}

function single(rows) {
  if (!Array.isArray(rows) || rows.length !== 1) throw Error('Missing or ambiguous telemetry');
  return rows[0];
}

function cpu(row) {
  const {requests,errors} = row.sum;
  const p99 = row.quantiles.cpuTimeP99;
  if (!count(requests) || !requests || !count(errors) || errors>requests || !Number.isFinite(p99) || p99<=0)
    throw Error('Invalid Worker telemetry');
  return {requests,errors,p99};
}

// The supervisor owns this adapter. The control checks cannot substitute
// historical traffic, CPU or errors for the independent live read.
export function pilotObserver(identity, receipt, controls, send = fetch, clock = Date.now) {
  const {startsAt, endsAt} = receipt;
  if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt) ||
      startsAt>=endsAt || endsAt-startsAt>900000) throw Error('Invalid pilot interval');
  const {account, token} = identity;
  return async signal=>{
    if (clock()<startsAt || clock()>=endsAt) throw Error('Inactive pilot');
    const [state, metrics] = await Promise.all([
      controls(signal),
      readPilotTelemetry({account,token,startsAt,signal},send,clock),
    ]);
    if (!Number.isSafeInteger(state.at) || state.at<startsAt || state.at>clock() ||
        !count(state.errors) || clock()>=endsAt) throw Error('Invalid control observation');
    return {...state,...metrics,at:Math.min(state.at,metrics.at),errors:state.errors+metrics.errors};
  };
}

export async function readPilotTelemetry({account, token, startsAt, signal}, send = fetch, clock = Date.now) {
  if (typeof account !== 'string' || !/^[a-f0-9]{32}$/.test(account) ||
      typeof token !== 'string' || !token || /\s/.test(token))
    throw Error('Missing scoped analytics identity');
  const now = clock();
  if (!Number.isSafeInteger(now)) throw Error('Invalid telemetry clock');
  const live = startsAt !== undefined;
  const end = live ? Math.floor(now/1000)*1000 : Math.floor(now/bucket)*bucket;
  if (live && (!Number.isSafeInteger(startsAt) || startsAt >= end || now-startsAt >= 900000))
    throw Error('Outside observation window');
  const start = live ? Math.ceil(Math.max(startsAt,now-30000)/1000)*1000 : end-6*bucket;
  if (start>=end) throw Error('No complete observation second');
  const day = iso(now).slice(0,10);
  const worker = name => `workersInvocationsAdaptive(limit:7,filter:{scriptName:"${name}",datetime_geq:"${iso(start)}",datetime_lt:"${iso(end)}"}){
    ${live ? '' : 'dimensions{datetimeFiveMinutes}'} quantiles{cpuTimeP99} sum{requests errors}}`;
  const query = `query {viewer {accounts(filter:{accountTag:"${account}"}){
    ledger:${worker(ledger)}
    ${live ? 'pilot:'+worker(pilot) : ''}
    traffic:workersInvocationsAdaptive(limit:1,filter:{date:"${day}"}){sum{requests errors}}
    db:d1AnalyticsAdaptiveGroups(limit:1,filter:{date:"${day}"}){sum{rowsRead}}
  }}}`;
  const response = await send('https://api.cloudflare.com/client/v4/graphql', {
    method:'POST', redirect:'error', cache:'no-store', credentials:'omit',
    signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(4500)]) : AbortSignal.timeout(4500),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({query}),
  });
  if (response.status !== 200) throw Error('Telemetry request failed');
  const body = await response.json();
  if (body.errors != null && (!Array.isArray(body.errors) || body.errors.length)) throw Error('Partial telemetry');
  const data = single(body.data.viewer.accounts);
  const traffic = single(data.traffic).sum;
  const rowsRead = single(data.db).sum.rowsRead;
  if (!count(rowsRead) || !count(traffic.requests) || !count(traffic.errors) || traffic.errors>traffic.requests)
    throw Error('Invalid account telemetry');
  const received = clock();
  if (!Number.isSafeInteger(received) || received < now || received-now>5000 || iso(received).slice(0,10)!==day)
    throw Error('Stale account telemetry');
  const usage = {requests:traffic.requests,rowsRead};
  if (live) {
    const a=cpu(single(data.ledger)), b=cpu(single(data.pilot));
    return {...usage, at:end, ledgerP99Us:a.p99, pilotP99Us:b.p99, errors:a.errors+b.errors};
  }
  if (!Array.isArray(data.ledger) || data.ledger.length!==6) throw Error('Incomplete ledger intervals');
  const intervals = data.ledger.map(row=>({at:Date.parse(row.dimensions.datetimeFiveMinutes),...cpu(row)}))
    .sort((a,b)=>a.at-b.at);
  if (intervals.some((row,i)=>row.at!==start+i*bucket)) throw Error('Ledger interval drift');
  const ledgerP99Us=Math.max(...intervals.map(row=>row.p99));
  const hold=intervals.some(row=>row.errors) ? 'unhealthy' : pilotPressure({...usage,ledgerP99Us},false);
  return {day,start,end,intervals,ledgerP99Us,...usage,accountErrors:traffic.errors,hold};
}
