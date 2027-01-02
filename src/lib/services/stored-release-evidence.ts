import {getServerSupabase} from '@/lib/supabase/server';
import {selectIgdbTiming, type ReleaseTiming} from '@/lib/utils/release-timing';
type Identity={id?:string;igdbId?:number|null};
type Dates=Parameters<typeof selectIgdbTiming>[0];

// Both game ID and current provider ownership must agree. A title alone cannot
// decide between a base game, remaster, port and special edition.
export async function storedReleaseEvidence(games:Identity[],onIncomplete?:()=>void) {
 const keys=new Map<string,number>();
 const dates=new Map<string,Dates>();
 for(const g of games)if(g.id&&Number.isSafeInteger(g.igdbId)&&Number(g.igdbId)>0)keys.set(g.id,Number(g.igdbId));
 if(keys.size>100)onIncomplete?.();
 if(keys.size&&keys.size<=100){
  try{
   const {data,error}=await getServerSupabase().from('game_sources')
    .select('game_id, source_game_id, provider_id:raw_data->id, release_dates:raw_data->release_dates')
    .eq('source_name','igdb').in('game_id',[...keys.keys()]).abortSignal(AbortSignal.timeout(900));
   if(error||!data)throw Error('unavailable');
   const seen=new Set<string>();
   for(const row of data){
    const id=row.game_id;
    if(!id||!keys.has(id))continue;
    if(seen.has(id)){dates.delete(id);continue;}
    seen.add(id);
    if(String(keys.get(id))!==row.source_game_id||row.provider_id!==keys.get(id)||!Array.isArray(row.release_dates))continue;
    dates.set(id,row.release_dates as Dates);
   }
  }catch{dates.clear();onIncomplete?.();}
 }
 return (game:Identity,date?:string|null):ReleaseTiming|undefined=>{
  if(!game.id||keys.get(game.id)!==game.igdbId)return;
  const entries=dates.get(game.id);
  if(!entries)return;
  try{return selectIgdbTiming(entries,date);}catch{return;}
 };
}