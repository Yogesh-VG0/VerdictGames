'use client';

import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';

// New routes stay out of analytics until their privacy classification is known.
const publicPages = new Set([
  '/', '/about', '/calendar', '/compare', '/deals', '/developers', '/explore',
  '/free-to-play', '/lists', '/news', '/privacy', '/reviews', '/search', '/terms', '/trending',
]);
const publicDetail = /^\/(?:game|developers|lists)\/[a-zA-Z0-9_-]{1,150}$/;

export function redactObservabilityEvent<T extends { url: string }>(event: T): T | null {
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    return null;
  }

  if (url.origin !== 'https://www.verdict.games' || url.username || url.password ||
      (!publicPages.has(url.pathname) && !publicDetail.test(url.pathname))) {
    return null;
  }

  url.search = '';
  url.hash = '';
  return { ...event, url: url.toString() };
}

export default function VercelObservability() {
  return <>
    <Analytics beforeSend={redactObservabilityEvent} />
    <SpeedInsights beforeSend={redactObservabilityEvent} />
  </>;
}
