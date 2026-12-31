import {withdrawnCatalogueFallback} from '@/lib/catalogue-withdrawal-fallback';
import {getServerSupabase} from '@/lib/supabase/server';
import type {Showcase} from '@/app/events/Showcases';

let last:{items:Showcase[]; at:number}|undefined;
export async function calendarEvents(){
  if(!process.env.SUPABASE_SERVICE_ROLE_KEY)return [];
  if(last && Date.now()-last.at<300000)return last.items;
  try {
    const {data,error}=await getServerSupabase().from('discovery_snapshots').select('payload')
      .eq('kind','events').eq('source_id',0).abortSignal(AbortSignal.timeout(900)).maybeSingle();
    if(error||!data)throw Error('No snapshot');
    const items=(data.payload as unknown as {items:Showcase[]}).items;
    if(!Array.isArray(items)||!items.length)throw Error('Empty snapshot');
    const safe=items.map(item=>({...item,links:item.links?.filter(game=>game.slug===null ? !!game.image : /^[a-z0-9-]+$/.test(game.slug) && !withdrawnCatalogueFallback('/game/'+game.slug))}));
    last={items:safe,at:Date.now()};
    return safe;
  } catch {return last?.items??[];}
}
