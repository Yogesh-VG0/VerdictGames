'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import GradientText from './ui/GradientText';
import { ChevronDown, LayoutGrid, CalendarDays, CalendarRange, Heart, Trophy, Sparkles, Shapes, TrendingUp, Users, Building2, Gem, MessagesSquare, Star, Medal, Check } from 'lucide-react';
import type { RawgListType } from '@/lib/api';
import { EXPLORE_GENRES, discoveryGroups, discoveryLink } from '@/lib/utils/explore-filters';
import Sheet from '@/components/ui/Sheet';
import { cn } from '@/lib/utils';

export const TABS = [
  { id: "best-of-year" as RawgListType, label: "Most Anticipated" },
  { id: "popular-in-year" as RawgListType, label: 'Best by Year' },
  { id: "all-time" as RawgListType, label: "All-Time Top 250" },
  { id: "recent" as RawgListType, label: "New Releases" },
  { id: "genre" as RawgListType, label: "By Genre" },
] as const;

type Scope = {
  platform: string; activeTab?: RawgListType; sort?: string; activity?: string;
  activeHref?: string; scopedHref?: (href: string) => string;
};

function collectionGroups({ platform, activeTab, sort, activity, activeHref = '/explore', scopedHref = href => href }: Scope) {
  const charts = process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1';
  const mobileStore = platform === 'Android' || platform === 'iOS';
  return [
    { title: 'Collections', links: TABS.map(tab => ({
      label: tab.label, href: activeTab === tab.id ? activeHref : discoveryLink('/explore?type=' + tab.id, platform), active: activeTab === tab.id,
    })) },
    ...discoveryGroups({platform}, charts).map(group => ({
      title: group.title, links: group.links.map(({ label, href }) => {
        const target = new URLSearchParams(href.split('?')[1]);
        const active = !!sort && target.get('sort') === sort &&
          (sort !== 'trending' || (target.get('activity') ?? 'rising') === activity);
        return { label, href: active ? activeHref : scopedHref(href), active };
      }),
    })),
    // These rankings have no mobile-store cohort. Make the scope change
    // explicit and drop the incompatible filter only on these links.
    ...(mobileStore && charts ? [{
      title: 'More charts · All platforms',
      links: discoveryGroups({ platform: '' }, true)
        .flatMap(group => group.links)
        .filter(link => ['highest-rated', 'hidden-gems', 'most-reviewed'].includes(
          new URLSearchParams(link.href.split('?')[1]).get('sort') ?? ''))
        .map(link => ({ ...link, active: false })),
    }] : []),
  ];
}

const icons: Record<string, typeof Heart> = {
  'Most Anticipated': Heart, 'Best by Year': CalendarDays, 'All-Time Top 250': Trophy,
  'New Releases': Sparkles, 'By Genre': Shapes, 'Verdict Picks': Medal, 'Highest Rated': Star,
  'Hidden Gems': Gem, 'Most Reviewed': MessagesSquare, 'Trending Up': TrendingUp,
  'Most Played': Users, 'Upcoming by date': CalendarRange, 'Game developers': Building2,
};

function CollectionLinks({ onChoose, ...scope }: Scope & { onChoose: () => void }) {
  return <nav aria-label="Explore collections" className="space-y-4">
    {collectionGroups(scope).map(group => <div key={group.title}>
      <h3 className="mb-1 px-2 text-sm font-semibold text-secondary">{group.title}</h3>
      <ul className="grid grid-cols-2 gap-1 max-[359px]:grid-cols-1">
        {group.links.map(({ label, href, active }) => {
          const Icon = icons[label] ?? Shapes;
          return <li key={label}>
            <Link href={href} prefetch={false} aria-current={active ? 'page' : undefined} onClick={onChoose}
              className={cn("flex min-h-11 items-center gap-2 rounded-lg px-2 py-1 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-safe:transition-colors",
                active ? "bg-accent/15 font-semibold text-accent" : "text-foreground hover:bg-surface-2")}>
              <Icon size={17} aria-hidden="true" className="shrink-0 text-accent" />{label}
              {active && <Check size={15} aria-hidden="true" className="ml-auto shrink-0" />}
            </Link>
          </li>;
        })}
      </ul>
    </div>)}
    <div>
      <h3 className="mb-1 px-2 text-sm font-semibold text-secondary">Genres</h3>
      <div className="grid grid-cols-3 gap-1 max-[359px]:grid-cols-2">
        {Object.entries(EXPLORE_GENRES).map(([slug, name]) => <Link key={slug} prefetch={false}
          className="flex min-h-11 items-center justify-center rounded-lg bg-surface-2 px-1 text-sm hover:text-accent"
          href={discoveryLink('/explore?type=genre&genre=' + slug, scope.platform)} onClick={onChoose}>{name}</Link>)}
      </div>
    </div>
  </nav>;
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
      <div className="flex grow items-center justify-between gap-2 sm:grow-0">
        <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-accent/60 bg-accent/10 px-4 text-sm font-semibold text-foreground motion-safe:transition-colors hover:bg-accent/20 aria-expanded:bg-accent/20 focus-visible:outline-2 focus-visible:outline-accent">
          <LayoutGrid size={18} className="text-accent" aria-hidden="true" />
          <GradientText text="Explore collections" gradient="var(--rail-picks)" />
          <ChevronDown size={17} aria-hidden="true" />
        </button>
        {count && <span className="shrink-0 text-xs tabular-nums text-secondary max-[359px]:sr-only lg:hidden">{count}</span>}
      </div>
      <Sheet open={open} onClose={close} title="Explore" desktop>
        <CollectionLinks {...scope} onChoose={close} />
      </Sheet>
    </header>
  );
}
