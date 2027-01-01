'use client';

import { useEffect, type MouseEvent } from 'react';

const routeKey = () => location.pathname + location.search;

export function rememberGameLinkScroll(event: MouseEvent<HTMLAnchorElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  // Only one element may carry the name, including after a cached Back.
  document.querySelectorAll<HTMLElement>('[data-poster-source]').forEach(node => {
    node.style.viewTransitionName = '';
    delete node.dataset.posterSource;
  });
  const poster = (event.currentTarget.closest('article') ?? event.currentTarget)
    .querySelector<HTMLElement>('.catalogue-poster-frame');
  if (poster && !document.querySelector('.game-poster') &&
      window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    poster.dataset.posterSource = '';
    poster.style.viewTransitionName = 'vg-poster';
  }
  try {
    history.replaceState({ ...history.state, verdictGameLinkScroll: { route: routeKey(), top: window.scrollY, href: event.currentTarget.getAttribute("href") } }, '');
  } catch {
    // Navigation still works when the browser restricts writes to history.
  }
}

export default function GameLinkScroll() {
  useEffect(() => {
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const saved = history.state?.verdictGameLinkScroll;
    if (navigation?.type !== 'back_forward' || saved?.route !== routeKey() ||
        !Number.isFinite(saved.top) || saved.top < 0) return;

    const stop = new AbortController();
    const cancel = () => stop.abort();
    const restore = () => {
      if (stop.signal.aborted || document.documentElement.scrollHeight - innerHeight < saved.top - 2) return;
      const link = typeof saved.href === "string" && Array.from(document.querySelectorAll<HTMLAnchorElement>("main a[href]"))
        .find(anchor => anchor.getAttribute("href") === saved.href && anchor.getClientRects().length);
      if (link && document.activeElement === document.body) link.focus({ preventScroll: true });
      if (Math.abs(scrollY - saved.top) > 2) window.scrollTo({ top: saved.top, behavior: 'instant' });
      cancel();
    };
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
    }, { once: true });
    return cancel;
  }, []);
  return null;
}
