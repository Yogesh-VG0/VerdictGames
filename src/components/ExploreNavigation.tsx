'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { RawgListType } from '@/lib/api';
import { discoveryGroups, discoveryLink } from '@/lib/utils/explore-filters';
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
  return [
    { title: 'Collections', links: TABS.map(tab => ({
      label: tab.label, href: discoveryLink('/explore?type=' + tab.id, platform), active: activeTab === tab.id,
    })) },
    ...discoveryGroups({platform}, process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1').map(group => ({
      title: group.title, links: group.links.map(({ label, href }) => {
        const target = new URLSearchParams(href.split('?')[1]);
        const active = !!sort && target.get('sort') === sort &&
          (sort !== 'trending' || (target.get('activity') ?? 'rising') === activity);
        return { label, href: active ? activeHref : scopedHref(href), active };
      }),
    })),
  ];
}

function CollectionLinks({ onChoose, className, ...scope }: Scope & { onChoose?: () => void; className?: string }) {
  return <nav aria-label="Explore collections" className={className}>
    {collectionGroups(scope).map(group => <div key={group.title}>
      <h2 className="mb-1 px-3 text-xs font-semibold text-secondary">{group.title}</h2>
      <ul className={onChoose && 'grid grid-cols-2 gap-1'}>
        {group.links.map(({ label, href, active }) => <li key={label}>
          <Link href={href} prefetch={false} aria-current={active ? 'page' : undefined} onClick={onChoose}
            className={cn("flex min-h-11 items-center rounded-lg px-3 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-safe:transition-colors lg:min-h-9",
              active ? "bg-accent/15 font-semibold text-accent" : "text-foreground hover:bg-surface-2 lg:text-secondary lg:hover:text-foreground")}>
            {label}
          </Link>
        </li>)}
      </ul>
    </div>)}
  </nav>;
}

/** The page heading names the collection. Below the desktop layout it also
 * opens the full list, so there is one place to switch. */
export function ExploreHeader({ title, count, ...scope }: Scope & { title: string; count?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const name = <span className="bg-gradient-to-r from-pink-500 via-rose-400 to-amber-400 bg-clip-text text-transparent">{title}</span>;
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <h1 className="min-w-0 text-balance text-2xl font-bold leading-tight sm:text-3xl">
        <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}
          className="-ml-1 flex min-h-11 items-center gap-1.5 rounded-xl px-1 text-left focus-visible:outline-2 focus-visible:outline-accent lg:hidden">
          {name}<ChevronDown size={22} aria-hidden="true" className="shrink-0 text-rose-400" />
        </button>
        <span className="hidden lg:inline">{name}</span>
      </h1>
      {count && <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-secondary lg:hidden">{count}</span>}
      <Sheet open={open} onClose={close} title="Explore">
        <CollectionLinks {...scope} onChoose={close} className="space-y-5" />
      </Sheet>
    </div>
  );
}

export function ExploreMore(scope: Scope) {
  return <CollectionLinks {...scope} className="hidden space-y-4 lg:block" />;
}
