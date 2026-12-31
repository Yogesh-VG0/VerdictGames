import Link from 'next/link';
import {ExploreHeader,ExploreSidebar} from '@/components/ExploreNavigation';
import GameCard from '@/components/GameCard';
import {getServerSupabase} from '@/lib/supabase/server';
import {getPublicSupabase} from '@/lib/supabase/public';
import {REVIEWED_CARD_COLUMNS_WITH_DESC} from '@/lib/db/columns';
import {mapGameRow} from '@/lib/db/mappers';
import type {GameRow} from '@/lib/supabase/types';
import {visibleCatalogueGame} from '@/lib/catalogue-withdrawal-fallback';
import {isPublicSafeGame} from '@/lib/utils/publicSafety';
import {isPrimaryDiscoveryGame} from '@/lib/utils/discovery';

const options = [
  ['themes','Theme',['Action','Fantasy','Science fiction','Comedy','Horror','Open world','Historical','Survival']],
  ['modes','Mode',['Single player','Multiplayer','Co-operative','Split screen','Massively Multiplayer Online (MMO)','Battle Royale']],
  ['perspectives','Perspective',['Third person','Bird view / Isometric','Side view','First person','Text','Virtual Reality']],
  ['type','Game type',['Main Game','Remake','Remaster','Port']],
] as const;
const pageSize=20;

async function load(features:Record<string,string|string[]>,page:number){
  const offset=(page-1)*pageSize;
  const {data,error}=await getServerSupabase().from('discovery_snapshots')
    .select('source_id,game_id').eq('kind','game').contains('payload',features)
    .in('payload->>type',['Main Game','Remake','Remaster','Port'])
    .order('source_id').range(offset,offset+pageSize).abortSignal(AbortSignal.timeout(2200));
  if(error||!data) throw Error('Feature list unavailable');
  const ids=data.slice(0,pageSize).map(x=>x.game_id).filter((id):id is string=>!!id);
  if(!ids.length)return {items:[],more:false};
  const result=await getPublicSupabase().from('games').select(REVIEWED_CARD_COLUMNS_WITH_DESC)
    .in('id',ids).eq('is_adult',false).eq('is_provisional',false).abortSignal(AbortSignal.timeout(1800));
  if(result.error)throw Error('Catalogue unavailable');
  const rows=result.data as unknown as GameRow[];
  const items=data.slice(0,pageSize).flatMap(x=>{
    const row=rows.find(g=>g.id===x.game_id&&g.igdb_id===x.source_id);
    return row&&visibleCatalogueGame(row)&&isPublicSafeGame(row)&&isPrimaryDiscoveryGame(row)
      && !/^(closed|cancelled|delisted|shutdown|discontinued)$/i.test(row.release_status??'')?[mapGameRow(row)]:[];
  });
  return {items,more:data.length>pageSize};
}

export default async function FeatureCollection({params}:{params:Record<string,string|string[]|undefined>}){
  const query=new URLSearchParams({collection:'features'});
  const features:Record<string,string|string[]>={};
  for(const [key,,values] of options){
    const value=values.find(v=>v===params[key]);
    if(value){query.set(key,value);features[key]=key==='type'?value:[value];}
  }
  const page=typeof params.page==='string'&&/^[1-9]\d{0,2}$/.test(params.page)?Number(params.page):1;
  const href=(n:number)=>'/explore?'+query+'&page='+n;
  const result=await load(features,page).catch(()=>null);
  return <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-4 sm:px-6">
    <ExploreHeader title="Game features" description="Explore verified games by theme, mode, perspective and game type." platform="" activeHref={href(page)}/>
    <div className="discovery-layout explore-wide">
      <ExploreSidebar platform="" activeHref={href(page)}/>
      <div className="explore-content min-w-0 space-y-6">
        <form action="/explore" method="get" className="grid grid-cols-2 gap-3 xl:grid-cols-5">
          <input type="hidden" name="collection" value="features"/>
          {options.map(([key,label,values])=><label key={key} className="min-w-0 text-sm font-medium">{label}
            <select name={key} defaultValue={query.get(key)??''} className="mt-1 block min-h-11 w-full rounded-lg border border-control-border bg-surface px-2">
              <option value="">All</option>{values.map(v=><option key={v}>{v}</option>)}
            </select>
          </label>)}
          <button className="col-span-2 min-h-11 self-end rounded-lg bg-accent font-semibold text-black xl:col-span-1">Apply filters</button>
        </form>
        {!result?<p role="alert">Game features are temporarily unavailable. Please try again.</p>:!result.items.length?
          <p>No matching games on this page. <Link prefetch={false} className="underline" href="/explore?collection=features">Reset filters</Link></p>:
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">{result.items.map(game=><GameCard key={game.id} game={game}/>)}</div>}
        <nav aria-label="Feature pages" className="flex justify-center gap-5">
          {page>1&&<Link prefetch={false} className="underline" href={href(page-1)}>Previous</Link>}
          <span>Page {page}</span>
          {result?.more&&<Link prefetch={false} className="underline" href={href(page+1)}>Next</Link>}
        </nav>
      </div>
    </div>
  </div>;
}
