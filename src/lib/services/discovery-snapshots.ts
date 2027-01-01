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

type Signal={themes:string[], modes:string[], similar:number[], interest:number};
export function bonus(a:Signal,b:Signal,id:number) {
  const theme = a.themes.some(t=>b.themes.includes(t));
  const mode = a.modes.some(m=>b.modes.includes(m));
  const direct = a.similar.includes(id);
  return (direct?14:0)+(theme?5:0)+(mode?2:0)+(direct||theme ? Math.min(2,Math.log10(1+b.interest)):0);
}

export async function relatedBonus(target:string,ids:string[]) {
  const scores=new Map<string,number>();
  if(!ids.length) return scores;
  try {
    const {data}=await getServerSupabase().from('discovery_snapshots')
      .select('game_id,source_id,themes:payload->themes,modes:payload->modes,similar:payload->similar,interest:payload->interest')
      .eq('kind','game').in('game_id',[target,...ids.slice(0,40)]).abortSignal(AbortSignal.timeout(800));
    const source=data?.find(x=>x.game_id===target);
    if(source) for(const row of data??[]) if(row.game_id) scores.set(row.game_id,bonus(source as unknown as Signal,row as unknown as Signal,row.source_id));
  } catch { scores.clear(); }
  return scores;
}

export async function observedTimes(id:string) {
  try {
    const {data}=await getServerSupabase().from('discovery_groups').select('payload')
      .eq('key','rating:'+id).abortSignal(AbortSignal.timeout(900)).maybeSingle();
    return data?.payload as unknown as import('./local-times').ObservedTimes | undefined;
  } catch { return undefined; }
}
