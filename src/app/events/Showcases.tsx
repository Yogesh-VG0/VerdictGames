'use client';
import {useSyncExternalStore} from 'react';
export type Showcase = {id:number; name:string; start:number; end:number|null; url:string|null; games:string[]};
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
        {!!x.games.length && <p className="mb-2">{x.games.join(' · ')}</p>}
        {x.url && <a href={x.url} rel="noreferrer" className="underline">Watch stream</a>}
      </article>)}
    </section>;
  });
}
