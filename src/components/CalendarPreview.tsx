'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { CalendarPlus, ExternalLink, Radio } from 'lucide-react';
import CatalogueCardArtwork from './CatalogueCardArtwork';
import { leadSpan } from './RowEnd';
import { cn } from '@/lib/utils';
import SafeImage from './ui/SafeImage';
import Sheet from './ui/Sheet';
import type { Showcase } from '@/app/events/Showcases';

// The visitor's own time zone, without seconds.
const eventTime=(start:number)=>new Date(start).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'});
export const countLabel=(count:number,word:string)=>count+' '+word+(count===1?'':'s');

export type CalendarPreviewData = {
  title:string; date:string; image?:string|null; url?:string|null;
  description?:string; platforms?:string[]; event?:boolean; games?:Showcase['links'];
};

export function CalendarPreview({data,close}:{data:CalendarPreviewData;close:()=>void}) {
  const {title,date,image,url,description,platforms,event,games}=data;
  const official=url && (event ? /^https:\/\// : /^https:\/\/(?:store\.steampowered\.com\/app\/\d+|www\.nintendo\.com\/|store\.playstation\.com\/|www\.xbox\.com\/|store\.epicgames\.com\/)/).test(url);
  return <Sheet desktop open title={title} onClose={close}>
    <div className="space-y-4">
      {image && <div className="relative h-48 rounded-xl bg-surface-2"><SafeImage src={image} alt="" fill sizes="320px" className="object-contain"/></div>}
      <p>{date}</p>
      {!!platforms?.length && <p className="text-secondary">{platforms.join(' · ')}</p>}
      {description && <p className="whitespace-pre-line text-sm">{description}</p>}
      {!!games?.length && <div><h3 className="mb-2 text-sm font-semibold">Featured games</h3>
        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">{games.filter(game=>game.image).map((game,i)=>{
          const card=<><CatalogueCardArtwork image={game.image} layout="portrait" title={game.name} sizes="120px"/><span className="mt-1 line-clamp-2 text-xs font-medium">{game.name}</span></>;
          return <li key={i} className="min-w-0">{game.slug?<Link prefetch={false} href={'/game/'+game.slug} className="block hover:text-accent">{card}</Link>:card}</li>;
        })}</ul></div>}
      {official && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-xl bg-accent px-4 font-bold text-accent-foreground">{event?'Watch':'Official store'}</a>}
    </div>
  </Sheet>;
}

export function EventRows({items,children}:{items:Showcase[];children?:ReactNode}) {
  const [selected,select]=useState<Showcase|null>(null);
  return <>
    {children}
    {items.map(item=><button type="button" key={item.id} aria-haspopup="dialog" onClick={()=>select(item)}
      className="flex w-full items-center gap-3 border-b border-border py-3 text-left hover:bg-surface-2 sm:gap-5 sm:px-2">
      <span className="relative grid h-[85px] w-16 shrink-0 place-items-center overflow-hidden rounded-lg sm:h-[107px] sm:w-20 bg-accent/10 text-lg text-accent">
        {item.logo?<SafeImage fill className="object-contain" alt="" src={item.logo} sizes="80px"/>:item.name.slice(0,1)}
      </span>
      <span className="min-w-0 flex-1"><strong>{item.name}</strong>
        <time suppressHydrationWarning className="block text-sm text-secondary" dateTime={new Date(item.start).toISOString()}>{eventTime(item.start)}</time>
      </span><span className="rounded-md bg-accent/10 px-2 py-1 text-xs font-bold text-accent">Event</span>
    </button>)}
    {selected && <CalendarPreview close={()=>select(null)} data={{event:true,title:selected.name,date:eventTime(selected.start),image:selected.logo,url:selected.url,description:selected.description,games:selected.links}}/>}
  </>;
}

const dayPart=(start:number,options:Intl.DateTimeFormatOptions)=>new Date(start).toLocaleDateString('en-US',options);
/** "Live now", "Starts in 3 hours", "In 12 days" or "Ended". */
export function eventState(event:Pick<Showcase,'start'|'end'>,now:number):{label:string;live?:boolean;past?:boolean} {
  const end=event.end ?? event.start+2*3_600_000;
  if(now>=end)return {label:'Ended',past:true};
  if(now>=event.start)return {label:'Live now',live:true};
  const minutes=Math.ceil((event.start-now)/60_000);
  if(minutes<60)return {label:'Starts in '+minutes+' min'};
  const hours=Math.round(minutes/60);
  if(hours<24)return {label:'Starts in '+countLabel(hours,'hour')};
  const days=Math.round(hours/24);
  return {label:days===1?'Tomorrow':'In '+countLabel(days,'day')};
}
const stamp=(time:number)=>new Date(time).toISOString().replace(/[-:]|\.\d{3}/g,'');
function calendarLink({name,start,end,url}:Showcase) {
  return 'https://calendar.google.com/calendar/render?'+new URLSearchParams({action:'TEMPLATE',text:name,
    dates:stamp(start)+'/'+stamp(end ?? start+3_600_000),details:url ?? ''});
}

