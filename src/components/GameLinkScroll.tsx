'use client';

import { useEffect, type MouseEvent } from 'react';

const routeKey = () => location.pathname + location.search;

function matchingLinks(href: string | null) {
  return Array.from(document.querySelectorAll<HTMLAnchorElement>("main a[href]"))
    .filter(anchor => anchor.getAttribute('href') === href);
}

export function rememberGameLinkScroll(event: MouseEvent<HTMLAnchorElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  try {
    const href = event.currentTarget.getAttribute('href');
    const linkIndex = matchingLinks(href).indexOf(event.currentTarget);
    const verdictGameLinkScroll = { route: routeKey(), top: window.scrollY, href, linkIndex };
    history.replaceState({ ...history.state, verdictGameLinkScroll }, '');
  } catch {
    // Navigation still works when the browser restricts writes to history.
  }
}

export default function GameLinkScroll() {
  useEffect(() => {
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type === 'back_forward' && !location.pathname.startsWith('/game/')) {
      return restoreGameLinkScroll();
    }
  }, []);
  return null;
}

// The navigation timing entry describes the initial document only. Next's
// in-document Back navigation restores the original history entry instead.
export function restoreGameLinkScroll() {
  const saved = history.state?.verdictGameLinkScroll;
  if (location.hash || saved?.route !== routeKey() ||
      !Number.isFinite(saved.top) || saved.top < 0) return;
  const stop = new AbortController();
  const cancel = () => stop.abort();
  let settled: number | undefined;
  let focused = false;
  const restore = () => {
    if (stop.signal.aborted || document.querySelector('dialog.catalogue-history-check[open]') ||
        document.documentElement.scrollHeight - innerHeight < saved.top - 2) return;
    const links = typeof saved.href === 'string' ? matchingLinks(saved.href) : [];
    const original = links[saved.linkIndex];
    const link = original?.getClientRects().length ? original : links.find(anchor => anchor.getClientRects().length);
    if (!focused && link && document.activeElement === document.body) {
      link.focus({ preventScroll: true });
      focused = true;
    }
    if (Math.abs(scrollY - saved.top) > 2) window.scrollTo({ top: saved.top, behavior: 'instant' });
    // Secondary panels settle after the first paint and can move Chrome's
    // scroll anchor. Correct only until layout settles or the user interacts.
    if (!saved.route.startsWith('/game/')) return cancel();
    clearTimeout(settled);
    settled = window.setTimeout(cancel, 400);
  };
  window.addEventListener('verdict-history-verified', restore, { signal: stop.signal });
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(restore) : undefined;
  observer?.observe(document.querySelector('main') ?? document.body);
  const frame = requestAnimationFrame(restore);
  const timeout = window.setTimeout(cancel, 5000);
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(event, cancel, { passive: true, signal: stop.signal });
  }
  stop.signal.addEventListener('abort', () => {
    observer?.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    clearTimeout(settled);
  }, { once: true });
  return cancel;
}
