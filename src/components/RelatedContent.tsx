'use client';

import {useState} from 'react';
import Link from 'next/link';
import CatalogueCardArtwork from './CatalogueCardArtwork';
import {tabFor,type Relative} from '@/lib/utils/game-families';
import RowEnd from './RowEnd';

const groups=['Series','Editions','DLC and expansions'] as const;

export default function RelatedContent({cards,title}:{cards:Relative[];title:string}) {
  const [choice,choose]=useState('');
  const [all,expand]=useState(false);
  const tabs=groups.map(label=>({label,items:cards.filter(c=>tabFor(c.kind)===label)})).filter(t=>t.items.length);
  const current=tabs.find(t=>t.label===choice)??tabs[0];
  if(!current)return null;
  return <section className="my-8 border-t border-border pt-7" aria-label="Related content">
    <h2 className="text-xl font-bold">Related content</h2>
    <div className="my-4 flex flex-wrap gap-2" role="group" aria-label="Content type">
      {tabs.map(t=><button key={t.label} type="button" aria-pressed={t===current} onClick={()=>{choose(t.label);expand(false)}}
        className="min-h-11 rounded-xl border border-border bg-surface px-3 text-sm font-medium aria-pressed:border-accent aria-pressed:text-accent focus-visible:outline-accent">
        {t.label} <span className="ml-1 tabular-nums">{t.items.length}</span></button>)}
    </div>
    <ul key={current.label} className="vg-panel-grid flex snap-x gap-4 overflow-x-auto pb-3 md:grid md:grid-cols-4 lg:grid-cols-6">
      {current.items.slice(0,all ? undefined : 12).map(c=>{
        const content=<><CatalogueCardArtwork image={c.cover} title={c.name} layout="portrait" sizes="180px" />
          <div className="p-3"><span className="rounded-md bg-accent/10 px-1.5 py-1 text-xs font-medium text-accent">{c.kind}</span>
          <h3 className="mt-2 line-clamp-2 text-sm font-semibold">{c.name}</h3>
          {c.year&&<p className="mt-1 text-xs text-secondary">{c.year}</p>}</div></>;
        return <li key={c.id} className="w-40 shrink-0 snap-start overflow-hidden rounded-2xl border border-border bg-surface md:w-auto">
          {c.slug?<Link href={'/game/'+c.slug} prefetch={false} className="block h-full hover:text-accent focus-visible:outline-offset-[-3px]">{content}</Link>:content}
        </li>;
      })}
      {(all || current.items.length<=12) && <li className="contents max-md:hidden"><RowEnd count={current.items.length}
        title="Looking for more?" href={'/search?q='+encodeURIComponent(title.split(/[:–—]/)[0].trim())} label="Search this series" /></li>}
    </ul>
    {current.items.length>12 && <button type="button" aria-expanded={all} className="min-h-11 px-3 text-sm font-bold text-accent" onClick={()=>expand(!all)}>{all?'Show fewer':'Show all'}</button>}
  </section>;
}
