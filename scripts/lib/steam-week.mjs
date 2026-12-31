import {heldIntake} from './steam-intake-policy.mjs';

export function reviewEvidence(value){
  if(!value)return null;
  try {
    const {ready,rates}=JSON.parse(value);
    if(typeof ready!=='boolean'||!Array.isArray(rates)||rates.length>2 ||
       rates.some(r=>!Array.isArray(r)||r.length!==3||!r.every(Number.isFinite)))return null;
    return {ready,rates};
  } catch {return null;}
}

export function reviewLines(week){
  const counts={passed:0,deferred:0,failed:0,unknown:0};
  const lines=[];
  for(const day of week){
    for(const row of day.reviews??[]){
      const proof=reviewEvidence(JSON.stringify(row.evidence));
      const verdict=row.status==='success'&&row.written>0?'passed':
        row.status==='error'?'failed':row.status==='deferred'||(!row.status && proof?.ready===false)?'deferred':'unknown';
      counts[verdict]++;
      const samples=proof?.rates.map(r=>r.map(v=>v.toFixed(2)).join(' / ')).join(' • ');
      lines.push('| '+row.slot.slice(0,16).replace('T',' ')+' | '+verdict+' | '+(samples||'not measured')+' |');
    }
  }
  return ['','## Steam review rotation','',
    Object.entries(counts).map(([key,n])=>key+' '+n).join(', ')+'. Only successful nonempty writes count as passed.',
    'Each sample shows swap in / swap out / major faults per second. Limits are 61.37 / 56.61 / 39.71.',
    '', '| Slot UTC | Result | Measured rates |','|---|---|---|',...lines,
    '','## December 31 intake holds','',
    ...heldIntake.map(([rank,id,name,reason])=>'- Rank '+rank+' · '+name+' (IGDB '+id+') · '+reason)];
}