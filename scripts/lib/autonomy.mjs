export const actions={
  intake:'No new games in three days. Check the Upcoming admission reasons and the writer pin. Keep the hold enabled.',
  refresh:'Too few verified full refreshes in 24 hours. Check provider capacity and the latest enrichment receipt.',
  discovery:'Discovery is over 36 hours old. Check the scheduled workflow and its fallback.',
  upcoming:'Upcoming is over 18 hours old. Check the snapshot writer and RAWG access.',
  players:'Player counts are over six hours old. Check the hourly player workflow.',
  database:'The database has reached 350 MB. Review table growth before adding more data.',
  undo:'Refresh history has reached 80% of the writer limit. Check the retention job.',
  site:'Public checks are failing. Check both domains and the last verified release.',
  key:'A provider rejected authentication. Identify the provider in the maintenance summary and check its credential.',
  keepalive:'Monthly keep-alive has no successful scheduled run. Check workflow status and existing access.',
  cpu:'CPU is above budget. Check team billing, traffic by network and the most expensive route.',
  coverage:'Steam review rotation has no successful refresh in 24 hours. Check paging and transfer reservations.',
  telemetry:'The maintenance database check failed. Check access and query deadlines.',
};

export function problems(r) {
  const bad=[];
  if(!r.site) bad.push('site');
  if(r.keepalive===false) bad.push('keepalive');
  if(r.telemetry===false) bad.push('telemetry');
  else {
    if(r.key) bad.push('key');
    if(r.database>=350000000) bad.push('database');
    if(r.undo>=32000000*.8) bad.push('undo');
    if(r.refresh<Math.max(186,Math.ceil(r.games/45))) bad.push('refresh');
    for(const [key,hours] of Object.entries({intake:72,discovery:36,upcoming:18,players:6,coverage:24}))
      if(!Number.isFinite(r[key]) || r[key]<0 || r[key]>hours) bad.push(key);
  }
  if(r.billing?.high) bad.push('cpu');
  return bad;
}

export function transitions(previous,sample) {
  const bad=problems(sample);
  const held=(previous.active??[]).filter(key=>
    (key==='cpu' && !sample.billing) || (key==='keepalive' && sample.keepalive==null) ||
    (sample.telemetry===false && !['site','cpu','keepalive'].includes(key)));
  const active=[...new Set([...held,...bad.filter(key=>previous.bad?.includes(key) &&
    (key!=='cpu'||previous.active?.includes(key)||previous.billing?.at!==sample.billing?.at))])];
  return {bad,active};
}

export function forecast(start,end,days) {
  if(!(days>0)) throw Error('Need two dated samples');
  return Object.fromEntries(Object.entries(end).map(([key,value])=>{
    const change=Number.isFinite(start[key])?value-start[key]:null;
    return [key,{bytes:value,change,year:change==null?null:Math.round(value+Math.max(0,change)*365/days)}];
  }));
}