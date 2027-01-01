'use client';

import {useState,useRef} from 'react';
import Link from 'next/link';
import CatalogueCardArtwork from './CatalogueCardArtwork';
import {tabFor,type Relative} from '@/lib/utils/game-families';
import RowEnd from './RowEnd';

const groups=['Series','Editions','DLC and expansions'] as const;

export default function RelatedContent({cards,title}:{cards:Relative[];title:string}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [selected,select]=useState<Relative>();
  const [choice,choose]=useState('');
  const [all,expand]=useState(false);
  const tabs=groups.map(label=>({label,items:cards.filter(c=>tabFor(c.kind)===label)})).filter(t=>t.items.length);
  const current=tabs.find(t=>t.label===choice)??tabs[0];
  if(!current)return null;
  const dlc=current.label===groups[2];
  const date=(card:Relative)=>card.date??(card.year?String(card.year):'');
  if(current.label==='Series'||dlc)current.items.sort((a,b)=>{
    if(!date(a)||!date(b))return Number(!date(a))-Number(!date(b));
    return date(a).localeCompare(date(b))*(dlc?-1:1);
  });
  return <section className="my-8 border-t border-border pt-7" aria-label="Related content">
    <h2 className="text-xl font-bold">Related content</h2>
    <div className="my-4 flex flex-wrap gap-2" role="group" aria-label="Content type">
      {tabs.map(t=><button key={t.label} type="button" aria-pressed={t===current} onClick={()=>{choose(t.label);expand(false)}}
        className="min-h-11 rounded-xl border border-border bg-surface px-3 text-sm font-medium aria-pressed:border-accent aria-pressed:text-accent focus-visible:outline-accent">
        {t.label===groups[2]?'Seasons & DLC':t.label} <span className="ml-1 tabular-nums">{t.items.length}</span></button>)}
    </div>
    <ul key={current.label} className="vg-panel-grid flex snap-x gap-4 overflow-x-auto pb-3 md:grid md:grid-cols-4 lg:grid-cols-6">
      {current.items.slice(0,all ? undefined : 12).map(c=>{
        const badge=/season|pack|expansion|update|remake/i.exec(c.kind)?.[0];
        const content=<><CatalogueCardArtwork image={c.cover} title={c.name} layout="portrait" sizes="180px" />
          <div className="p-3">{badge && <span className="rounded-md bg-accent/10 px-1.5 py-1 text-xs font-medium text-accent">{badge}</span>}
          <h3 className="mt-2 line-clamp-2 text-sm font-semibold">{c.name}</h3>
          {c.year&&<p className="mt-1 text-xs text-secondary">{c.year}</p>}</div></>;
        return <li key={c.id} className="w-40 shrink-0 snap-start overflow-hidden rounded-2xl border border-border bg-surface md:w-auto">
          {c.slug?<Link href={'/game/'+c.slug} prefetch={false} className="block h-full hover:text-accent focus-visible:outline-offset-[-3px]">{content}</Link>:<button type="button" aria-haspopup="dialog" className="block h-full w-full text-left hover:text-accent focus-visible:outline-offset-[-3px]" onClick={()=>{select(c);dialog.current?.showModal()}}>{content}</button>}
        </li>;
      })}
      {current.label==='Series' && (all || current.items.length<=12) && <li className="contents max-md:hidden"><RowEnd count={current.items.length}
        title="Looking for more?" href={'/search?q='+encodeURIComponent(title.split(/[:–—]/)[0].trim())} label="Search this series" /></li>}
    </ul>
    {current.items.length>12 && <button type="button" aria-expanded={all} className="min-h-11 px-3 text-sm font-bold text-accent" onClick={()=>expand(!all)}>{all?'Show fewer':'Show all'}</button>}
    <dialog ref={dialog} aria-labelledby="related-title" onClose={()=>select(undefined)}
      className="m-auto max-h-[85dvh] w-[min(92vw,28rem)] overflow-auto rounded-2xl border border-border bg-surface p-5 text-foreground backdrop:bg-black/70">
      <form method="dialog" className="flex justify-end"><button className="min-h-11 min-w-11 text-accent">Close</button></form>
      {selected && <>
        <div className="mx-auto w-36"><CatalogueCardArtwork title={selected.name} image={selected.cover} layout="portrait" sizes="144px" /></div>
        <h3 className="mt-4 text-xl font-bold" id="related-title">{selected.name}</h3>
        <p className="my-2 text-sm text-secondary">{[selected.kind==='Standalone'?'Game':selected.kind,selected.date??selected.year].filter(Boolean).join(' · ')}</p>
        {selected.summary && <p className="text-sm leading-relaxed">{selected.summary}</p>}
      </>}
    </dialog>
  </section>;
}
