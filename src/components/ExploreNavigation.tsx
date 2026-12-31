'use client';

import Link from 'next/link';
import { useCallback, useState, useRef } from 'react';
import GradientText from './ui/GradientText';
import { ChevronDown, LayoutGrid, Swords, Compass, Crosshair, Car, Volleyball, Puzzle, Gamepad2, WandSparkles, Castle, Joystick, Target, Footprints, SlidersHorizontal, CalendarDays, CalendarRange, Heart, Trophy, Sparkles, Shapes, TrendingUp, Users, Clock, Gem, MessagesSquare, Star, Medal, Check } from 'lucide-react';
import type { RawgListType } from '@/lib/api';
import { discoveryGroups, discoveryLink } from '@/lib/utils/explore-filters';
import Sheet from '@/components/ui/Sheet';
import { EXPLORE_GENRES } from '@/lib/utils/explore-filters';
import { cn } from '@/lib/utils';

export const TABS = [
  { id: "best-of-year" as RawgListType, label: "Most Anticipated" },
  { id: "popular-in-year" as RawgListType, label: 'Best of the Year' },
  { id: "all-time" as RawgListType, label: "All-Time Top 250" },
  { id: "recent" as RawgListType, label: "Hot New Releases" },
  { id: "genre" as RawgListType, label: "By Genre" },
] as const;

type Scope = {
  platform: string; activeTab?: RawgListType; sort?: string; activity?: string;
  activeHref?: string; scopedHref?: (href: string) => string;
};

type CollectionGroup = {
  title: string;
  links: { label: string; href: string; active: boolean; platform?: string; selected?: boolean }[];
};

function collectionGroups({ platform, activeTab, sort, activity, activeHref = '/explore', scopedHref = href => href }: Scope) {
  const charts = process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1';

  const chartLinks = discoveryGroups({ platform }, charts).flatMap(group => group.links).map(({ label, href }) => {
    const target = new URLSearchParams(href.split('?')[1]);
    const active = !activeTab && !!sort && target.get('sort') === sort &&
      (sort !== 'trending' || (target.get('activity') ?? 'rising') === activity);
    return { label, href: active ? activeHref : scopedHref(href), active };
  });
  // Secondary Steam activity filters all belong to the Trending Up collection.
  if (sort === 'trending' && activity && !['popular', 'rising'].includes(activity)) {
    const current = chartLinks.find(link => link.label === 'Trending Up');
    if (current) current.active = true;
  }
  const confirmed = activeTab === 'best-of-year' && sort === 'confirmed';
  const tabs = TABS.map(tab => {
    const active = activeTab === tab.id && !confirmed;
    const href = '/explore?type=' + tab.id;
    return { label: tab.label, href: active ? activeHref : discoveryLink(href, platform), active };
  });
  const byLabel = (labels:string[]) => [...tabs,...chartLinks].filter(item=>labels.includes(item.label));
  const groups: CollectionGroup[] = [
    {title:'Popular', links:byLabel(['Most Played','Trending Up','Most Reviewed'])},
    {title:'Top Rated', links:byLabel(['Verdict Picks','All-Time Top 250','Highest Rated','Hidden Gems','Best of the Year'])},
    {title:'Releases', links:[
      ...byLabel(['Most Anticipated','Hot New Releases','Upcoming by date']),
      {label:'Popular Coming Soon',href:confirmed?activeHref:discoveryLink('/explore?type=best-of-year&sort=confirmed',platform),active:confirmed},
    ]},
    {title:'Genres', links:Object.entries(EXPLORE_GENRES).map(([slug, label]) => {
      const active = activeTab === 'genre' && (new URLSearchParams(activeHref.split('?')[1]).get('genre') || 'action') === slug;
      return { label, href: active ? activeHref : discoveryLink('/explore?type=genre&genre=' + slug, platform), active };
    })},
    {title:'More', links:[
      {label:'Game features',href:'/explore?collection=features',active:activeHref.includes('collection=features')},
    ]},
  ];
  if (charts && ['Android','iOS'].includes(platform)) {
    for(const link of discoveryGroups({platform:''},true).flatMap(g=>g.links)){
      if(['Highest Rated','Hidden Gems','Most Reviewed'].includes(link.label) && !groups.some(g=>g.links.some(x=>x.label===link.label)))
        groups[link.label==='Most Reviewed'?0:1].links.push({...link,active:false});
    }
  }
  return groups.filter(group=>group.links.length);
}

const genres: Record<string, [typeof Heart, string]> = {
  RPG: [WandSparkles, '#a78bfa'], Action: [Swords, '#fb7185'], Adventure: [Compass, '#34d399'],
  Shooter: [Crosshair, '#fb923c'], Strategy: [Castle, '#60a5fa'], Simulation: [Joystick, '#22d3ee'],
  Puzzle: [Puzzle, '#facc15'], Racing: [Car, '#f87171'], Sports: [Volleyball, '#a3e635'],
  Fighting: [Target, '#f472b6'], Platformer: [Footprints, '#2dd4bf'], Indie: [Gamepad2, '#c084fc'],
};
const icons: Record<string, typeof Heart> = {
  'Most Anticipated': Heart, 'Best of the Year': CalendarDays, 'All-Time Top 250': Trophy,
  'Hot New Releases': Sparkles, 'By Genre': Shapes, 'Verdict Picks': Medal, 'Highest Rated': Star,
  'Hidden Gems': Gem, 'Most Reviewed': MessagesSquare, 'Trending Up': TrendingUp,
  'Most Played': Users, 'Upcoming by date': CalendarRange, 'Game features': SlidersHorizontal,
  'Popular Coming Soon': Clock,
};

