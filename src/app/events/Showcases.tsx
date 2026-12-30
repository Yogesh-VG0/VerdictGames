'use client';
import {useSyncExternalStore} from 'react';
import Link from 'next/link';
import CatalogueCardArtwork from '@/components/CatalogueCardArtwork';
import {cardPortraits} from '@/lib/utils/artwork';
export type Showcase = {id:number; name:string; start:number; end:number|null; url:string|null; games:string[]; links?:Array<{name:string;slug:string;image:string|null}>};
const subscribe=()=>()=>{};
export function Showcases({items,now}:{items:Showcase[];now:number}){
  const local=useSyncExternalStore(subscribe,()=>true,()=>false);
  if(!items.length) return <p>No confirmed showcases are available.</p>;
  return [true,false].map(upcoming=>{
    const group=items.filter(x=>((x.end??x.start)>=now)===upcoming).sort((a,b)=>upcoming?a.start-b.start:b.start-a.start);
    if(!group.length) return null;
    return <section key={String(upcoming)} className="my-8">
      <h2 className="text-2xl font-bold">{upcoming?'Live and upcoming':'Past showcases'}</h2>
      {group.map(x=><article key={x.id} className="my-5 border-t border-border py-5">
        <time dateTime={new Date(x.start).toISOString()} className="text-secondary">{local?new Date(x.start).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})+' local time':new Date(x.start).toUTCString()}</time>
        <h3 className="my-2 text-xl font-semibold">{x.name}</h3>
        {!!x.games.length && <ul className="my-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{x.games.map(name=>{
          const game=x.links?.find(g=>g.name===name);
          return <li key={name}>{game ? <Link href={'/game/'+game.slug} prefetch={false} className="flex items-center gap-3 hover:underline">
            <span className="block w-14 shrink-0 overflow-hidden rounded"><CatalogueCardArtwork {...cardPortraits(game.image)} title={name} sizes="56px" layout="portrait"/></span>
            {name}</Link> : name}</li>;
        })}</ul>}
        {x.url && <a href={x.url} rel="noreferrer" className="underline">Watch stream</a>}
      </article>)}
    </section>;
  });
}
