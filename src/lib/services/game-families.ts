import {getPublicSupabase} from '@/lib/supabase/public';
import { getServerSupabase } from '@/lib/supabase/server';
import { visibleCatalogueGame } from '@/lib/catalogue-withdrawal-fallback';
import { isPublicContentAllowed } from '@/lib/utils/public-safety.mjs';
import { slugify } from '@/lib/utils/slugify';
import type { Relative } from '@/lib/utils/game-families';

type Family = {source:number;direct:[number,string][];series:string[]};
export async function relatives(id:string): Promise<Relative[]> {

  if(process.env.VERDICT_RELATED_CONTENT==='off')return [];
  const signal=AbortSignal.timeout(1800);
  {
    const db=getServerSupabase();
    const {data,error}=await db.from('discovery_groups').select('payload').eq('key','family:'+id).abortSignal(signal).maybeSingle();
    if(error) throw error;
    const root=data?.payload as unknown as Family;
    if(!root?.source)return [];
    const kinds=new Map(root.direct);
    if(root.series.length){
      const sets=await db.from('discovery_groups').select('payload').in('key',root.series).abortSignal(signal);
      if(sets.error) throw sets.error;
      for(const set of sets.data??[])for(const member of (set.payload as {members:number[]}).members)
        if(!kinds.has(member))kinds.set(member,'');
    }
    kinds.delete(root.source);
    const ids=[...kinds.keys()].slice(0,150);
    if(!ids.length)return [];
    const [cards,local]=await Promise.all([
      db.from('discovery_groups').select('payload').in('key',ids.map(i=>'member:'+i)).abortSignal(signal),
      db.from('games').select('id,igdb_id,slug,title,is_adult,is_provisional,tags,genres,cover_image').in('igdb_id',[root.source,...ids]).abortSignal(signal)
    ]);
    if(cards.error||local.error) throw new Error('Family data unavailable');
    if(!local.data?.some(g=>g.id===id&&g.igdb_id===root.source))return [];
    const index=new Map((cards.data??[]).map(c=>{const card=c.payload as unknown as Relative;return [card.id,card]}));
    const result:Relative[]=[];
    const seen=new Set([local.data.find(g=>g.id===id)!.title.trim().toLowerCase()]);
    for(const source of ids){
      const card=index.get(source);
      if(!card?.name||!isPublicContentAllowed(card)||!visibleCatalogueGame({slug:slugify(card.name)}))continue;
      const matches=local.data.filter(g=>g.igdb_id===source);
      if(matches.length>1||matches.some(g=>!visibleCatalogueGame(g)||!isPublicContentAllowed(g)||g.is_provisional))continue;
      const key=card.name.trim().toLowerCase();
      if(seen.has(key))continue;
      seen.add(key);
      if (/\bmods?\b|companion/i.test(card.kind)) continue;
      const kind=/update|bundle/i.test(card.kind) ? card.kind : kinds.get(source)||card.kind;
      const cover=card.cover?'https://images.igdb.com/igdb/image/upload/t_cover_big/'+card.cover+'.jpg':matches[0]?.cover_image??null;
      result.push({...card,kind:kind==='Main Game'?'Standalone':kind,cover,slug:matches[0]?.slug});
    }
    return result;
  }
}

// Only anonymous, unowned editorial lists can enter shared response caches.
export async function editorialLists(id:string) {
  const {data,error}=await getPublicSupabase().from('lists')
    .select('slug,title,list_items!inner(game_id)').eq('list_items.game_id',id)
    .eq('is_public',true).eq('is_system_managed',true).is('owner_id',null)
    .order('slug').limit(3).abortSignal(AbortSignal.timeout(850));
  if(error)throw error;
  return (data??[]).map(({slug,title})=>({slug,title}));
}
