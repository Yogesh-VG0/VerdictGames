import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const units = {
  fluid_cpu_duration:'hours', fast_origin_transfer:'GB', edge_requests:'requests',
  fluid_duration:'GB Hrs', function_invocations:'invocations', fast_data_transfer:'GB',
};
export const vercelMeters = Object.keys(units);
const day = 86400000;
const iso = ms => new Date(ms).toISOString().replace('.000Z','Z');

export function billingReceipts(month, lastDay, end) {
  function validate(result, days) {
    if (!Array.isArray(result?.allowances) || Date.parse(result.period?.from)!==end-days*day ||
        Math.abs(Date.parse(result.period?.to)-end)>1000 || !Number.isFinite(Date.parse(result.period?.to)))
      throw Error('Billing period not verified');
    return Object.fromEntries(vercelMeters.map(metric => {
      const rows=result.allowances.filter(r=>r.metric===metric);
      const row=rows[0];
      if(rows.length!==1 || row.unit!==units[metric] || !Number.isFinite(row.used) || row.used<0 ||
         row.period!=='rolling_30_days' || !(row.limit>0)) throw Error('Billing allowance not verified');
      return [metric,row];
    }));
  }
  const total=validate(month,30), daily=validate(lastDay,1);
  return Object.fromEntries(vercelMeters.map(metric=>{
    const {used,limit}=total[metric];
    if (daily[metric].limit!==limit || daily[metric].used>used) throw Error('Inconsistent allowances');
    return [metric,{at:iso(end),used,limit,perDay:daily[metric].used}];
  }));
}

// Read only closed hours, withholding rolloff credit unless verified.
export async function readTeamUsage(token, now=Date.now()) {
  const end=Math.floor((now-1800000)/3600000)*3600000;
  const usage=async days=>{
    const args=['billing','usage','--json','--scope','verdict-games-team','--since',iso(end-days*day),
      '--until',iso(end-1000),'--token',token];
    const {stdout}=await promisify(execFile)('vercel',args,{timeout:25000,maxBuffer:524288,
      env:{PATH:process.env.PATH,HOME:process.env.HOME,VERCEL_TELEMETRY_DISABLED:'1',CI:'true'}});
    return JSON.parse(stdout);
  };
  return billingReceipts(await usage(30),await usage(1),end);
}
