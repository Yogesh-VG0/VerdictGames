'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Home, TrendingUp, Sparkles, Clock, Trophy, Shapes, Gamepad2, Tag, Gift, Building2, CalendarDays, Star, List, Newspaper, Library, Scale, PanelLeft } from 'lucide-react';
import SafeImage from './ui/SafeImage';

const groups = [
  ['', [['Home','/',Home]]],
  ['Discover', [
    ['Trending','/explore?sort=trending',TrendingUp],
    ['New Releases','/explore?type=recent',Sparkles],
    ['Coming Soon','/explore?type=best-of-year',Clock],
    ['Top Rated','/explore?type=all-time&sort=rating',Trophy],
    ['Genres','/explore?type=genre',Shapes],
  ]],
  ['Games', [['Browse All','/search',Gamepad2],['Deals','/search?tab=deals',Tag],['Free Games','/search?tab=free',Gift],['Developers','/developers',Building2]]],
  ['Calendar', [['Releases & Events','/calendar',CalendarDays]]],
  ['Community', [['Reviews','/reviews',Star],['Lists','/lists',List],['News','/news',Newspaper]]],
  ['You', [['Library','/library',Library],['Compare','/compare',Scale]]],
] as const;

export default function SiteRail() {
  const path = usePathname();
  const params = useSearchParams();
  const tab = params.get('tab');
  const type = params.get('type');
  const sort = params.get('sort');
  const active = path === '/search' ? tab === 'deals' ? 'Deals' : tab === 'free' || tab === 'subscriptions' ? 'Free Games' : 'Browse All'
    : path !== '/explore' ? null : type === 'genre' ? 'Genres' : type === 'recent' ? 'New Releases'
    : sort === 'trending' ? 'Trending' : type === 'best-of-year' || sort === 'upcoming' || (!type && !sort) ? 'Coming Soon' : 'Top Rated';
  return <nav aria-label="Primary navigation" className="site-rail">
    <div className="flex items-center justify-between">
      <Link href="/" prefetch={false} aria-label="Verdict.games home" className="rail-wordmark flex items-center gap-2 font-bold tracking-tight">
        <SafeImage src="/icon-192.png" width={32} height={32} unoptimized loading="eager" alt="Verdict Games" />
        <span>Verdict<span className="text-accent">.games</span></span>
      </Link>
      <button type="button" aria-label="Toggle sidebar" title="Toggle sidebar" className="grid size-11 place-items-center rounded-xl hover:bg-surface-2"
        onClick={() => {
          const collapsed = document.documentElement.classList.toggle('rail-small');
          try { localStorage.setItem('vg-rail', collapsed ? 'small' : 'full'); } catch { /* optional preference */ }
        }}><PanelLeft size={19}/></button>
    </div>
    {groups.map(([name,links]) => <div key={name} className="rail-group">
      {name && <p className="rail-label">{name}</p>}
      {links.map(([label,href,Icon]) => <Link key={href} prefetch={false} href={href} title={label} aria-label={label}
        aria-current={(active ? active === label : path === href || (href !== '/' && path.startsWith(href+'/'))) ? 'page' : undefined}>
        <Icon size={18} aria-hidden="true"/><span>{label}</span>
      </Link>)}
    </div>)}
  </nav>;
}