function CollectionLinks({ onChoose, ...scope }: Scope & { onChoose?: () => void }) {
  const groups=collectionGroups(scope);
  const first = useRef<Record<string, HTMLAnchorElement | null>>({});
  const current=groups.find(g=>g.links.some(x=>x.active))?.title || groups[0].title;
  return <nav aria-label="Explore collections" className="space-y-3">
    <h2 className="sr-only">Discover</h2>
    <Link scroll={false} href={discoveryLink('/explore?type=genre&genre=action', scope.platform)} prefetch={false} onClick={onChoose}
      className="sr-only focus:not-sr-only focus:inline-flex focus:min-h-11 focus:items-center focus:px-3 focus:outline-accent">By Genre</Link>
    <div role="group" aria-label="Collection groups" className="flex flex-wrap gap-1 border-b border-border">
      {groups.map(({title})=><h3 key={title}><button type="button" aria-pressed={title===current}
        onClick={()=>first.current[title]?.click()}
        className={cn('inline-flex items-center min-h-11 border-b-2 px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-accent',
        title===current?'border-accent text-accent':'border-transparent text-secondary hover:text-foreground')}>{title}</button></h3>)}
    </div>
    {groups.map(group=><div key={group.title} hidden={group.title!==current}>
      <ul className="flex flex-wrap gap-2">
        {group.links.map(({ label, href, active }, index) => {
          const tile = genres[label];
          const Icon = tile?.[0] ?? icons[label];
          return <li key={label}>
            <Link ref={index===0 ? node=>{first.current[group.title]=node;} : undefined} href={href} scroll={false} prefetch={false} aria-current={active ? 'page' : undefined} onClick={onChoose}
              className={cn("flex min-h-11 items-center gap-2 rounded-xl border px-3 py-1 text-sm focus-visible:outline-2 focus-visible:outline-accent",
                active ? "border-accent/60 bg-accent/15 font-semibold text-accent" : "border-border bg-surface text-foreground hover:bg-surface-2")}>
              {tile ? <span className="grid size-8 place-items-center rounded-lg" style={{backgroundColor:tile[1]+'29'}}>
                <Icon size={18} aria-hidden="true" style={{color:'color-mix(in srgb, '+tile[1]+' 65%, currentColor)'}} />
              </span> : <Icon size={17} aria-hidden="true" className="text-accent"/>}{label}
              {active && <Check size={15} aria-hidden="true" />}
            </Link>
          </li>;
        })}
      </ul>
    </div>)}
    <h3 className="sr-only focus-within:not-sr-only">
      <button type="button" className="min-h-11 px-3 focus:outline-accent" onClick={() => {
        onChoose?.();
        requestAnimationFrame(() => {
          if (onChoose) document.getElementById('discovery-filters')?.click();
          else document.querySelector<HTMLElement>('#explore-platform, .discovery-sidebar select, .discovery-sidebar [role="combobox"]')?.focus();
        });
      }}>Platforms</button>
    </h3>
  </nav>;
}

export function ExploreSidebar(scope: Scope) {
  return <div className="hidden lg:block"><CollectionLinks key={scope.activeHref} {...scope}/></div>;
}

export function ExploreHeader({ title, count, description, ...scope }: Scope & { title: string; count?: string; description?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const gradient = scope.activeTab === 'best-of-year' ? 'var(--rail-anticipated)'
    : scope.activeTab === 'recent' ? 'var(--rail-releases)'
    : scope.sort === 'trending' ? 'var(--rail-trending)' : 'var(--rail-picks)';
  return (
    <header className="flex flex-wrap items-center gap-x-7 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-balance text-2xl font-bold leading-tight sm:text-3xl">
          <GradientText text={title} gradient={gradient} />
        </h1>
        {description && <p className="mt-1 max-w-prose text-sm text-secondary">{description}</p>}
      </div>
      <div className="flex grow items-center justify-between gap-2 sm:grow-0 lg:hidden">
        <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-accent/60 bg-accent/10 px-4 text-sm font-semibold text-foreground motion-safe:transition-colors hover:bg-accent/20 aria-expanded:bg-accent/20 focus-visible:outline-2 focus-visible:outline-accent">
          <LayoutGrid size={18} className="text-accent" aria-hidden="true" />
          <GradientText text="Explore collections" gradient="var(--rail-picks)" />
          <ChevronDown size={17} aria-hidden="true" />
        </button>
        {count && <span className="shrink-0 text-xs tabular-nums text-secondary max-[359px]:sr-only lg:hidden">{count}</span>}
      </div>
      <Sheet open={open} onClose={close} title="Explore">
        <CollectionLinks key={scope.activeHref} {...scope} onChoose={close} />
      </Sheet>
    </header>
  );
}