/** Showcases as cards. Times use the visitor's own time zone. */
export function EventCards({items,now:initialNow,heading:Heading='h3'}:{items:Showcase[];now:number;heading?:'h3'|'h4'}) {
  const [now,setNow]=useState(initialNow);
  const [selected,select]=useState<Showcase|null>(null);
  useEffect(()=>{
    const update=()=>setNow(Date.now());
    const first=requestAnimationFrame(update);
    const timer=setInterval(update,60_000);
    return ()=>{cancelAnimationFrame(first);clearInterval(timer)};
  },[]);
  const lead=leadSpan(items.length);
  return <>
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item,index)=>{
        const state=eventState(item,now);
        const wide=index===0 && Boolean(lead.card);
        const split=wide && lead.card.includes('sm:flex');
        const splitLarge=wide && !split && lead.card.includes('lg:flex');
        const stackLarge=wide && lead.card.includes('lg:block');
        const games=(item.links ?? []).filter(game=>game.image);
        const art=item.logo;
        return <li key={item.id} className={cn('min-w-0',index===0 && lead.cell)}>
          <article className={cn('group relative flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-surface hover:border-border-hover',split && 'sm:flex-row',splitLarge && 'lg:flex-row',stackLarge && 'lg:flex-col')}>
            <div className={cn('relative aspect-video shrink-0 overflow-hidden bg-gradient-to-br from-indigo-950 via-slate-900 to-violet-900',
              split && 'sm:aspect-auto sm:min-h-64 sm:w-1/2',splitLarge && 'lg:aspect-auto lg:min-h-64 lg:w-1/2',stackLarge && 'lg:aspect-video lg:min-h-0 lg:w-full')}>
              {art && <>
                <SafeImage src={art} alt="" fill sizes="60px" loading="lazy" className="scale-125 object-cover opacity-50 blur-2xl"/>
                <SafeImage src={art} alt="" fill sizes={wide?'(max-width: 1023px) 100vw, 660px':'(max-width: 639px) 100vw, (max-width: 1023px) 50vw, 440px'} loading={index?'lazy':'eager'} className="object-contain p-3"/>
              </>}
              <time suppressHydrationWarning dateTime={new Date(item.start).toISOString()} aria-hidden="true"
                className="absolute left-3 top-3 grid min-w-12 justify-items-center rounded-xl bg-white px-2 py-1 leading-none text-slate-950 shadow-lg">
                <span suppressHydrationWarning className="text-[11px] font-bold uppercase text-violet-700">{dayPart(item.start,{month:'short'})}</span>
                <span suppressHydrationWarning className="mt-0.5 text-xl font-bold tabular-nums">{dayPart(item.start,{day:'numeric'})}</span>
              </time>
              <span suppressHydrationWarning className={cn('absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold',
                state.live?'bg-red-600 text-white':'bg-black/75 text-white')}>{state.live && <Radio size={13} aria-hidden="true"/>}{state.label}</span>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
              <div>
                <Heading className={cn('font-bold leading-snug [overflow-wrap:anywhere]',wide?'text-lg sm:text-2xl':'text-base')}>{item.name}</Heading>
                <p suppressHydrationWarning className="mt-1 text-sm text-secondary">{new Date(item.start).toLocaleString('en-US',{weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'})}</p>
              </div>
              {wide && item.description && <p className="line-clamp-3 text-sm leading-relaxed text-secondary">{item.description}</p>}
              {games.length>0 && <div className="flex items-center gap-2">
                <span aria-hidden="true" className="flex -space-x-2">{games.slice(0,4).map((game,i)=><span key={i} className="relative h-12 w-9 overflow-hidden rounded-md border-2 border-surface bg-surface-2"><SafeImage src={game.image!} alt="" fill sizes="36px" loading="lazy" className="object-cover"/></span>)}</span>
                <span className="text-sm text-secondary">{countLabel(item.games?.length || games.length,'game')} shown</span>
              </div>}
              <div className="mt-auto flex flex-wrap gap-2 pt-1">
                {item.url && /^https:\/\//.test(item.url) && <a href={item.url} target="_blank" rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-foreground hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                  {state.past?'Watch again':'Watch'}<ExternalLink size={14} aria-hidden="true"/></a>}
                <button type="button" aria-haspopup="dialog" aria-label={'Details for '+item.name} onClick={()=>select(item)}
                  className="min-h-11 rounded-xl border border-border px-4 text-sm font-semibold hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">Details</button>
                {!state.past && !state.live && <a href={calendarLink(item)} target="_blank" rel="noopener noreferrer" aria-label={'Add '+item.name+' to Google Calendar'} title="Add to Google Calendar"
                  className="ml-auto grid size-11 place-items-center rounded-xl border border-border text-secondary hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"><CalendarPlus size={18} aria-hidden="true"/></a>}
              </div>
            </div>
          </article>
        </li>;
      })}
    </ul>
    {selected && <CalendarPreview close={()=>select(null)} data={{event:true,title:selected.name,date:eventTime(selected.start),image:selected.logo,url:selected.url,description:selected.description,games:selected.links}}/>}
  </>;
}
