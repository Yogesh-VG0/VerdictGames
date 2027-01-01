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

let returning = '';
export const restoringHistory = () => returning === routeKey() ||
  (returning === '' && performance.getEntriesByType('navigation')[0] &&
   (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type === 'back_forward');

export default function GameLinkScroll() {
  useEffect(() => {
    const listeners = new AbortController();
    const opts = { passive: true, signal: listeners.signal };
    let pending = 0;
    let cancel = () => {};
    const save = () => {
      if (returning === routeKey()) return;
      const state = history.state;
      const current = state?.verdictGameLinkScroll;
      const entry = { ...(current?.route === routeKey() ? current : {}), route: routeKey(), top: scrollY };
      try { history.replaceState({ ...state, verdictGameLinkScroll: entry }, ''); } catch { /* native fallback */ }
    };
    const scrolled = () => {
      clearTimeout(pending);
      const key = routeKey();
      pending = window.setTimeout(() => { if (key === routeKey()) save(); }, 100);
    };
    const restore = () => {
      clearTimeout(pending);
      cancel();
      const saved = history.state?.verdictGameLinkScroll;
      const route = routeKey();
      if (saved?.route !== route || !Number.isFinite(saved.top) || saved.top < 0 || location.hash) return;
      returning = route;
      const stop = new AbortController();
      let frame = 0;
      let focused = false;
      const align = () => {
        if (route !== routeKey()) return cancel();
        if (document.documentElement.scrollHeight - innerHeight < saved.top - 2) return;
        if (!focused && saved.href && document.activeElement === document.body) {
          const link = Array.from(document.querySelectorAll<HTMLAnchorElement>('main a[href]'))
            .find(a => a.getAttribute('href') === saved.href && a.getClientRects().length);
          if (link) { link.focus({ preventScroll: true }); focused = true; }
        }
        if (Math.abs(scrollY - saved.top) > 2) window.scrollTo({ top: saved.top, behavior: 'instant' });
      };
      const schedule = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(align);
      };
      const observer = new ResizeObserver(schedule);
      observer.observe(document.body);
      const timeout = window.setTimeout(() => cancel(), 5000);
      cancel = () => {
        returning = '-';
        stop.abort();
        observer.disconnect();
        cancelAnimationFrame(frame);
        clearTimeout(timeout);
      };
      for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
        window.addEventListener(event, cancel, { passive: true, signal: stop.signal });
      }
      window.addEventListener('scroll', schedule, { passive: true, signal: stop.signal });
      schedule();
    };
    if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'back_forward') restore();
    window.addEventListener('popstate', restore, { ...opts, capture: true });
    window.addEventListener('scroll', scrolled, opts);
    window.addEventListener('click', save, { ...opts, capture: true });
    window.addEventListener('pagehide', save, opts);
    return () => { listeners.abort(); clearTimeout(pending); cancel(); returning = ''; };
  }, []);
  return null;
}
