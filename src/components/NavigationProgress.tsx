"use client";

import { useEffect, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

/** Immediate feedback even when links deliberately disable costly prefetch. */
export default function NavigationProgress() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  // Dispose of the completed navigation and its timer on any route commit,
  // including canonical redirects. A later filter change must not revive it.
  return <PageProgress key={pathname + '?' + search} />;
}

function PageProgress() {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
      const url = new URL(anchor.href, location.href);
      const next = url.pathname + url.search;
      if (url.origin !== location.origin || next === location.pathname + location.search) return;
      setPending(true);
      clearTimeout(timer);
      timer = setTimeout(() => setPending(false), 20000);
    };
    document.addEventListener('click', onClick, true);
    const clear = () => { clearTimeout(timer); setPending(false); };
    window.addEventListener('pageshow', clear);
    window.addEventListener('popstate', clear);
    return () => { document.removeEventListener('click', onClick, true); window.removeEventListener('pageshow', clear); window.removeEventListener('popstate', clear); clearTimeout(timer); };
  }, []);

  if (!pending) return null;
  return <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-0 z-[100]">
    <div className="h-1 bg-accent motion-safe:animate-pulse" />
    <span className="sr-only">Loading page…</span>
  </div>;
}
