'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import GradientText from './ui/GradientText';
import { ChevronDown, LayoutGrid, CalendarDays, CalendarRange, Heart, Trophy, Sparkles, Shapes, TrendingUp, Users, Building2, Gem, MessagesSquare, Star, Medal, Check } from 'lucide-react';
import type { RawgListType } from '@/lib/api';
import { EXPLORE_GENRES, discoveryGroups, discoveryLink } from '@/lib/utils/explore-filters';
import Sheet from '@/components/ui/Sheet';
import { PLATFORM_FILTER_OPTIONS, platformFilterIcon } from './ui/PlatformIcon';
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
  const mobileStore = platform === 'Android' || platform === 'iOS';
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
  const platformLinks = PLATFORM_FILTER_OPTIONS
    .filter(({ value }) => !['highest-rated', 'hidden-gems', 'most-reviewed'].includes(sort ?? '') || !['iOS', 'Android'].includes(value))
    .map(({ value, label }) => {
      const params = new URLSearchParams(activeHref.includes('collection=features')?'':activeHref.split('?')[1]);
      params.delete('page');
      params.delete('after');
      if (value === 'All') params.delete('platform');
      else params.set('platform', value);
      return {
        label: value === 'All' ? 'All platforms' : activeTab ? value : label,
        href: params.size ? '/explore?' + params : '/explore',
        active: false, platform: value, selected: (platform || 'All') === value,
      };
    });
  const groups: CollectionGroup[] = [
    { title: 'Discover', links: [
      {label:'Game features',href:'/explore?collection=features',active:activeHref.includes('collection=features')},
      ...chartLinks.filter(link => link.href.startsWith('/explore') && link.label !== 'Upcoming by date'),
      ...tabs.filter(tab => ['By Genre', 'All-Time Top 250'].includes(tab.label)),
    ] },
    { title: 'Releases', links: [
      ...tabs.filter(tab => !['By Genre', 'All-Time Top 250'].includes(tab.label)),
      { label: 'Popular Coming Soon', href: confirmed ? activeHref : discoveryLink('/explore?type=best-of-year&sort=confirmed', platform), active: confirmed },
      ...chartLinks.filter(link => link.label === 'Upcoming by date'),
      { label: 'Events', href: '/events', active: false },
      { label: 'This Week', href: '/calendar?range=week', active: false },
      { label: 'Last 30 Days', href: '/calendar?range=last30', active: false },
    ] },
    { title: 'Platforms', links: platformLinks },
    ...(charts ? [{ title: 'Studios', links: chartLinks.filter(link => link.href === '/developers') }] : []),
    ...(mobileStore && charts ? [{
      title: 'More charts · All platforms',
      links: discoveryGroups({ platform: '' }, true)
        .flatMap(group => group.links)
        .filter(link => ['highest-rated', 'hidden-gems', 'most-reviewed'].includes(
          new URLSearchParams(link.href.split('?')[1]).get('sort') ?? ''))
        .map(link => ({ ...link, active: false })),
    }] : []),
  ];
  return groups;
}

const icons: Record<string, typeof Heart> = {
  'Most Anticipated': Heart, 'Best of the Year': CalendarDays, 'All-Time Top 250': Trophy,
  'Hot New Releases': Sparkles, 'By Genre': Shapes, 'Verdict Picks': Medal, 'Highest Rated': Star,
  'Hidden Gems': Gem, 'Most Reviewed': MessagesSquare, 'Trending Up': TrendingUp,
  'Most Played': Users, 'Upcoming by date': CalendarRange, 'Game developers': Building2,
  'Events': CalendarDays, 'Popular Coming Soon': CalendarRange, 'This Week': CalendarDays, 'Last 30 Days': CalendarRange,
};

function CollectionLinks({ onChoose, ...scope }: Scope & { onChoose?: () => void }) {
  return <nav aria-label="Explore collections" className="space-y-4">
    {collectionGroups(scope).map(group => <div key={group.title}>
      <h3 className="mb-1 px-2 text-sm font-semibold text-secondary">{group.title}</h3>
      <ul className="grid grid-cols-2 gap-1 max-[359px]:grid-cols-1 lg:grid-cols-1">
        {group.links.map(({ label, href, active, platform, selected }) => {
          const Icon = icons[label] ?? Shapes;
          return <li key={label}>
            <Link href={href} prefetch={false} aria-current={active ? 'page' : selected ? 'true' : undefined} onClick={onChoose}
              className={cn("flex min-h-11 items-center gap-2 rounded-lg px-2 py-1 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-safe:transition-colors",
                active || selected ? "bg-accent/15 font-semibold text-accent" : "text-foreground hover:bg-surface-2")}>
              <span className="shrink-0 text-accent" aria-hidden="true">{platform ? platformFilterIcon(platform) ?? <LayoutGrid size={17} /> : <Icon size={17} />}</span>{label}
              {active && <Check size={15} aria-hidden="true" className="ml-auto shrink-0" />}
            </Link>
          </li>;
        })}
      </ul>
    </div>)}
    <div>
      <h3 className="mb-1 px-2 text-sm font-semibold text-secondary">Genres</h3>
      <div className="grid grid-cols-3 gap-1 max-[359px]:grid-cols-2 lg:grid-cols-2">
        {Object.entries(EXPLORE_GENRES).map(([slug, name]) => <Link key={slug} prefetch={false}
          className="flex min-h-11 items-center justify-center rounded-lg bg-surface-2 px-1 text-sm hover:text-accent"
          href={discoveryLink('/explore?type=genre&genre=' + slug, scope.platform)} onClick={onChoose}>{name}</Link>)}
      </div>
    </div>
  </nav>;
}

export function ExploreSidebar(scope: Scope) {
  return (
    <aside className="hidden rounded-2xl border border-border bg-surface p-3 lg:sticky lg:top-20 lg:block lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:[scrollbar-width:thin]">
      <h2 className="sr-only">Collections</h2>
      <CollectionLinks {...scope} />
    </aside>
  );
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
        <CollectionLinks {...scope} onChoose={close} />
      </Sheet>
    </header>
  );
}
