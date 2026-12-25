'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Flame, Trophy, Clock, Star, Gamepad2, TrendingUp, Compass, ChevronDown, ChartColumn } from 'lucide-react';
import type { RawgListType } from '@/lib/api';
import { discoveryGroups, discoveryLink } from '@/lib/utils/explore-filters';
import { cn } from '@/lib/utils';

export const TABS = [
  { id: "best-of-year" as RawgListType, label: "Most Anticipated", icon: Flame, desc: "Upcoming releases and Early Access games awaiting full release." },
  { id: "popular-in-year" as RawgListType, label: 'Best by Year', icon: Trophy, desc: 'Top released games from the selected year' },
  { id: "all-time" as RawgListType, label: "All-Time Top 250", icon: Star, desc: "Community favourites through the years" },
  { id: "recent" as RawgListType, label: "New Releases", icon: Clock, desc: "Released in the last 30 days" },
  { id: "genre" as RawgListType, label: "Browse by Genre", icon: Gamepad2, desc: "Explore games by genre" },
] as const;

export function ExploreHeader({ activeTab, platform, onSelect }: {
  activeTab?: RawgListType; platform: string; onSelect?: (tab: RawgListType) => void;
}) {
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = tabs.current;
    const active = nav?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const left = active.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    if (left < 0 || left + active.offsetWidth > nav.clientWidth) {
      nav.scrollLeft += left - (nav.clientWidth - active.offsetWidth) / 2;
    }
  }, [activeTab]);
  return (
    <>
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
          <Compass className="size-7 text-pink-500" aria-hidden="true" />
          <span className="bg-gradient-to-r from-pink-500 via-rose-400 to-amber-400 bg-clip-text text-transparent">Explore Games</span>
        </h1>
      </div>
      <nav ref={tabs} aria-label="Explore collections" className="flex gap-1 overflow-x-auto rounded-2xl border border-border bg-surface p-1 [scrollbar-width:thin]">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          if (!onSelect) return <Link key={tab.id} href={discoveryLink('/explore?type=' + tab.id, platform)}
            prefetch={false} className="flex min-h-11 flex-auto shrink-0 items-center justify-center gap-2 rounded-xl px-3 text-sm font-medium text-secondary hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-4">
            <Icon className="size-4" aria-hidden="true" />{tab.label}
          </Link>;
          return (
            <button
              key={tab.id}
              aria-pressed={isActive}
              onFocus={event => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })}
              onClick={() => onSelect?.(tab.id)}
              className={cn(
                "flex min-h-11 flex-auto shrink-0 items-center justify-center gap-2 px-3 sm:px-4 rounded-xl text-sm font-medium motion-safe:transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-secondary hover:bg-surface-2 hover:text-foreground"
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </nav>

    </>
  );
}

export function ExploreMore({ platform, sort, activity, activeHref = '/explore', scopedHref = href => href }: {
  platform: string; sort?: string; activity?: string; activeHref?: string; scopedHref?: (href: string) => string;
}) {
  const [more, setMore] = useState(false);
  return (
    <>
      <button type="button" aria-expanded={more} aria-controls="explore-more" onClick={() => setMore(!more)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm lg:hidden">
        <Compass size={16} aria-hidden="true" />More discovery<ChevronDown size={16} aria-hidden="true" className={cn('ml-auto', more && 'rotate-180')} />
      </button>
      <nav id="explore-more" aria-label="More discovery" className={cn('gap-4 rounded-xl bg-surface p-3 text-sm sm:grid-cols-3 lg:grid lg:grid-cols-1 lg:bg-transparent lg:p-0', more ? 'grid' : 'hidden')}>
        {discoveryGroups({platform}, process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1').map(group => {
          const Icon = group.title === 'Charts' ? ChartColumn : group.title === 'Steam activity' ? TrendingUp : Compass;
          return <div key={group.title}>
            <h2 className="mb-1 flex items-center gap-2 px-3 font-semibold"><Icon size={16} className="text-accent" aria-hidden="true" />{group.title}</h2>
            {group.links.map(({ label, href }) => {
              const target = new URLSearchParams(href.split('?')[1]);
              const active = !!sort && target.get('sort') === sort &&
                (sort !== 'trending' || (target.get('activity') ?? 'rising') === activity);
              return (
              <Link key={href} href={active ? activeHref : scopedHref(href)} aria-current={active ? "page" : undefined} prefetch={false}
                className={cn("flex min-h-11 items-center rounded-lg pl-9 pr-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-safe:transition-colors",
                  active ? "bg-accent/15 font-semibold text-accent" : "text-secondary hover:bg-surface-2 hover:text-accent")}>
                {label}
              </Link>
            );})}
          </div>;
        })}
      </nav>
    </>
  );
}
