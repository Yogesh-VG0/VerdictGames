import { getServerSupabase } from '@/lib/supabase/server';
import fallback from '../utils/chart-types.mjs';

const modeNames: Record<string,string> = {'Co-operative':'co-op',Multiplayer:'multiplayer','Massively Multiplayer Online (MMO)':'multiplayer','Battle Royale':'multiplayer'};
export type SavedModes = Map<string,{providerId:number;modes:string[]}>;

// Game modes come from the same saved IGDB details as the chart types. A
// failed read leaves the reviewed modes in place and never blocks the index.
export async function savedModes():Promise<SavedModes> {
  const found:SavedModes = new Map();
  try {
    const signal = AbortSignal.timeout(8000);
    for (let after = 0;;) {
      const {data,error} = await getServerSupabase().from('discovery_snapshots').select('game_id,source_id,modes:payload->modes')
        .eq('kind','game').gt('source_id',after).order('source_id').limit(1000).abortSignal(signal);
      if (error) throw error;
      for (const row of (data ?? []) as {game_id:string|null;source_id:number;modes:unknown}[]) {
        const modes = Array.isArray(row.modes) ? [...new Set(row.modes.flatMap(name => modeNames[String(name)] ?? []))] : [];
        if (row.game_id && modes.length) found.set(row.game_id,{providerId:row.source_id,modes});
        after = row.source_id;
      }
      if (!data || data.length < 1000) return found;
    }
  } catch {
    return new Map();
  }
}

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
