'use client';

import { useState, type ReactNode } from 'react';
import SafeImage from './ui/SafeImage';
import Sheet from './ui/Sheet';
import type { Showcase } from '@/app/events/Showcases';

export type CalendarPreviewData = {
  title:string; date:string; image?:string|null; url?:string|null;
  description?:string; platforms?:string[]; event?:boolean;
};

export function CalendarPreview({data,close}:{data:CalendarPreviewData;close:()=>void}) {
  const {title,date,image,url,description,platforms,event}=data;
  const official=url && (event ? /^https:\/\// : /^https:\/\/(?:store\.steampowered\.com\/app\/\d+|www\.nintendo\.com\/|store\.playstation\.com\/|www\.xbox\.com\/|store\.epicgames\.com\/)/).test(url);
  return <Sheet desktop open title={title} onClose={close}>
    <div className="space-y-4">
      {image && <div className="relative h-48 rounded-xl bg-surface-2"><SafeImage src={image} alt="" fill sizes="320px" className="object-contain"/></div>}
      <p>{date}</p>
      {!!platforms?.length && <p className="text-secondary">{platforms.join(' · ')}</p>}
      {description && <p className="whitespace-pre-line text-sm">{description}</p>}
      {official && <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-xl bg-accent px-4 font-bold text-accent-foreground">{event?'Watch':'Official store'}</a>}
    </div>
  </Sheet>;
}

export function EventRows({items,children}:{items:Showcase[];children?:ReactNode}) {
  const [selected,select]=useState<Showcase|null>(null);
  return <>
    {children}
    {items.map(item=><button type="button" key={item.id} aria-haspopup="dialog" onClick={()=>select(item)}
      className="flex min-h-20 w-full items-center gap-3 rounded-xl border-b border-border p-3 text-left hover:bg-surface-2">
      <span className="relative grid h-16 w-12 shrink-0 place-items-center rounded-lg bg-accent/10 text-lg text-accent">
        {item.logo?<SafeImage fill className="object-contain" alt="" src={item.logo} sizes="48px"/>:item.name.slice(0,1)}
      </span>
      <span className="min-w-0 flex-1"><strong>{item.name}</strong>
        <time suppressHydrationWarning className="block text-sm text-secondary" dateTime={new Date(item.start).toISOString()}>{new Date(item.start).toLocaleString()}</time>
      </span><span className="rounded-md bg-accent/10 px-2 py-1 text-xs font-bold text-accent">Event</span>
    </button>)}
    {selected && <CalendarPreview close={()=>select(null)} data={{event:true,title:selected.name,date:new Date(selected.start).toLocaleString(),image:selected.logo,url:selected.url,description:selected.description}}/>}
  </>;
}