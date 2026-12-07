'use client';

import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';

const excludedPaths = ['/admin', '/api', '/auth', '/library', '/profile', '/reset-password', '/settings'];

export function redactObservabilityEvent<T extends { url: string }>(event: T): T | null {
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    return null;
  }

  if (excludedPaths.some(path => url.pathname === path || url.pathname.startsWith(`${path}/`))) {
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
