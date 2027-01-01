"use client";

import { Suspense, useEffect, useRef, useState } from 'react';
import { openDynamicPage } from '@/lib/catalogue-navigation';
import Link, { useLinkStatus } from 'next/link';

function DestinationLabel({label}:{label:string}) {
  const {pending}=useLinkStatus();
  return <span aria-live="polite" className="text-center">{pending?'Opening…':label}</span>;
}
import { usePathname, useRouter } from 'next/navigation';
import { Home, Compass, LayoutGrid, CalendarDays, User } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';
import dynamic from "next/dynamic";

const AuthModal = dynamic(() => import("./AuthModal"), { ssr: false });

const destinations = [
  { href: '/', label: 'Home', icon: Home },
  { href: '/explore?sort=trending', label: 'Discover', icon: Compass },
  { href: '/search', label: 'Browse', icon: LayoutGrid },
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
];
const itemClass = 'relative flex min-h-12 min-w-0 flex-1 touch-manipulation active:bg-accent/15 flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium transition-colors';

function BottomNavContent() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loading, hasSession } = useAuth();
  const accountHref = user ? `/profile/${user.username}` : hasSession && !loading ? '/settings' : null;
  const pending = useRef<HTMLDivElement>(null);
  const [authOpen, setAuthOpen] = useState(false);

  // The native popover responds even before React attaches event handlers.
  // A second tap, Escape or a tap outside cancels the pending request.
  useEffect(() => {
    const notice = pending.current;
    if (loading || !notice?.hidePopover || !notice.matches(':popover-open')) return;
    notice.hidePopover();
    if (accountHref) openDynamicPage(router, accountHref);
    else {
      // Synchronise a pre-hydration activation from the native popover.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAuthOpen(true);
    }
  }, [accountHref, loading, router]);
  return <>
    <nav aria-label="Bottom navigation" className="fixed bottom-0 inset-x-0 z-50 lg:hidden border-t border-border bg-background/95 backdrop-blur-xl safe-area-bottom">
      <div className="flex h-16 items-center px-2">
        {destinations.map(({ href, label, icon: Icon }) => {
          const active = pathname === href.split('?')[0];
          return <Link key={href} href={href} prefetch={false} aria-current={active ? 'page' : undefined}
            className={cn(itemClass, active ? 'text-accent bg-accent/10' : 'text-secondary')}>
            <Icon aria-hidden="true" className="h-5 w-5" /><DestinationLabel label={label}/>
          </Link>;
        })}
        {accountHref ? <Link href={accountHref} prefetch={false}
          aria-current={pathname === accountHref ? 'page' : undefined}
          className={cn(itemClass, pathname === accountHref ? 'text-accent bg-accent/10' : 'text-secondary')}>
          <User aria-hidden="true" className="h-5 w-5" /><span>You</span>
        </Link> : <button type="button" popoverTarget={loading ? 'bottom-account-pending' : undefined}
          onClick={event => { if (!loading || !event.currentTarget.popoverTargetElement) setAuthOpen(true); }}
          aria-haspopup="dialog" className={cn(itemClass, 'text-secondary')}>
          <User aria-hidden="true" className="h-5 w-5" /><span>You</span>
        </button>}
      </div>
    </nav>
    <div ref={pending} id="bottom-account-pending" popover="auto" role="status"
      className="hidden [&:popover-open]:block fixed inset-auto right-3 bottom-[calc(5rem+env(safe-area-inset-bottom))] m-0 rounded-xl border border-border bg-surface px-4 py-3 text-sm font-medium text-foreground shadow-lg">
      Loading your account…
    </div>
    {authOpen && <AuthModal isOpen={authOpen} onClose={() => setAuthOpen(false)} message="Sign in to manage your profile and library." />}
  </>;
}

export default function BottomNav() {
  return <Suspense fallback={null}><BottomNavContent /></Suspense>;
}
