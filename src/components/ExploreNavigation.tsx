'use client';

import Link from 'next/link';
import GradientText from './ui/GradientText';
import { Swords, Compass, Crosshair, Car, Volleyball, Puzzle, Gamepad2, WandSparkles, Castle, Joystick, Target, Footprints, Heart } from 'lucide-react';
import type { RawgListType } from '@/lib/api';
import { EXPLORE_GENRES, bestOfYear, discoveryLink } from '@/lib/utils/explore-filters';

type Scope = {
  platform: string; activeTab?: RawgListType; sort?: string; activity?: string;
  activeHref?: string; scopedHref?: (href: string) => string;
};

const genres: Record<string, [typeof Heart, string]> = {
  RPG: [WandSparkles, '#a78bfa'], Action: [Swords, '#fb7185'], Adventure: [Compass, '#34d399'],
  Shooter: [Crosshair, '#fb923c'], Strategy: [Castle, '#60a5fa'], Simulation: [Joystick, '#22d3ee'],
  Puzzle: [Puzzle, '#facc15'], Racing: [Car, '#f87171'], Sports: [Volleyball, '#a3e635'],
  Fighting: [Target, '#f472b6'], Platformer: [Footprints, '#2dd4bf'], Indie: [Gamepad2, '#c084fc'],
};

function section({activeTab:type,sort}: Scope) {
  if (type === 'genre') return 'Genres';
  if (type === 'recent') return 'New Releases';
  if (type === 'best-of-year' || sort === 'upcoming') return 'Coming Soon';
  if (sort === 'trending') return 'Trending';
  return 'Top Rated';
}

const defaults = {
  'Trending':'?sort=trending', 'New Releases':'?type=recent',
  'Coming Soon':'?type=best-of-year', 'Top Rated':'?type=all-time&sort=rating',
  'Genres':'?type=genre'
};

function revealGroup(link: HTMLAnchorElement | null) {
  const strip=link?.parentElement;
  if (!link || !strip || !strip.clientWidth) return;
  const bounds=strip.getBoundingClientRect();
  const tab=link.getBoundingClientRect();
  if (tab.left<bounds.left || tab.right>bounds.right)
    strip.scrollBy({left:tab.left-bounds.left-(bounds.width-tab.width)/2,behavior:'instant'});
}

export function ExploreSidebar(scope:Scope) {
  const {sort,platform,activity,activeTab:type}=scope;
  const group=section(scope);
  const confirmed=sort==='confirmed';
  const currentGenre=new URLSearchParams(scope.activeHref?.split('?')[1]).get('genre')||'action';
  const choices:[string,string,boolean][] = group==='Trending' ? [
    ['Rising',defaults.Trending,activity!=='popular'],['Most played','?sort=trending&activity=popular',activity==='popular']
  ] : group==='New Releases' ? [
    ['Popular',defaults[group],sort!=='newest'],['Newest','?type=recent&sort=newest',sort==='newest']
  ] : group==='Coming Soon' ? [
    ['Most anticipated',defaults[group],sort!=='upcoming'],['By date','?sort=upcoming',sort==='upcoming']
  ] : group==='Genres' ? Object.entries(EXPLORE_GENRES).map(([slug,label])=>[label,'?type=genre&genre='+slug,currentGenre===slug]) : [
    ['All time',defaults['Top Rated'],type!=='popular-in-year'&&sort!=='hidden-gems'],
    ['Best of '+bestOfYear(),'?type=popular-in-year&year='+bestOfYear(),type==='popular-in-year'],
    ['Hidden gems','?sort=hidden-gems',sort==='hidden-gems']
  ];
  const url=(query:string)=>scope.scopedHref && query.startsWith('?sort=') ? scope.scopedHref(discoveryLink('/explore'+query,platform)) : discoveryLink('/explore'+query,platform==='All'?'':platform);
  return <nav className="min-w-0" aria-label="Discover">
    <div className="vg-tabs lg:hidden">{Object.entries(defaults).map(([name,query])=>
      <Link key={name} href={url(query)} prefetch={false} scroll={false}
        ref={group===name?revealGroup:undefined}
        onFocus={event=>revealGroup(event.currentTarget)}
        aria-current={group===name?'page':undefined}>{name}</Link>)}</div>
    <div className={group==='Genres'?'my-4 flex flex-wrap gap-2':'vg-tabs'}>
      {choices.map(([label,query,active])=>{
        const tile=group==='Genres'?genres[label]:null;
        const Icon=tile?.[0];
        return <Link key={label} href={url(query)} prefetch={false} scroll={false} aria-current={active?'page':undefined}
          className={tile?'inline-flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm aria-[current=page]:border-accent aria-[current=page]:text-accent':undefined}>
          {Icon && <Icon size={18} color={tile?.[1]} aria-hidden="true"/>}{label}
        </Link>;
      })}
    </div>
    {type==='best-of-year' && <Link prefetch={false} scroll={false} role="switch" aria-checked={confirmed}
      className="inline-flex min-h-11 items-center gap-2 text-sm" href={url(defaults['Coming Soon']+(confirmed?'':'&sort=confirmed'))}>
      <span aria-hidden="true" className={'rounded-full p-1 w-10 '+(confirmed?'bg-accent':'bg-surface-2')}><span className={'block size-4 rounded-full bg-foreground '+(confirmed?'translate-x-4':'')}/></span>
      Confirmed dates only</Link>}
  </nav>;
}

export function ExploreHeader({description,...scope}: Scope & { title:string; count?:string; description?:string }) {
  const group=section(scope);
  return <header>
    <h1 className="text-2xl font-bold tracking-tight sm:text-3xl"><GradientText text={group}
      gradient={group==='Trending'?'var(--rail-trending)':group==='Coming Soon'?'var(--rail-anticipated)':'var(--rail-picks)'}/></h1>
    {description && <p className="mt-1 text-sm text-secondary">{description}</p>}
  </header>;
}
