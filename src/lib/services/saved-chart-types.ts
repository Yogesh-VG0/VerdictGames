import { getServerSupabase } from '@/lib/supabase/server';
import fallback from '../utils/chart-types.mjs';

type Types = Map<string, {source:number; type:string}>;
let recent: {until:number; types:Types} | undefined;

// Only called when rebuilding public results. Include main-game corrections
// for fallback IDs so a verified reclassification can restore eligibility.
export async function savedChartTypes():Promise<Types> {
  if (recent && recent.until > Date.now()) return recent.types;
  try {
    const ids = fallback.map(row => row[1]).join(',');
    const {data,error,count} = await getServerSupabase().from('discovery_snapshots')
      .select('game_id,source_id,type:payload->>type',{count:'exact'}).eq('kind','game')
      .or('payload->>type.neq.Main Game,source_id.in('+ids+')')
      .limit(1000).abortSignal(AbortSignal.timeout(1500));
    if (error || !data || !count || count !== data.length) throw Error('Incomplete chart types');
    const types:Types = new Map();
    for (const row of data) {
      if (row.game_id && typeof row.type === 'string' && row.type && row.source_id > 0)
        types.set(row.game_id, {source:row.source_id,type:row.type});
    }
    recent = {until:Date.now()+3600000,types};
    return types;
  } catch {
    return recent?.types ?? new Map();
  }
}
