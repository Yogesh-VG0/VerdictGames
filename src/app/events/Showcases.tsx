'use client';

import {useEffect,useState} from 'react';
import Link from 'next/link';
import {Radio, ExternalLink} from 'lucide-react';
import SafeImage from '@/components/ui/SafeImage';
import CatalogueCardArtwork from '@/components/CatalogueCardArtwork';
import {cardPortraits} from '@/lib/utils/artwork';

export type Showcase = {id:number; name:string; start:number; end:number|null; url:string|null;
  logo?:string; description?:string; games:string[]; links?:Array<{name:string;slug:string|null;image:string|null}>};

function countdown(ms:number) {
  const minutes=Math.ceil(ms/60000);
  return [minutes>=1440 && Math.floor(minutes/1440)+'d',minutes>=60 && Math.floor(minutes/60)%24+'h',minutes%60+'m'].filter(Boolean).join(' ');
}

function ShowcaseCard({event:x,now,local,past,first}:{first:boolean;event:Showcase;now:number;local:boolean;past:boolean}) {
  const [expanded,setExpanded]=useState(false);
  const featured=(x.links??[]).filter(game=>cardPortraits(game.image).image);
  const live=x.start<=now && !!x.end && x.end>now;
  const date=new Date(x.start);
  const time=local?date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})+' local time':date.toUTCString();
  const limit=past?3:4;
  const covers=featured.slice(0,limit);
  return <article id={'event-'+x.id} className="flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-surface">
    <div className={'relative isolate flex grow flex-col justify-end overflow-hidden bg-gradient-to-br from-indigo-950 via-slate-900 to-violet-900 text-white '+(past?'min-h-44 p-5':'min-h-60 p-6 sm:p-9')}>
      {!x.logo && !covers.length && (
        <div aria-hidden="true" className="absolute inset-0 -z-20 overflow-hidden bg-linear-to-br from-indigo-950 via-indigo-700 to-fuchsia-500">
          <div className="absolute inset-0 bg-[radial-gradient(#ffffff55_1px,transparent_1px)] bg-size-[12px_12px]" />
          {[0, 1, 2, 3].map(i => <div key={i}
            className="absolute top-1/3 aspect-square w-2/3 -translate-y-1/2 rotate-45 rounded-[28%] border-8 border-cyan-100/50"
            style={{ right: (-15 - i * 8) + '%' }} />)}
        </div>
      )}
      <div aria-hidden="true" className="absolute inset-y-0 right-0 -z-20 flex w-3/4 justify-end">
        {x.logo ? <SafeImage src={x.logo} alt="" fill sizes={past?'(max-width:640px) 70vw, 300px':'(max-width:768px) 72vw, 620px'} loading={first?'eager':'lazy'} fetchPriority={first?'high':'low'} className="object-contain object-right p-5"/> :
          covers.map(g=><div key={g.name} className="relative min-w-0 flex-1"><SafeImage src={g.image!} alt="" fill sizes="(max-width:640px) 23vw, 160px" loading="lazy" className="object-cover"/></div>)}
      </div>
      <div className="absolute inset-0 -z-10 bg-gradient-to-r from-slate-950 via-slate-950/80 to-slate-950/20"/>
      <div className="absolute inset-0 -z-10 bg-gradient-to-t from-slate-950/90 to-transparent"/>
      {!past && <span className="mb-3 inline-flex w-fit items-center gap-2 rounded-full bg-white px-3 py-1 text-sm font-bold text-slate-950">
        {live?<><Radio size={16}/>Live now</>:'Starts in '+countdown(x.start-now)}</span>}
      <h3 className={'max-w-xl text-balance font-bold leading-tight '+(past?'text-xl':'text-2xl sm:text-4xl')}>{x.name}</h3>
      <time className="mt-2 text-sm text-slate-200" dateTime={date.toISOString()}>{time}</time>
    </div>
    {(x.description || x.url || !!featured.length) && <div className="space-y-4 p-5">
      {x.description && <p className="line-clamp-3 text-sm leading-relaxed text-secondary">{x.description}</p>}
      {x.url && <a href={x.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-foreground">{past?'View stream':'Watch'}<ExternalLink size={15}/></a>}
      {featured.length>0 && <ul aria-label="Featured games" className="flex flex-wrap gap-3">
        {(expanded?featured:covers).map((g,i)=>{
          const card=<><CatalogueCardArtwork image={g.image} layout="portrait" title={g.name} sizes="(max-width:640px) 26vw, 112px"/><span className="mt-1 line-clamp-2 text-xs font-medium">{g.name}</span></>;
          return <li key={i} className="w-[calc(33.333%-0.5rem)] max-w-28">{g.slug?<Link prefetch={false} href={'/game/'+g.slug} className="block hover:text-accent">{card}</Link>:card}</li>;
        })}
      </ul>}
      {featured.length>limit&&<button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)} className="min-h-11 text-sm font-semibold text-accent">{expanded?'Show fewer':'+'+(featured.length-limit)+' more'}</button>}
    </div>}
  </article>;
}

export function Showcases({items,now}:{items:Showcase[];now:number}){
  const [clock,setClock]=useState<number>();
  useEffect(()=>{const tick=()=>setClock(Date.now());tick();const timer=setInterval(tick,30000);return ()=>clearInterval(timer);},[]);
  const at=clock??now;
  if(!items.length) return <p>No confirmed showcases are available.</p>;
  return [false,true].map(past=>{
    const group=items.filter(x=>((x.end??x.start)<=at)===past).sort((a,b)=>past?b.start-a.start:a.start-b.start);
    if(!group.length)return null;
    return <section key={String(past)} className="my-8">
      <h2 className="mb-4 text-xl font-bold">{past?'Past showcases':'Live and upcoming'}</h2>
      <div className={past?'grid gap-4 sm:grid-cols-2 xl:grid-cols-3':group.length===1?'grid':'grid gap-5 lg:grid-cols-2'}>
        {group.map((x,i)=><ShowcaseCard first={i===0&&(!past||!items.some(item=>(item.end??item.start)>at))} key={x.id} event={x} now={at} local={!!clock} past={past}/>)}
      </div>
    </section>;
  });
}
