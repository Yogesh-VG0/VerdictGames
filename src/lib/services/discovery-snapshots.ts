import { getServerSupabase } from '@/lib/supabase/server';
import type { Discovery } from '@/lib/types';

export async function details(id:string, source:number) {
  try {
    const {data}=await getServerSupabase().from('discovery_snapshots').select('payload')
      .eq('kind','game').eq('game_id',id).eq('source_id',source).abortSignal(AbortSignal.timeout(900)).maybeSingle();
    const d=data?.payload as unknown as Discovery;
    if(d && [d.stores,d.modes,d.themes,d.perspectives,d.series,d.similar,d.related].every(Array.isArray)) return d;
  } catch { /* Extra details are optional. */ }
}

export type Signal={source_id?:number;game_id?:string;perspectives?:string[];themes:string[];modes:string[];similar:number[];interest:number;series?:string[]};
export function bonus(a:Signal,b:Signal,id:number) {
  const direct=a.similar.includes(id);
  const reverse=!!a.source_id && b.similar.includes(a.source_id);
  const themes=a.themes.filter(t=>t!=='Action'&&b.themes.includes(t)).length;
  const mode=a.modes.some(m=>b.modes.includes(m));
  const perspective=a.perspectives?.some(p=>b.perspectives?.includes(p));
  return (direct?120:0)+(reverse?90:0)+(perspective?9:0)+Math.min(3,themes)*6+(mode?3:0);
}

export async function relatedSignals(ids:string[]) {
  const out=new Map<string,Signal>();
  if(!ids.length)return out;
  try {
    const db=getServerSupabase();
    const signal=AbortSignal.timeout(1100);
    // Bound URL length without cutting off the final candidates.
    await Promise.all(Array.from({length:Math.ceil(ids.length/65)},async(_,i)=>{
      const {data}=await db.from('discovery_snapshots')
        .select('game_id,source_id,themes:payload->themes,modes:payload->modes,perspectives:payload->perspectives,similar:payload->similar,series:payload->series')
        .eq('kind','game').in('game_id',ids.slice(i*65,i*65+65)).abortSignal(signal);
      for(const row of data??[]) if(row.game_id&&[row.similar,row.modes,row.themes].every(Array.isArray))
        out.set(row.game_id,row as unknown as Signal);
    }));
  } catch { /* Tag evidence remains available independently. */ }
  return out;
}
