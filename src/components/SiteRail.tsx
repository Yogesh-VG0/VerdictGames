'use client';

import Link from 'next/link';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Home, TrendingUp, Sparkles, Clock, Trophy, Shapes, Gamepad2, Tag, Gift, Building2, CalendarDays, Star, List, Newspaper, Library, Scale, Pin, PinOff } from 'lucide-react';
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

const PIN_EVENT = 'vg-rail-pin';
const subscribePin = (notify: () => void) => {
  window.addEventListener(PIN_EVENT, notify);
  return () => window.removeEventListener(PIN_EVENT, notify);
};
const readPin = () => document.documentElement.classList.contains('rail-pinned');

/** A compact icon rail. Resting the pointer on it, or tabbing into it, opens the
    labels over the page so nothing moves. Pinning keeps it open beside the page.
    Opening is CSS only: see "Compact rail" in globals.css. */
export default function SiteRail() {
  const rail = useRef<HTMLElement>(null);
  const pinned = useSyncExternalStore(subscribePin, readPin, () => false);
  // Hover content must be dismissible without moving the pointer (WCAG 1.4.13).
  const dismiss = () => rail.current?.setAttribute('data-dismissed', '');
  const restore = () => rail.current?.removeAttribute('data-dismissed');
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') rail.current?.setAttribute('data-dismissed', '');
      else if (event.key === 'Tab') rail.current?.removeAttribute('data-dismissed');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const path = usePathname();
  const params = useSearchParams();
  const tab = params.get('tab');
  const type = params.get('type');
  const sort = params.get('sort');
  const active = path === '/search' ? tab === 'deals' ? 'Deals' : tab === 'free' ? 'Free Games' : 'Browse All'
    : path !== '/explore' ? null : type === 'genre' ? 'Genres' : type === 'recent' ? 'New Releases'
    : sort === 'trending' ? 'Trending' : type === 'best-of-year' || sort === 'upcoming' || (!type && !sort) ? 'Coming Soon' : 'Top Rated';
  return <nav ref={rail} aria-label="Primary navigation" className="site-rail" onPointerEnter={restore} onPointerLeave={restore}>
    <div className="rail-head">
      <Link href="/" prefetch={false} aria-label="Verdict.games home" className="rail-wordmark flex items-center gap-2 font-bold tracking-tight">
        <SafeImage src="/logo-88.webp" width={32} height={32} unoptimized loading="eager" alt="Verdict Games" />
        <span>Verdict<span className="text-accent">.games</span></span>
      </Link>
      <button type="button" aria-label="Keep sidebar open" title={pinned ? 'Unpin sidebar' : 'Keep sidebar open'} aria-pressed={pinned}
        className="rail-pin grid size-11 place-items-center rounded-xl text-secondary hover:bg-surface-2 hover:text-foreground"
        onClick={() => {
          const open = document.documentElement.classList.toggle('rail-pinned');
          try { localStorage.setItem('vg-rail', open ? 'full' : 'small'); } catch { /* optional preference */ }
          window.dispatchEvent(new Event(PIN_EVENT));
        }}>{pinned ? <PinOff size={18} aria-hidden="true"/> : <Pin size={18} aria-hidden="true"/>}</button>
    </div>
    {groups.map(([name,links]) => <div key={name} className="rail-group">
      {name && <p className="rail-label">{name}</p>}
      {links.map(([label,href,Icon]) => <Link key={href} prefetch={false} href={href} aria-label={label}
        onClick={event => { if (event.detail) dismiss(); }}
        aria-current={(active ? active === label : path === href || (href !== '/' && path.startsWith(href+'/'))) ? 'page' : undefined}>
        <Icon size={18} aria-hidden="true"/><span>{label}</span>
      </Link>)}
    </div>)}
  </nav>;
}